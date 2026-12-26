import { antiNukeRestorable } from "@neonflux/contracts/anti-nuke"
import type { AntiNukeIncident } from "@neonflux/contracts/anti-nuke"
import type { ConvexReactClient } from "convex/react"
import { useEffect, useRef, useState } from "react"
import type { DashboardCatalog } from "@neonflux/backend/dashboard-contracts"
import { dashboardApi } from "./dashboard-api"
import { roleName } from "./form-parts"
import { JobStatus } from "./job-status"
import { useLiveQuery } from "./live-query"
import { LoadProblem } from "./load-problem"
import { Empty } from "./page-parts"
import { requestError } from "./request-error"
import { localTime } from "./time"

/** What the account was caught doing */
const caught: Record<AntiNukeIncident["rule"], string> = {
    bans: "Many bans",
    kicks: "Many kicks",
    channels: "Many deleted channels",
    roles: "Many deleted roles",
    unbans: "Many lifted bans",
    prunes: "Members removed in bulk",
    webhooks: "Many new webhooks",
    creates: "Many new channels or roles",
    grants: "Dangerous permissions handed out",
    mixed: "Destruction of many kinds",
    slow: "Slow but steady destruction",
    colluding: "Accounts acting together",
}
const outcomeText: Record<AntiNukeIncident["outcome"], string> = {
    alert: "Alert only",
    pending: "Running",
    none: "Nothing to remove",
    succeeded: "Done",
    failed: "Failed",
    uncertain: "Not confirmed",
}
const lockdownText: Record<AntiNukeIncident["lockdown"], string> = {
    none: "",
    "not-allowed": "Lockdown wanted, but not allowed",
    started: "Lockdown started",
    "already-on": "Lockdown already on",
    failed: "Lockdown could not start",
}
const acted: Record<AntiNukeIncident["response"], string> = {
    alert: "Staff were told",
    strip: "Its dangerous roles were taken away",
    kick: "Kicked",
    ban: "Banned",
}
/** What one incident did, with what its restore left out */
function incidentResult(row: AntiNukeIncident, catalog: DashboardCatalog | undefined) {
    const roles = (ids: readonly string[]) => ids.map((id) => roleName(catalog, id)).join(", ")
    return [
        row.mode === "dry-run"
            ? "Watch only, nothing was done"
            : row.outcome === "succeeded"
              ? acted[row.response]
              : outcomeText[row.outcome],
        ...(lockdownText[row.lockdown] ? [lockdownText[row.lockdown]] : []),
        ...(row.restoredAt !== undefined
            ? [
                  `Roles given back${row.restoreGoneRoleIds?.length ? `, except ${roles(row.restoreGoneRoleIds)}, deleted since` : ""}`,
              ]
            : []),
        ...(row.restoreOutcome === "uncertain" ? ["Restore not confirmed"] : []),
        ...(row.restoreOutcome === "failed"
            ? [
                  `Restore not finished${row.restoreLeftRoleIds?.length ? `: ${roles(row.restoreLeftRoleIds)} ranks at or above NeonFlux` : ""}`,
              ]
            : []),
    ].join(". ")
}

type IncidentJob = {
    readonly id: string
    readonly state: "queued" | "applied" | "failed" | "conflict"
    readonly error?: string
    readonly createdAt: number
    readonly operation: { readonly type: string; readonly incidentNo?: number }
}
/**
 * The incident list of Private cases, with what can be done about each. Restoring and reading a member run as configuration jobs named only by
 * incident number, and need the server owner or an Administrator, as in chat, which only the bot can check. The newest such job shows how it
 * went, and the list is read again once a job asked for here finished
 */
