import { appendServerExportPage, emptyServerExportFile, type ServerExportFile } from "@neonflux/contracts/server-export"
import { useEffect, useRef, useState } from "react"
import { dashboardApi } from "./dashboard-api"
import type { SectionProps } from "./dashboard-sections"
import { dmCommand } from "./dm-command"
import { useLiveQuery } from "./live-query"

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
}: Pick<SectionProps, "client" | "sessionToken" | "serverId" | "multi">) {
    const access = useLiveQuery(client, dashboardApi.privateAccess, { sessionToken, serverId })
    const [state, setState] = useState<Phase>({ phase: "idle" })
    const run = useRef<{ cursor: string | null; file: ServerExportFile }>(undefined),
        mounted = useRef(true)
    const check = access.data?.check,
        checkKey = check ? `${check.state}:${check.checkedAt ?? check.requestedAt}` : "none"
    // React may unmount and mount the section again, as StrictMode does in development, so mounting sets it back
    useEffect(() => {
        mounted.current = true
        return () => {
            mounted.current = false
        }
    }, [])
    useEffect(
        () => () => {
            if (state.phase === "ready") URL.revokeObjectURL(state.url)
        },
        [state],
    )
    const read = async () => {
        const current = run.current!
        do {
            const answer = await client.query(dashboardApi.exportPage, {
                sessionToken,
                serverId,
                cursor: current.cursor,
            })
            if (!mounted.current) return
            if (answer.status === "expired") {
                setState({ phase: "checking", resume: true })
                return
            }
            appendServerExportPage(current.file, answer.page)
            current.cursor = answer.page.cursor
            setState({ phase: "reading", records: count(current.file) })
        } while (current.cursor)
        const name = `neonflux-server-export-${serverId}.json`
        setState({
            phase: "ready",
            name,
            records: count(current.file),
            url: URL.createObjectURL(
                new Blob([JSON.stringify({ ...current.file, lastPart: true }, null, 2)], { type: "application/json" }),
            ),
        })
    }
    // A start that waits for the bot's check asks again when the check answers
    const resume = state.phase === "checking" && state.resume
    useEffect(() => {
        if (state.phase !== "checking") return
        let active = true
        client.mutation(dashboardApi.exportStart, { sessionToken, serverId, ...(resume ? { resume } : {}) }).then(
            (result) => {
                if (!active) return
                if (result.status === "ok") {
                    setState({ phase: "reading", records: count(run.current!.file) })
                    read().catch(() => {
                        if (mounted.current) setState({ phase: "error" })
                    })
                } else if (result.status !== "checking") setState({ phase: result.status })
            },
            () => {
                if (active) setState({ phase: "error" })
            },
        )
        return () => {
            active = false
        }
    }, [state.phase, resume, checkKey])
    const begin = () => {
        run.current = {
            cursor: null,
            file: emptyServerExportFile(serverId, Date.now(), 1),
        }
        setState({ phase: "checking", resume: false })
    }
    const busy = state.phase === "checking" || state.phase === "reading"
    return (
        <section className="panel" aria-labelledby="export-title">
            <h2 id="export-title">Server export</h2>
            <p className="muted">
                Download a readable JSON file of this server's settings, XP, profiles, and moderation cases. Separate
                from encrypted backups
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
                        <p role="status">
                            The export is ready with {state.records} {state.records === 1 ? "record" : "records"}{" "}
                            <a className="button" href={state.url} download={state.name}>
                                Save {state.name}
                            </a>
                        </p>
                    )}
                </div>
            )}
            <div className="actions">
                <button type="button" disabled={busy} data-saving={busy ? "true" : undefined} onClick={begin}>
                    {state.phase === "idle" ? "Export server data" : "Export again"}
                </button>
            </div>
        </section>
    )
}
