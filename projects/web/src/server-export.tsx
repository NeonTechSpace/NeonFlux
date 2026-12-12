import { appendServerExportPage, emptyServerExportFile, type ServerExportFile } from "@neonflux/contracts/server-export"
import { useEffect, useRef, useState } from "react"
import { dashboardApi, sessionIdentity } from "./dashboard-api"
import type { SectionProps } from "./dashboard-sections"
import { dmCommand } from "./dm-command"
import { useLiveQuery } from "./live-query"

const CHECKING_TIMEOUT_MS = 30_000

type Phase =
    | { phase: "idle" | "refused" | "failed" | "error" }
    | { phase: "checking"; resume: boolean }
    | { phase: "reading"; records: number }
    | { phase: "ready"; url: string; name: string; records: number }
const count = (file: ServerExportFile) =>
    file.levels.length +
    file.showcases.length +
    file.profiles.length +
    file.cases.length +
    file.corrections.length +
    file.appeals.length

/** The owner's readable export of the server's data. It starts after the same live check as private cases, which must find the
 *  server owner, and reads the export page by page while that check is fresh. An export that outlasts it continues after a new check */
export function ServerExportSection({
    client,
    sessionToken,
    serverId,
    multi = false,
    openSection,
}: Pick<SectionProps, "client" | "sessionToken" | "serverId" | "multi"> & Partial<Pick<SectionProps, "openSection">>) {
    const access = useLiveQuery(client, dashboardApi.privateAccess, { sessionToken, serverId })
    const [state, setState] = useState<Phase>({ phase: "idle" })
    const sessionScope = `${sessionIdentity(sessionToken)}:${serverId}`
    const scopeRef = useRef({ sessionToken, serverId, sessionScope })
    scopeRef.current = { sessionToken, serverId, sessionScope }
    const run = useRef<{ seq: number; cursor: string | null; file: ServerExportFile }>(undefined),
        runSeqRef = useRef(0),
        busyRef = useRef(false),
        mounted = useRef(true)
    const check = access.data?.check,
        answered =
            check && check.state !== "queued" ? `${check.state}:${check.checkedAt ?? check.requestedAt}` : undefined
    const [answerKey, setAnswerKey] = useState("none")
    if (answered && answered !== answerKey) setAnswerKey(answered)
    // React may unmount and mount the section again, as StrictMode does in development, so mounting sets it back
    useEffect(() => {
        mounted.current = true
        return () => {
            mounted.current = false
            runSeqRef.current++
            busyRef.current = false
        }
    }, [])
    const prevScopeRef = useRef(sessionScope)
    useEffect(() => {
        if (prevScopeRef.current === sessionScope) return
        prevScopeRef.current = sessionScope
        runSeqRef.current++
        busyRef.current = false
        run.current = undefined
        setAnswerKey("none")
        setState({ phase: "idle" })
    }, [sessionScope])
    useEffect(
        () => () => {
            if (state.phase === "ready") URL.revokeObjectURL(state.url)
        },
        [state],
    )
    useEffect(() => {
        if (!access.error) return
        if (state.phase === "checking" || state.phase === "reading") {
            runSeqRef.current++
            busyRef.current = false
            run.current = undefined
            setState({ phase: "error" })
        }
    }, [access.error, state.phase])
    const read = async (seq: number) => {
        const current = run.current
        if (!current || current.seq !== seq) return
        do {
            const { sessionToken: token, serverId: activeServerId } = scopeRef.current
            const answer = await client.query(dashboardApi.exportPage, {
                sessionToken: token,
                serverId: activeServerId,
                cursor: current.cursor,
            })
            if (!mounted.current || runSeqRef.current !== seq) return
            if (answer.status === "expired") {
                setState({ phase: "checking", resume: true })
                return
            }
            appendServerExportPage(current.file, answer.page)
            current.cursor = answer.page.cursor
            setState({ phase: "reading", records: count(current.file) })
        } while (current.cursor)
        if (!mounted.current || runSeqRef.current !== seq) return
        busyRef.current = false
        const name = `neonflux-server-export-${scopeRef.current.serverId}.json`
        setState({
            phase: "ready",
            name,
            records: count(current.file),
            url: URL.createObjectURL(
                new Blob([JSON.stringify({ ...current.file, lastPart: true }, null, 2)], { type: "application/json" }),
            ),
        })
    }
    // A start that waits for the bot's check asks again only once the check reaches a terminal state
    const resume = state.phase === "checking" && state.resume
    useEffect(() => {
        if (state.phase !== "checking" || access.error) return
        const seq = runSeqRef.current
        const currentRun = run.current
        if (!currentRun || currentRun.seq !== seq) return
        let active = true
        const { sessionToken: token, serverId: activeServerId } = scopeRef.current
        client
            .mutation(dashboardApi.exportStart, {
                sessionToken: token,
                serverId: activeServerId,
                ...(resume ? { resume } : {}),
            })
            .then(
                (result) => {
                    if (!active || !mounted.current || runSeqRef.current !== seq) return
                    if (result.status === "ok") {
                        setState({ phase: "reading", records: count(currentRun.file) })
                        read(seq).catch(() => {
                            if (mounted.current && runSeqRef.current === seq) {
                                busyRef.current = false
                                setState({ phase: "error" })
                            }
                        })
                    } else if (result.status !== "checking") {
                        busyRef.current = false
                        setState({ phase: result.status })
                    }
                },
                () => {
                    if (active && mounted.current && runSeqRef.current === seq) {
                        busyRef.current = false
                        setState({ phase: "error" })
                    }
                },
            )
        return () => {
            active = false
        }
    }, [state.phase, resume, answerKey, access.error, client])
    useEffect(() => {
        if (state.phase !== "checking") return
        const seq = runSeqRef.current
        const timer = window.setTimeout(() => {
            if (!mounted.current || runSeqRef.current !== seq) return
            runSeqRef.current++
            busyRef.current = false
            run.current = undefined
            setState({ phase: "failed" })
        }, CHECKING_TIMEOUT_MS)
        return () => window.clearTimeout(timer)
    }, [state.phase, resume, answerKey])
    const busy = state.phase === "checking" || state.phase === "reading"
    const begin = () => {
        if (busyRef.current || busy) return
        busyRef.current = true
        const seq = ++runSeqRef.current
        run.current = {
            seq,
            cursor: null,
            file: emptyServerExportFile(serverId, Date.now(), 1),
        }
        setState({ phase: "checking", resume: false })
    }
    const cancel = () => {
        runSeqRef.current++
        busyRef.current = false
        run.current = undefined
        setState({ phase: "idle" })
    }
    return (
        <section className="panel" aria-labelledby="export-title">
            <h2 id="export-title">Server export</h2>
            <h3>Readable records for server {serverId}</h3>
            <p className="notice">
                Keep this JSON file private. It includes moderation cases and appeals alongside settings, XP, profiles
                and showcases
            </p>
            <p className="muted">
                Server owner only. Every export is logged in the audit log, or DM{" "}
                <code>{dmCommand("!export", serverId, multi)}</code> to NeonFlux
            </p>
            {state.phase !== "idle" && (
                <div className="phase-stage" key={state.phase}>
                    {state.phase === "checking" && (
                        <p role="status">Checking with NeonFlux that you own this server…</p>
                    )}
                    {state.phase === "reading" && (
                        <p role="status">Reading the export… {state.records} records so far</p>
                    )}
                    {state.phase === "refused" && (
                        <p className="notice error" role="alert">
                            Only the server owner can export this server's data
                        </p>
                    )}
                    {state.phase === "failed" && (
                        <p className="notice error" role="alert">
                            NeonFlux could not check your access. The bot may be offline
                        </p>
                    )}
                    {state.phase === "error" && (
                        <p className="notice error" role="alert">
                            The export could not be read. Check your connection and try again
                        </p>
                    )}
                    {state.phase === "ready" && (
                        <div className="actions" role="status">
                            <span>
                                The export is ready with {state.records} {state.records === 1 ? "record" : "records"}
                            </span>{" "}
                            <a className="button" href={state.url} download={state.name}>
                                Save {state.name}
                            </a>
                        </div>
                    )}
                </div>
            )}
            <div className="actions">
                <button type="button" disabled={busy} data-saving={busy ? "true" : undefined} onClick={begin}>
                    {busy ? "Exporting…" : state.phase === "idle" ? "Export server data" : "Export again"}
                </button>
                {busy && (
                    <button type="button" className="secondary" onClick={cancel}>
                        Cancel
                    </button>
                )}
            </div>
            {openSection && (
                <div>
                    <h3>For moving or restoring settings</h3>
                    <div className="actions">
                        <button
                            className="secondary"
                            type="button"
                            disabled={busy}
                            onClick={() => openSection("templates")}
                        >
                            Portable settings for another server
                        </button>
                        <button
                            className="secondary"
                            type="button"
                            disabled={busy}
                            onClick={() => openSection("backup")}
                        >
                            Encrypted backup for this server
                        </button>
                    </div>
                </div>
            )}
        </section>
    )
}