export function AntiNukeIncidents({
    client,
    sessionToken,
    serverId,
    connected = true,
    incidents,
    changed,
    catalog,
}: {
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    connected?: boolean | undefined
    incidents: readonly AntiNukeIncident[]
    changed: () => void
    catalog?: DashboardCatalog | undefined
}) {
    const family = { sessionToken, serverId, family: "antinuke" as const }
    const snapshot = useLiveQuery(client, dashboardApi.configurationSnapshot, family)
    const [ticked, setTicked] = useState<number | undefined>()
    const [waiting, setWaiting] = useState<string | undefined>(),
        [asking, setAsking] = useState(false),
        [problem, setProblem] = useState("")
    const mountedRef = useRef(true)
    const inFlightRef = useRef(false)
    const requestRef = useRef<{ key: string; id: string } | undefined>(undefined)
    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
            inFlightRef.current = false
        }
    }, [])
    const jobs = ((snapshot.data as { jobs?: readonly IncidentJob[] } | undefined)?.jobs ?? []).filter(
        (job) => job.operation.type === "restore" || job.operation.type === "settle",
    )
    const newest = jobs.reduce<IncidentJob | undefined>(
        (latest, job) => (!latest || job.createdAt >= latest.createdAt ? job : latest),
        undefined,
    )
    const awaited = jobs.find((job) => job.id === waiting)
    const finished = awaited !== undefined && awaited.state !== "queued"
    useEffect(() => {
        if (!finished) return
        setWaiting(undefined)
        changed()
    }, [finished])
    const snapshotReady = snapshot.current && snapshot.fresh && !snapshot.error && snapshot.data !== undefined
    const busy = asking || waiting !== undefined || newest?.state === "queued"
    const queue = (operation: { type: "restore" | "settle"; incidentNo: number }) => {
        if (!connected || busy || inFlightRef.current || !snapshotReady) return
        const revision = snapshot.data?.configRevision
        if (revision === undefined) return
        const key = JSON.stringify({ operation, revision })
        if (requestRef.current?.key !== key) requestRef.current = { key, id: crypto.randomUUID() }
        const requestId = requestRef.current.id
        inFlightRef.current = true
        setProblem("")
        setAsking(true)
        client
            .action(dashboardApi.queueConfiguration, {
                ...family,
                operation,
                expectedConfigRevision: revision,
                requestId,
            } as never)
            .then(
                (result: { queued: boolean; jobId?: string }) => {
                    inFlightRef.current = false
                    if (!mountedRef.current) return
                    setAsking(false)
                    if (!result.queued || !result.jobId) {
                        requestRef.current = undefined
                        setProblem("Anti-nuke's settings changed just now, so nothing was asked. Try again")
                        return
                    }
                    requestRef.current = undefined
                    setWaiting(result.jobId)
                    setTicked(undefined)
                },
                (cause) => {
                    inFlightRef.current = false
                    if (!mountedRef.current) return
                    setAsking(false)
                    setProblem(requestError(cause, "That could not be asked for. Try again"))
                },
            )
    }
    if (!incidents.length) return <Empty title="No incidents" />
    return (
        <>
            {snapshot.error && <LoadProblem>The state of the incidents could not be loaded</LoadProblem>}
            {newest && (
                <p role="status">
                    {newest.operation.type === "restore" ? "Giving roles back" : "Checking the account"} for incident{" "}
                    {newest.operation.incidentNo}: <JobStatus state={newest.state} error={newest.error} />
                </p>
            )}
            {problem && (
                <p className="notice error" role="alert">
                    {problem}
                </p>
            )}
            <ul className="case-appeals" aria-label="Incidents">
                {incidents.map((row) => (
                    <li key={row.incidentNo}>
                        <strong>{caught[row.rule]}</strong>
                        <p>{incidentResult(row, catalog)}</p>
                        <small>
                            Incident {row.incidentNo}, {localTime(row.createdAt)}, member {row.actorId}
                        </small>
                        {row.outcome === "uncertain" && (
                            <button
                                type="button"
                                className="secondary"
                                aria-label={`Check the account of incident ${row.incidentNo}`}
                                disabled={!connected || !snapshotReady || busy}
                                onClick={() => queue({ type: "settle", incidentNo: row.incidentNo })}
                            >
                                Check the account
                            </button>
                        )}
                        {antiNukeRestorable(row) && (
                            <div className="case-decision">
                                <label className="confirm-check">
                                    <input
                                        type="checkbox"
                                        aria-label={`The account of incident ${row.incidentNo} may have its dangerous roles back`}
                                        checked={ticked === row.incidentNo}
                                        disabled={!connected || !snapshotReady || busy}
                                        onChange={(event) =>
                                            setTicked(event.target.checked ? row.incidentNo : undefined)
                                        }
                                    />
                                    This account may have its dangerous roles back
                                </label>
                                <button
                                    type="button"
                                    className="secondary"
                                    aria-label={`Give roles back from incident ${row.incidentNo}`}
                                    disabled={!connected || !snapshotReady || busy || ticked !== row.incidentNo}
                                    onClick={() => queue({ type: "restore", incidentNo: row.incidentNo })}
                                >
                                    Give roles back
                                </button>
                            </div>
                        )}
                    </li>
                ))}
            </ul>
        </>
    )
}
