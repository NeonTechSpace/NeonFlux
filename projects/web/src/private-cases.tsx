import type { Appeal } from "@neonflux/contracts/appeal"
import type { ModerationCase } from "@neonflux/contracts/moderation"
import type { PrivateDataActionJob, PrivateDataActionOperation } from "@neonflux/contracts/private-data"
import type { DashboardPrivateResult, DashboardPrivateView } from "@neonflux/backend/dashboard-contracts"
import { useEffect, useRef, useState } from "react"
import { AntiNukeIncidents } from "./antinuke-incidents"
import { dashboardApi, sessionIdentity } from "./dashboard-api"
import type { SectionProps } from "./dashboard-sections"
import { useLiveQuery } from "./live-query"
import { useAnimatedMount, useSlidingThumb } from "./neonflux-art"
import { requestError } from "./request-error"
import { SectionSkeleton } from "./section-skeleton"
import { localTime } from "./time"

const COOLDOWN_NOTICE_MS = 3_500
const ACTION_SAFETY_TIMEOUT_MS = 15_000

function RefreshIcon() {
    return (
        <svg className="inline-refresh-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
            <path
                d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5V6H10"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </svg>
    )
}

function actionSummary(job: PrivateDataActionJob) {
    const op = job.operation
    switch (op.type) {
        case "case-reason":
            return `Update reason on case #${op.caseNo}`
        case "case-void":
            return `Void case #${op.caseNo}`
        case "case-erase":
            return `Erase case #${op.caseNo}`
        case "appeal-approve":
            return `Approve appeal #${op.appealNo}`
        case "appeal-reject":
            return `Reject appeal #${op.appealNo}`
    }
}

const caseViews: ReadonlyArray<{ type: "cases" | "appeals" | "open-appeals" | "incidents"; label: string }> = [
    { type: "cases", label: "Cases" },
    { type: "appeals", label: "Appeals" },
    { type: "open-appeals", label: "Waiting appeals" },
    { type: "incidents", label: "Anti-nuke incidents" },
]

const erased = <em>Erased by the server owner</em>
/** A case's reason. Staff may act without giving one */
const reasonOf = (row: ModerationCase) => (row.erased ? erased : row.reason || "No reason given")

/** What staff run to undo a sanction after one of its appeals was accepted, which never undoes it. The case link makes the
 *  backend check the target, so a command pasted for the wrong member fails */
function reversal(row: ModerationCase) {
    const member = row.targetId ?? "<member ID>"
    switch (row.action) {
        case "ban":
            return `!mod unban ${member} case ${row.caseNo}`
        case "timeout":
            return `!mod untimeout ${member} case ${row.caseNo}`
        case "quarantine":
            return `!security release ${member} case ${row.caseNo}`
        case "jail":
            return `!mod unjail ${member} case ${row.caseNo}`
        case "warn":
            return `!mod void ${row.caseNo}`
        default:
            return undefined
    }
}
function nextStep(row: ModerationCase, appeals: Appeal[]) {
    if (row.voided || !appeals.some((appeal) => appeal.status === "accepted")) return null
    const command = reversal(row)
    if (!command && row.action !== "kick") return null
    return (
        <>
            <h3>Next step</h3>
            {command ? (
                <>
                    <p>
                        Approving an appeal does not undo the sanction. To reverse it, run <code>{command}</code>
                    </p>
                    <p className="muted">
                        Check the member's current restrictions first, since a later case may replace this one. The
                        command needs moderation permission, and the prefix may differ if the server changed it
                    </p>
                </>
            ) : (
                <p>A kick has nothing to reverse</p>
            )}
        </>
    )
}

/** Private cases, appeals and member history. Every view asks the backend, which needs a live access check the bot answered,
 *  and records the view in the audit log. A passed check serves views for two minutes */
export function PrivateCasesSection({
    client,
    sessionToken,
    serverId,
    connected = true,
}: Pick<SectionProps, "client" | "sessionToken" | "serverId"> & Partial<Pick<SectionProps, "connected">>) {
    const access = useLiveQuery(client, dashboardApi.privateAccess, { sessionToken, serverId })
    const [view, setView] = useState<DashboardPrivateView>({ type: "cases" }),
        [trail, setTrail] = useState<DashboardPrivateView[]>([]),
        [dir, setDir] = useState<"tab" | "forward" | "back">("tab")
    const viewsRef = useRef<HTMLDivElement>(null)
    useSlidingThumb(viewsRef, view.type)
    const scopeKey = `${sessionIdentity(sessionToken)}:${serverId}`
    const viewKey = JSON.stringify(view)
    const [resultState, setResultState] = useState<{
            scopeKey: string
            viewKey: string
            value: DashboardPrivateResult
        }>(),
        [loadingView, setLoadingView] = useState(false),
        [dimView, setDimView] = useState(false),
        [failure, setFailure] = useState(""),
        [attempt, setAttempt] = useState(0),
        [rechecking, setRechecking] = useState(false),
        [recheckNotice, setRecheckNotice] = useState(0)
    const mountedRef = useRef(true)
    const actionInFlightRef = useRef(false)
    const actionSeqRef = useRef(0)
    const recheckPendingRef = useRef(false)
    const prevScopeRef = useRef(scopeKey)
    const recheckNoticePresence = useAnimatedMount(recheckNotice > 0, 220)
    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
            actionInFlightRef.current = false
            actionSeqRef.current++
        }
    }, [])
    useEffect(() => {
        if (prevScopeRef.current === scopeKey) return
        prevScopeRef.current = scopeKey
        recheckPendingRef.current = false
        actionInFlightRef.current = false
        actionSeqRef.current++
        setLoadingView(false)
        setRechecking(false)
        setRecheckNotice(0)
        setSubmittingAction(false)
        setPendingJobId("")
        setActionError("")
        setEraseConfirm("")
        setEditReason("")
        setAppealReasons({})
    }, [scopeKey])
    useEffect(() => {
        if (recheckNotice === 0) return
        const timer = setTimeout(() => setRecheckNotice(0), COOLDOWN_NOTICE_MS)
        return () => clearTimeout(timer)
    }, [recheckNotice])
    const [member, setMember] = useState("")
    const [actionError, setActionError] = useState(""),
        [submittingAction, setSubmittingAction] = useState(false),
        [pendingJobId, setPendingJobId] = useState(""),
        [editReason, setEditReason] = useState(""),
        [eraseConfirm, setEraseConfirm] = useState(""),
        [appealReasons, setAppealReasons] = useState<Record<number, string>>({})
    const check = access.data?.check,
        answered =
            check && check.state !== "queued" ? `${check.state}:${check.checkedAt ?? check.requestedAt}` : undefined
    // Kept during render, so the first render with an answered check already asks with its key, and asks once
    const [answerKey, setAnswerKey] = useState("none")
    if (answered && answered !== answerKey) setAnswerKey(answered)
    const pendingJob = pendingJobId ? access.data?.actions?.find((row) => row.id === pendingJobId) : undefined
    useEffect(() => {
        setEraseConfirm("")
        setEditReason("")
        setActionError("")
    }, [viewKey])
    useEffect(() => {
        if (!pendingJobId) return
        const timer = window.setTimeout(() => {
            setPendingJobId((current) => (current === pendingJobId ? "" : current))
        }, ACTION_SAFETY_TIMEOUT_MS)
        return () => window.clearTimeout(timer)
    }, [pendingJobId])
    useEffect(() => {
        if (!pendingJob) return
        if (pendingJob.state === "applied") {
            setPendingJobId("")
            setEraseConfirm("")
            setEditReason("")
            if (pendingJob.operation.type === "appeal-approve" || pendingJob.operation.type === "appeal-reject") {
                const appealNo = pendingJob.operation.appealNo
                setAppealReasons((prev) => {
                    if (!(appealNo in prev)) return prev
                    const next = { ...prev }
                    delete next[appealNo]
                    return next
                })
            }
            setAttempt((n) => n + 1)
        } else if (pendingJob.state === "failed") {
            setPendingJobId("")
        }
    }, [pendingJob?.id, pendingJob?.state])
    const latestAction = access.data?.actions?.[0]
    const actionBusy = submittingAction || Boolean(pendingJobId) || latestAction?.state === "queued"
    const actionsDisabled = !connected || actionBusy
    const submitPrivateAction = (operation: PrivateDataActionOperation) => {
        if (!connected || actionInFlightRef.current || actionBusy) return
        actionInFlightRef.current = true
        const seq = ++actionSeqRef.current
        setActionError("")
        setSubmittingAction(true)
        client
            .mutation(dashboardApi.privateQueueAction, {
                sessionToken,
                serverId,
                requestId: crypto.randomUUID(),
                operation,
            })
            .then(
                (queued) => {
                    if (!mountedRef.current || actionSeqRef.current !== seq) return
                    if (queued.status === "queued") setPendingJobId(queued.jobId)
                    else setActionError("Your access check needs to pass before this action can run. Try again")
                },
                (cause) => {
                    if (!mountedRef.current || actionSeqRef.current !== seq) return
                    setActionError(requestError(cause, "This action could not be queued. Try again"))
                },
            )
            .finally(() => {
                if (!mountedRef.current || actionSeqRef.current !== seq) return
                actionInFlightRef.current = false
                setSubmittingAction(false)
            })
    }
    // A view is asked for when it opens and again when the access check answers, so a passed check shows the view at once.
    // The check row is deleted a few minutes later, which must not ask again and record a view nobody made
    useEffect(() => {
        if (!access.data) {
            recheckPendingRef.current = false
            setLoadingView(false)
            setRechecking(false)
            return
        }
        let active = true
        setFailure("")
        setLoadingView(true)
        client.mutation(dashboardApi.privateView, { sessionToken, serverId, view }).then(
            (value) => {
                if (!active) return
                const wasRecheck = recheckPendingRef.current
                recheckPendingRef.current = false
                setResultState({ scopeKey, viewKey, value })
                setLoadingView(false)
                setRechecking(false)
                if (wasRecheck && (value.status === "refused" || value.status === "failed")) {
                    setRecheckNotice((n) => n + 1)
                } else if (value.status === "checking" || value.status === "ok") {
                    setRecheckNotice(0)
                }
            },
            (cause) => {
                if (!active) return
                recheckPendingRef.current = false
                setLoadingView(false)
                setRechecking(false)
                setFailure(requestError(cause, "This view could not be loaded. Check your connection and try again"))
            },
        )
        return () => {
            active = false
        }
    }, [Boolean(access.data), scopeKey, viewKey, answerKey, attempt])
    const recheckAccess = () => {
        if (!connected || rechecking || recheckPendingRef.current) return
        recheckPendingRef.current = true
        setRechecking(true)
        setRecheckNotice(0)
        setFailure("")
        setAttempt((n) => n + 1)
    }
    const open = (next: DashboardPrivateView) => {
        // The view already open has nothing to load and no step to go back to
        if (JSON.stringify(next) === viewKey) return
        recheckPendingRef.current = false
        setRecheckNotice(0)
        setDir("forward")
        setTrail([...trail, view])
        setView(next)
    }
    const back = () => {
        if (!trail.length) return
        recheckPendingRef.current = false
        setRecheckNotice(0)
        setDir("back")
        setView(trail.at(-1)!)
        setTrail((prev) => prev.slice(0, -1))
    }
    const top = (next: DashboardPrivateView) => {
        const sameView = JSON.stringify(next) === viewKey
        if (sameView && loadingView) return
        recheckPendingRef.current = false
        setRecheckNotice(0)
        setDir("tab")
        setTrail([])
        // The same view again changes nothing the load follows, so it asks to load again
        if (sameView) setAttempt((n) => n + 1)
        setView(next)
    }
    const activeResult = resultState?.scopeKey === scopeKey ? resultState : undefined
    const result = activeResult?.value
    const memberValid = /^[1-9]\d{0,18}$/.test(member)
    const data = result?.status === "ok" ? result.data : undefined
    const updatingView = Boolean(data) && !failure && (loadingView || activeResult?.viewKey !== viewKey)
    useEffect(() => {
        if (!updatingView) {
            setDimView(false)
            return
        }
        const timer = window.setTimeout(() => setDimView(true), 150)
        return () => window.clearTimeout(timer)
    }, [updatingView, viewKey])
    const caseRows = (cases: ModerationCase[]) => (
        <table className="audit-table">
            <thead>
                <tr>
                    <th>Case</th>
                    <th>When</th>
                    <th>Action</th>
                    <th>Member</th>
                    <th>Moderator</th>
                    <th>Outcome</th>
                    <th>Reason</th>
                </tr>
            </thead>
            <tbody>
                {cases.map((row) => (
                    <tr key={row.caseNo}>
                        <td data-label="Case">
                            <button
                                type="button"
                                className="secondary"
                                onClick={() => open({ type: "case", caseNo: row.caseNo })}
                            >
                                Case {row.caseNo}
                            </button>
                        </td>
                        <td data-label="When">{localTime(row.createdAt)}</td>
                        <td data-label="Action">
                            {row.action}
                            {row.voided ? ", voided" : ""}
                        </td>
                        <td data-label="Member">
                            {row.targetId ? (
                                <button
                                    type="button"
                                    className="secondary"
                                    aria-label={`History of member ${row.targetId}`}
                                    onClick={() => open({ type: "history", userId: row.targetId! })}
                                >
                                    {row.targetId}
                                </button>
                            ) : (
                                "None"
                            )}
                        </td>
                        <td data-label="Moderator">{row.actorId ?? row.origin}</td>
                        <td data-label="Outcome">{row.outcome}</td>
                        <td data-label="Reason">{reasonOf(row)}</td>
                    </tr>
                ))}
            </tbody>
        </table>
    )
    const appealRows = (appeals: Appeal[]) =>
        appeals.length ? (
            <ul className="request-list">
                {appeals.map((row) => {
                    const decisionText = appealReasons[row.appealNo] ?? ""
                    const canDecide = decisionText.trim().length > 0 && decisionText.trim().length <= 500
                    return (
                        <li key={row.appealNo}>
                            <strong>Appeal {row.appealNo}</strong>, case {row.caseNo}, member {row.userId}: {row.status}
                            , {localTime(row.createdAt)}
                            <p>{row.erased ? erased : row.text}</p>
                            {!row.erased && row.decisionReason && <p>Decision: {row.decisionReason}</p>}
                            {row.status === "open" && (
                                <div className="field-row">
                                    <label>
                                        Decision reason for appeal #{row.appealNo}
                                        <input
                                            maxLength={500}
                                            value={decisionText}
                                            disabled={actionsDisabled}
                                            onChange={(event) =>
                                                setAppealReasons((prev) => ({
                                                    ...prev,
                                                    [row.appealNo]: event.target.value,
                                                }))
                                            }
                                        />
                                    </label>
                                    <button
                                        type="button"
                                        className="secondary"
                                        disabled={actionsDisabled || !canDecide}
                                        onClick={() =>
                                            submitPrivateAction({
                                                type: "appeal-approve",
                                                appealNo: row.appealNo,
                                                reason: decisionText.trim(),
                                            })
                                        }
                                    >
                                        Approve appeal #{row.appealNo}
                                    </button>
                                    <button
                                        type="button"
                                        className="secondary"
                                        disabled={actionsDisabled || !canDecide}
                                        onClick={() =>
                                            submitPrivateAction({
                                                type: "appeal-reject",
                                                appealNo: row.appealNo,
                                                reason: decisionText.trim(),
                                            })
                                        }
                                    >
                                        Reject appeal #{row.appealNo}
                                    </button>
                                </div>
                            )}
                        </li>
                    )
                })}
            </ul>
        ) : (
            <p className="muted">No appeals</p>
        )
    const refused = access.data?.roleConfigured
        ? "You need this server's private data role to view private cases. Administrator permission alone is not enough"
        : "Only the server owner can view private cases until the owner names a private data role"
    const hasFooter =
        trail.length > 0 ||
        (data?.type === "cases" && Boolean(data.nextBeforeCaseNo)) ||
        (data?.type === "incidents" && Boolean(data.nextBeforeIncidentNo)) ||
        (data?.type === "history" && Boolean(data.nextBeforeCaseNo)) ||
        (data?.type === "case" && data.nextCorrectionsAfter !== undefined) ||
        (data?.type === "appeals" && Boolean(data.nextBeforeAppealNo)) ||
        (data?.type === "open-appeals" && Boolean(data.nextAfterAppealNo)) ||
        (check?.validUntil !== undefined && check.state === "passed")
    return (
        <section className="panel" aria-labelledby="private-title">
            <div className="panel-heading">
                <div className="panel-heading-title">
                    <h2 id="private-title">Private cases</h2>
                    {dimView && (
                        <span className="muted panel-heading-status" role="status">
                            Updating…
                        </span>
                    )}
                </div>
                <div ref={viewsRef} className="overview-filters" role="group" aria-label="Case views">
                    {caseViews.map((item) => {
                        const active = view.type === item.type
                        return (
                            <button
                                key={item.type}
                                type="button"
                                className={`filter-tab${active ? " is-active" : ""}`}
                                aria-pressed={active}
                                disabled={active && loadingView}
                                onClick={() => top({ type: item.type })}
                            >
                                {item.label}
                            </button>
                        )
                    })}
                </div>
            </div>
            <p className="muted">
                Moderation cases, appeals, member history, and anti-nuke incidents. Only the server owner and members
                with the private data role can view them, and every view is logged
            </p>
            <form
                className="inline-field"
                onSubmit={(event) => {
                    event.preventDefault()
                    if (memberValid && !loadingView) top({ type: "history", userId: member })
                }}
            >
                <label className="inline-field">
                    Member ID
                    <input
                        inputMode="numeric"
                        maxLength={19}
                        value={member}
                        onChange={(event) => setMember(event.target.value.trim())}
                    />
                </label>
                <button type="submit" className="secondary" disabled={!memberValid || loadingView}>
                    Show history
                </button>
            </form>
            {access.error && (
                <p className="notice error" role="alert">
                    Private cases are not available to you in this server. Refresh your sign-in
                </p>
            )}
            {failure && (
                <p className="notice error" role="alert">
                    {failure}
                </p>
            )}
            {actionError && (
                <p className="notice error" role="alert">
                    {actionError}
                </p>
            )}
            {latestAction && (
                <p
                    className={latestAction.state === "failed" ? "notice error" : "notice"}
                    role={latestAction.state === "failed" ? "alert" : "status"}
                >
                    {actionSummary(latestAction)}:{" "}
                    {latestAction.state === "queued"
                        ? "Waiting for bot…"
                        : latestAction.state === "applied"
                          ? "Applied"
                          : (latestAction.error ?? "Failed")}
                </p>
            )}
            {!access.error &&
                !failure &&
                (!result ? (
                    <SectionSkeleton inline variant="table" label="Loading…" />
                ) : result.status === "checking" ? (
                    <SectionSkeleton inline variant="table" label="Checking your access with NeonFlux…" />
                ) : null)}
            {recheckNoticePresence.mounted && (
                <div
                    className="notice-collapse"
                    data-state={recheckNoticePresence.state}
                    aria-hidden={recheckNoticePresence.isClosing || undefined}
                    inert={recheckNoticePresence.isClosing ? true : undefined}
                    onTransitionEnd={recheckNoticePresence.onTransitionEnd}
                >
                    <div className="notice-collapse-inner">
                        <p className="notice" role="status">
                            Checked just now
                        </p>
                    </div>
                </div>
            )}
            {result?.status === "refused" && (
                <p className="notice error" role="alert">
                    <span>{refused}</span>
                    <button
                        type="button"
                        className="secondary"
                        data-refreshing={rechecking ? "true" : undefined}
                        disabled={!connected || rechecking}
                        onClick={recheckAccess}
                    >
                        <RefreshIcon />
                        <span>{rechecking ? "Checking…" : "Check again"}</span>
                    </button>
                </p>
            )}
            {result?.status === "failed" && (
                <p className="notice error" role="alert">
                    <span>NeonFlux could not check your access. The bot may be offline</span>
                    <button
                        type="button"
                        className="secondary"
                        data-refreshing={rechecking ? "true" : undefined}
                        disabled={!connected || rechecking}
                        onClick={recheckAccess}
                    >
                        <RefreshIcon />
                        <span>{rechecking ? "Checking…" : "Try again"}</span>
                    </button>
                </p>
            )}
            {data && activeResult && (
                <div
                    className="private-view-stage"
                    key={activeResult.viewKey}
                    data-dir={dir}
                    data-stale={dimView ? "true" : undefined}
                >
                    {data.type === "cases" &&
                        (data.cases.length ? caseRows(data.cases) : <p className="muted">No cases</p>)}
                    {data.type === "appeals" && appealRows(data.appeals)}
                    {data.type === "open-appeals" &&
                        (data.appeals.length ? (
                            appealRows(data.appeals)
                        ) : (
                            <p className="muted">No appeals wait for review</p>
                        ))}
                    {data.type === "incidents" && (
                        <AntiNukeIncidents
                            client={client}
                            sessionToken={sessionToken}
                            serverId={serverId}
                            connected={connected}
                            incidents={data.incidents}
                            changed={() => setAttempt((n) => n + 1)}
                        />
                    )}
                    {data.type === "history" && (
                        <>
                            <h3>Member {data.userId}</h3>
                            {data.cases.length ? caseRows(data.cases) : <p className="muted">No cases</p>}
                            <h3>Appeals</h3>
                            {appealRows(data.appeals)}
                        </>
                    )}
                    {data.type === "case" && (
                        <>
                            <h3>Case {data.case.caseNo}</h3>
                            <ul className="request-list">
                                <li>
                                    {data.case.action}, {data.case.outcome}
                                    {data.case.voided ? ", voided" : ""}, {localTime(data.case.createdAt)}
                                </li>
                                <li>
                                    Member: {data.case.targetId ?? "None"}
                                    {data.case.channelId ? `, channel ${data.case.channelId}` : ""}
                                </li>
                                <li>
                                    Moderator: {data.case.actorId ?? data.case.origin}
                                    {data.case.ruleName ? `, rule ${data.case.ruleName}` : ""}
                                    {data.case.linkedCaseNo ? `, linked to case ${data.case.linkedCaseNo}` : ""}
                                </li>
                                <li>Reason: {reasonOf(data.case)}</li>
                            </ul>
                            {!data.case.erased && (
                                <div className="role-section">
                                    <form
                                        className="field-row"
                                        onSubmit={(event) => {
                                            event.preventDefault()
                                            const reason = editReason.trim()
                                            if (reason && reason.length <= 500)
                                                submitPrivateAction({
                                                    type: "case-reason",
                                                    caseNo: data.case.caseNo,
                                                    reason,
                                                })
                                        }}
                                    >
                                        <label>
                                            New case reason
                                            <input
                                                maxLength={500}
                                                value={editReason}
                                                disabled={actionsDisabled}
                                                onChange={(event) => setEditReason(event.target.value)}
                                            />
                                        </label>
                                        <button
                                            type="submit"
                                            className="secondary"
                                            disabled={
                                                actionsDisabled || !editReason.trim() || editReason.trim().length > 500
                                            }
                                        >
                                            Edit reason
                                        </button>
                                    </form>
                                    {data.case.action === "warn" && !data.case.voided && (
                                        <div className="actions">
                                            <button
                                                type="button"
                                                className="secondary"
                                                disabled={actionsDisabled}
                                                onClick={() =>
                                                    submitPrivateAction({ type: "case-void", caseNo: data.case.caseNo })
                                                }
                                            >
                                                Void warning
                                            </button>
                                        </div>
                                    )}
                                    {check?.owner === true && (
                                        <form
                                            className="field-row"
                                            onSubmit={(event) => {
                                                event.preventDefault()
                                                if (eraseConfirm.trim() === "ERASE")
                                                    submitPrivateAction({
                                                        type: "case-erase",
                                                        caseNo: data.case.caseNo,
                                                        confirm: "erase",
                                                    })
                                            }}
                                        >
                                            <label>
                                                Type ERASE to erase case text
                                                <input
                                                    maxLength={16}
                                                    value={eraseConfirm}
                                                    disabled={actionsDisabled}
                                                    onChange={(event) => setEraseConfirm(event.target.value)}
                                                />
                                            </label>
                                            <button
                                                type="submit"
                                                className="danger-button"
                                                data-armed={
                                                    connected && eraseConfirm.trim() === "ERASE" ? "true" : undefined
                                                }
                                                disabled={actionsDisabled || eraseConfirm.trim() !== "ERASE"}
                                            >
                                                Erase case
                                            </button>
                                        </form>
                                    )}
                                </div>
                            )}
                            <h3>Corrections</h3>
                            {data.corrections.length ? (
                                <ul className="request-list">
                                    {data.corrections.map((row, index) => (
                                        <li key={`${row.createdAt}-${row.type}-${row.actorId}-${index}`}>
                                            {row.type === "void" ? "Voided" : "Reason corrected"} by {row.actorId},{" "}
                                            {localTime(row.createdAt)}: {row.previousReason || "No reason given"} →{" "}
                                            {row.reason || "No reason given"}
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <p className="muted">No corrections</p>
                            )}
                            <h3>Appeals</h3>
                            {appealRows(data.appeals)}
                            {nextStep(data.case, data.appeals)}
                        </>
                    )}
                </div>
            )}
            {hasFooter && (
                <div className="actions">
                    {trail.length > 0 && (
                        <button type="button" className="secondary" disabled={loadingView} onClick={back}>
                            Back
                        </button>
                    )}
                    {data?.type === "cases" && data.nextBeforeCaseNo && (
                        <button
                            type="button"
                            className="secondary"
                            disabled={loadingView}
                            onClick={() => open({ type: "cases", beforeCaseNo: data.nextBeforeCaseNo! })}
                        >
                            Older cases
                        </button>
                    )}
                    {data?.type === "incidents" && data.nextBeforeIncidentNo && (
                        <button
                            type="button"
                            className="secondary"
                            disabled={loadingView}
                            onClick={() => open({ type: "incidents", beforeIncidentNo: data.nextBeforeIncidentNo! })}
                        >
                            Older incidents
                        </button>
                    )}
                    {data?.type === "history" && data.nextBeforeCaseNo && (
                        <button
                            type="button"
                            className="secondary"
                            disabled={loadingView}
                            onClick={() =>
                                open({ type: "history", userId: data.userId, beforeCaseNo: data.nextBeforeCaseNo! })
                            }
                        >
                            Older cases
                        </button>
                    )}
                    {data?.type === "case" && data.nextCorrectionsAfter !== undefined && (
                        <button
                            type="button"
                            className="secondary"
                            disabled={loadingView}
                            onClick={() =>
                                open({
                                    type: "case",
                                    caseNo: data.case.caseNo,
                                    correctionsAfter: data.nextCorrectionsAfter!,
                                })
                            }
                        >
                            Later corrections
                        </button>
                    )}
                    {data?.type === "appeals" && data.nextBeforeAppealNo && (
                        <button
                            type="button"
                            className="secondary"
                            disabled={loadingView}
                            onClick={() => open({ type: "appeals", beforeAppealNo: data.nextBeforeAppealNo! })}
                        >
                            Older appeals
                        </button>
                    )}
                    {data?.type === "open-appeals" && data.nextAfterAppealNo && (
                        <button
                            type="button"
                            className="secondary"
                            disabled={loadingView}
                            onClick={() => open({ type: "open-appeals", afterAppealNo: data.nextAfterAppealNo! })}
                        >
                            More
                        </button>
                    )}
                    {check?.validUntil !== undefined && check.state === "passed" && (
                        <span className="muted">
                            Access checked {localTime(check.checkedAt!)}. NeonFlux checks again after{" "}
                            {localTime(check.validUntil)}
                        </span>
                    )}
                </div>
            )}
        </section>
    )
}
