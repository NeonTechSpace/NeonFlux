import { plainName } from "./form-parts"
import type { Appeal } from "@neonflux/contracts/appeal"
import { metadataMessageLink } from "@neonflux/contracts/metadata-logs"
import type { ModerationCase } from "@neonflux/contracts/moderation"
import type { PrivateDataActionJob, PrivateDataActionOperation } from "@neonflux/contracts/private-data"
import type {
    DashboardCatalog,
    DashboardPrivateResult,
    DashboardPrivateView,
} from "@neonflux/backend/dashboard-contracts"
import { useEffect, useRef, useState } from "react"
import type { ReactNode } from "react"
import { AntiNukeIncidents } from "./antinuke-incidents"
import { useClosedNotices } from "./closed-notices"
import { CopyInstruction } from "./copy-instruction"
import { useStoredDraft } from "./drafts"
import { dashboardApi, sessionIdentity } from "./dashboard-api"
import type { SectionProps } from "./dashboard-sections"
import { useLiveQuery } from "./live-query"
import { LoadProblem } from "./load-problem"
import { useAnimatedMount } from "./neonflux-art"
import { Empty } from "./page-parts"
import { requestError } from "./request-error"
import { SectionSkeleton } from "./section-skeleton"
import { localTime } from "./time"
import { MemberPicker, useMemberSearch } from "./member-search"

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
    { type: "open-appeals", label: "Waiting appeals" },
    { type: "appeals", label: "All appeals" },
    { type: "incidents", label: "Anti-nuke" },
]

const erased = <em>Erased by the server owner</em>
/** A case's reason. Staff may act without giving one */
const reasonOf = (row: ModerationCase) => (row.erased ? erased : row.reason || "No reason given")
/** What happened, in a word or two, and how heavy it was */
const actions: Record<ModerationCase["action"], { name: string; weight: "heavy" | "firm" | "light" | "undone" }> = {
    ban: { name: "Ban", weight: "heavy" },
    kick: { name: "Kick", weight: "heavy" },
    jail: { name: "Jail", weight: "heavy" },
    timeout: { name: "Time-out", weight: "firm" },
    quarantine: { name: "Quarantine", weight: "firm" },
    warn: { name: "Warning", weight: "firm" },
    delete: { name: "Message deleted", weight: "light" },
    purge: { name: "Messages deleted", weight: "light" },
    slowmode: { name: "Slow mode", weight: "light" },
    lock: { name: "Channel locked", weight: "light" },
    log: { name: "Written down", weight: "light" },
    unban: { name: "Ban lifted", weight: "undone" },
    untimeout: { name: "Time-out lifted", weight: "undone" },
    release: { name: "Quarantine lifted", weight: "undone" },
    unjail: { name: "Out of jail", weight: "undone" },
    unlock: { name: "Channel opened", weight: "undone" },
}
const origins: Record<ModerationCase["origin"], string> = {
    manual: "staff",
    automod: "a filter",
    security: "a join check",
    penalty: "the warning limit",
    jail: "the end of a jail",
}
/** Who opened a case: The viewer, staff, a named filter, or what NeonFlux did by itself. The open file names staff by ID */
const openedBy = (row: ModerationCase, viewer: string | undefined, full = false) =>
    row.actorId
        ? row.actorId === viewer
            ? "you"
            : full
              ? `staff member ${row.actorId}`
              : "staff"
        : row.ruleName
          ? `the filter ${plainName(row.ruleName)}`
          : origins[row.origin]
/** What is special about a case. One that simply worked says nothing */
const caseMarks = (row: ModerationCase) =>
    [
        row.voided && "Voided",
        row.outcome === "pending" && "Still running",
        row.outcome === "failed" && "Failed",
        row.outcome === "uncertain" && "Not confirmed",
    ].filter((mark) => mark !== false)
const appealStates: Record<Appeal["status"], string> = {
    open: "Waiting",
    accepted: "Accepted",
    rejected: "Rejected",
    withdrawn: "Withdrawn",
}

interface Texts {
    /** Answers to appeals and corrected reasons of cases, by their numbers */
    answers: Record<number, string>
    reasons: Record<number, string>
}
const noTexts: Texts = { answers: {}, reasons: {} }
/** A channel by its name, or by its ID in the member view, which knows no names */
const placeOf = (catalog: DashboardCatalog | undefined, id: string) => {
    const name = catalog?.channels.find((channel) => channel.id === id)?.name
    return name ? `#${name}` : `channel ${id}`
}
/** What staff run to undo a sanction after one of its appeals was accepted, which never undoes it. The case link makes the
 *  backend check the target, so a command pasted for the wrong member fails */
function reversal(row: ModerationCase, prefix: string) {
    const member = row.targetId ?? "<member ID>"
    switch (row.action) {
        case "ban":
            return `${prefix}mod unban ${member} case ${row.caseNo}`
        case "timeout":
            return `${prefix}mod untimeout ${member} case ${row.caseNo}`
        case "quarantine":
            return `${prefix}security release ${member} case ${row.caseNo}`
        case "jail":
            return `${prefix}mod unjail ${member} case ${row.caseNo}`
        case "warn":
            return `${prefix}mod void ${row.caseNo}`
        default:
            return undefined
    }
}
function nextStep(row: ModerationCase, appeals: Appeal[], prefix: string) {
    if (row.voided || !appeals.some((appeal) => appeal.status === "accepted")) return null
    const command = reversal(row, prefix)
    return command ? (
        <div className="case-next">
            <h2>It still stands. This undoes it in chat</h2>
            <CopyInstruction text={command} label="Copy the command" />
        </div>
    ) : null
}

/** Private cases, appeals and member history. Every view asks the backend, which needs a live access check the bot answered,
 *  and records the view in the audit log. A passed check serves views for two minutes */
export function PrivateCasesSection({
    client,
    sessionToken,
    serverId,
    userId,
    connected = true,
    catalog,
}: Pick<SectionProps, "client" | "sessionToken" | "serverId"> &
    Partial<Pick<SectionProps, "connected" | "userId" | "catalog">>) {
    const access = useLiveQuery(client, dashboardApi.privateAccess, { sessionToken, serverId })
    const [view, setView] = useState<DashboardPrivateView>({ type: "cases" }),
        [trail, setTrail] = useState<DashboardPrivateView[]>([]),
        [dir, setDir] = useState<"tab" | "forward" | "back">("tab")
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
        texts.clear()
    }, [scopeKey])
    useEffect(() => {
        if (recheckNotice === 0) return
        const timer = setTimeout(() => setRecheckNotice(0), COOLDOWN_NOTICE_MS)
        return () => clearTimeout(timer)
    }, [recheckNotice])
    const memberSearch = useMemberSearch()
    const [member, setMember] = useState("")
    const [actionError, setActionError] = useState(""),
        [submittingAction, setSubmittingAction] = useState(false),
        [pendingJobId, setPendingJobId] = useState(""),
        [eraseConfirm, setEraseConfirm] = useState("")
    // What someone writes about a case or an appeal stays when they look something up on another page
    const texts = useStoredDraft<Texts>("texts", noTexts, "Case answers"),
        latestTexts = useRef(texts.value)
    latestTexts.current = texts.value
    const write = (kind: keyof Texts, no: number, text: string) => {
        const { [no]: _old, ...others } = latestTexts.current[kind],
            next = { ...latestTexts.current, [kind]: text ? { ...others, [no]: text } : others }
        latestTexts.current = next
        if (Object.keys(next.answers).length + Object.keys(next.reasons).length) texts.set(next)
        else texts.clear()
    }
    const [closed, close] = useClosedNotices(),
        earlier = useRef<ReadonlySet<string>>(undefined)
    if (access.data && !earlier.current)
        earlier.current = new Set(
            (access.data.actions ?? []).filter((row) => row.state !== "queued").map((row) => row.id),
        )
    const check = access.data?.check,
        answered =
            check && check.state !== "queued" ? `${check.state}:${check.checkedAt ?? check.requestedAt}` : undefined
    // Kept during render, so the first render with an answered check already asks with its key, and asks once
    const [answerKey, setAnswerKey] = useState("none")
    if (answered && answered !== answerKey) setAnswerKey(answered)
    const pendingJob = pendingJobId ? access.data?.actions?.find((row) => row.id === pendingJobId) : undefined
    useEffect(() => {
        setEraseConfirm("")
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
            const { operation } = pendingJob
            if (operation.type === "appeal-approve" || operation.type === "appeal-reject")
                write("answers", operation.appealNo, "")
            else if (operation.type === "case-reason") write("reasons", operation.caseNo, "")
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
    const memberLink = (memberId: string, label = memberId) => (
        <button
            type="button"
            className="case-member"
            aria-label={`History of member ${memberId}`}
            onClick={() => open({ type: "history", userId: memberId })}
        >
            {label}
        </button>
    )
    const caseRows = (cases: ModerationCase[]) =>
        cases.length ? (
            <ul className="case-files" aria-label="Cases">
                {cases.map((row) => (
                    <li key={row.caseNo} data-weight={row.voided ? "undone" : actions[row.action].weight}>
                        <button
                            type="button"
                            className="case-open"
                            aria-label={`Case ${row.caseNo}`}
                            aria-describedby={`case-${row.caseNo}`}
                            onClick={() => open({ type: "case", caseNo: row.caseNo })}
                        />
                        <div id={`case-${row.caseNo}`}>
                            <strong>
                                {actions[row.action].name}, case {row.caseNo}
                                {caseMarks(row).map((mark) => (
                                    <span key={mark} className="case-mark">
                                        {mark}
                                    </span>
                                ))}
                            </strong>
                            <p>{reasonOf(row)}</p>
                        </div>
                        <div>
                            <time dateTime={new Date(row.createdAt).toISOString()}>{localTime(row.createdAt)}</time>
                            {row.targetId && memberLink(row.targetId, `Member ${row.targetId}`)}
                        </div>
                    </li>
                ))}
            </ul>
        ) : (
            <Empty title="No cases" />
        )
    const decision = (row: Appeal) => {
        const text = texts.value.answers[row.appealNo] ?? "",
            ready = text.trim().length > 0 && text.trim().length <= 500
        const decide = (type: "appeal-approve" | "appeal-reject", label: string, className: string) => (
            <button
                type="button"
                className={className}
                aria-label={`${label} appeal ${row.appealNo}`}
                disabled={actionsDisabled || !ready}
                onClick={() => submitPrivateAction({ type, appealNo: row.appealNo, reason: text.trim() })}
            >
                {label}
            </button>
        )
        return (
            <div className="case-decision">
                <label>
                    Answer to the member
                    <textarea
                        aria-label={`Answer to appeal ${row.appealNo}`}
                        rows={2}
                        maxLength={500}
                        value={text}
                        disabled={actionsDisabled}
                        onChange={(event) => write("answers", row.appealNo, event.target.value)}
                    />
                </label>
                <div className="actions">
                    {decide("appeal-approve", "Accept", "button")}
                    {decide("appeal-reject", "Reject", "secondary")}
                </div>
            </div>
        )
    }
    const appealRows = (appeals: Appeal[], empty: string, inCase = false) =>
        appeals.length ? (
            <ul className="case-appeals" aria-label="Appeals">
                {appeals.map((row) => (
                    <li key={row.appealNo} data-status={row.status}>
                        <strong>
                            Appeal {row.appealNo}
                            <span className="case-mark">{appealStates[row.status]}</span>
                        </strong>
                        <blockquote>{row.erased ? erased : row.text}</blockquote>
                        <small>
                            {localTime(row.createdAt)}
                            {!inCase && (
                                <>
                                    , by {memberLink(row.userId)} about{" "}
                                    <button
                                        type="button"
                                        className="case-member"
                                        onClick={() => open({ type: "case", caseNo: row.caseNo })}
                                    >
                                        case {row.caseNo}
                                    </button>
                                </>
                            )}
                        </small>
                        {!row.erased && row.decisionReason && (
                            <p>
                                <strong>Answer:</strong> {row.decisionReason}
                            </p>
                        )}
                        {row.status === "open" && decision(row)}
                    </li>
                ))}
            </ul>
        ) : (
            <p className="muted">{empty}</p>
        )
    /** A step in a case's story */
    const step = (key: string, at: number, what: ReactNode) => (
        <li key={key}>
            <time dateTime={new Date(at).toISOString()}>{localTime(at)}</time>
            <div>{what}</div>
        </li>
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
        (data?.type === "open-appeals" && Boolean(data.nextAfterAppealNo))
    const file = data?.type === "case" ? data.case : undefined,
        editReason = file ? (texts.value.reasons[file.caseNo] ?? "") : ""
    // What worked on an earlier visit is no news, and what did not work then only stands there quietly
    const old = latestAction !== undefined && Boolean(earlier.current?.has(latestAction.id)),
        shownAction =
            latestAction && !closed.has(latestAction.id) && !(old && latestAction.state === "applied")
                ? latestAction
                : undefined
    return (
        <section className="cases" aria-label="Private cases">
            <div className="cases-bar panel-heading">
                <div className="case-views" role="group" aria-label="Case views">
                    {caseViews.map((item) => {
                        const active = view.type === item.type
                        return (
                            <button
                                key={item.type}
                                type="button"
                                aria-pressed={active}
                                disabled={active && loadingView}
                                onClick={() => top({ type: item.type })}
                            >
                                {item.label}
                            </button>
                        )
                    })}
                </div>
                <form
                    className="cases-find"
                    onSubmit={(event) => {
                        event.preventDefault()
                        if (memberValid && !loadingView) top({ type: "history", userId: member })
                    }}
                >
                    {memberSearch ? (
                        <MemberPicker
                            search={memberSearch}
                            label="Member"
                            hideLabel
                            value={member ? [member] : []}
                            onChange={([id]) => setMember(id ?? "")}
                        />
                    ) : (
                        <input
                            aria-label="Member ID"
                            placeholder="Member ID"
                            title="In Fluxer, open the member's menu and choose Copy user ID"
                            inputMode="numeric"
                            maxLength={19}
                            value={member}
                            onChange={(event) => setMember(event.target.value.trim())}
                        />
                    )}
                    <button type="submit" className="secondary" disabled={!memberValid || loadingView}>
                        Show history
                    </button>
                </form>
                {dimView && (
                    <span className="muted panel-heading-status" role="status">
                        Updating…
                    </span>
                )}
            </div>
            {access.error && <LoadProblem>Private cases are not available to you in this server</LoadProblem>}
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
            {shownAction && (
                <p
                    className={shownAction.state === "failed" && !old ? "notice error" : "notice"}
                    role={shownAction.state === "failed" && !old ? "alert" : "status"}
                >
                    <span>
                        {actionSummary(shownAction)}:{" "}
                        {shownAction.state === "queued"
                            ? "Waiting for bot…"
                            : shownAction.state === "applied"
                              ? "Applied"
                              : (shownAction.error ?? "Failed")}
                    </span>
                    {shownAction.state !== "queued" && (
                        <button type="button" className="quiet" onClick={() => close(shownAction.id)}>
                            Close
                        </button>
                    )}
                </p>
            )}
            {!access.error &&
                !failure &&
                (!result ? (
                    <SectionSkeleton inline label="Loading…" />
                ) : result.status === "checking" ? (
                    <SectionSkeleton inline label="Checking your access with NeonFlux…" />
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
                    {data.type === "cases" && caseRows(data.cases)}
                    {data.type === "appeals" && appealRows(data.appeals, "No appeals")}
                    {data.type === "open-appeals" && appealRows(data.appeals, "No appeals wait for an answer")}
                    {data.type === "incidents" && (
                        <AntiNukeIncidents
                            client={client}
                            sessionToken={sessionToken}
                            serverId={serverId}
                            connected={connected}
                            incidents={data.incidents}
                            catalog={catalog}
                            changed={() => setAttempt((n) => n + 1)}
                        />
                    )}
                    {data.type === "history" && (
                        <>
                            <h2 className="case-title">Member {data.userId}</h2>
                            {caseRows(data.cases)}
                            <h2>Appeals</h2>
                            {appealRows(data.appeals, "No appeals")}
                        </>
                    )}
                    {data.type === "case" && file && (
                        <article
                            className="case-file"
                            data-weight={file.voided ? "undone" : actions[file.action].weight}
                        >
                            <header>
                                <h2 className="case-title">
                                    {actions[file.action].name}, case {file.caseNo}
                                    {caseMarks(file).map((mark) => (
                                        <span key={mark} className="case-mark">
                                            {mark}
                                        </span>
                                    ))}
                                </h2>
                                {file.targetId && <p>Member {memberLink(file.targetId)}</p>}
                                {file.caught && <p>{file.caught} messages caught in a row</p>}
                                <blockquote>{reasonOf(file)}</blockquote>
                                {file.message && (
                                    <p>
                                        <a
                                            href={metadataMessageLink(
                                                serverId,
                                                file.message.channelId,
                                                file.message.messageId,
                                            )}
                                            target="_blank"
                                            rel="noreferrer"
                                        >
                                            See the message
                                        </a>
                                    </p>
                                )}
                            </header>
                            <ol className="case-story" aria-label="What happened">
                                {step(
                                    "opened",
                                    file.createdAt,
                                    <>
                                        Opened by {openedBy(file, userId, true)}
                                        {file.actorId && file.ruleName ? `, filter ${plainName(file.ruleName)}` : ""}
                                        {file.channelId ? `, in ${placeOf(catalog, file.channelId)}` : ""}
                                        {file.linkedCaseNo && (
                                            <>
                                                , after{" "}
                                                <button
                                                    type="button"
                                                    className="case-member"
                                                    onClick={() => open({ type: "case", caseNo: file.linkedCaseNo! })}
                                                >
                                                    case {file.linkedCaseNo}
                                                </button>
                                            </>
                                        )}
                                    </>,
                                )}
                                {data.corrections.map((row, index) =>
                                    step(
                                        `${row.createdAt}-${index}`,
                                        row.createdAt,
                                        <>
                                            {row.type === "void" ? "Voided" : "Reason corrected"} by{" "}
                                            {row.actorId === userId ? "you" : `staff member ${row.actorId}`}
                                            {row.previousReason !== row.reason && (
                                                <p>
                                                    <del>{row.previousReason || "No reason given"}</del>{" "}
                                                    <ins>{row.reason || "No reason given"}</ins>
                                                </p>
                                            )}
                                        </>,
                                    ),
                                )}
                            </ol>
                            {data.appeals.length > 0 && (
                                <>
                                    <h2>Appeals</h2>
                                    {appealRows(data.appeals, "No appeals", true)}
                                </>
                            )}
                            {nextStep(file, data.appeals, access.data?.prefix ?? "!")}
                            {!file.erased && (
                                <div className="case-actions">
                                    <details>
                                        <summary>Correct the reason</summary>
                                        <form
                                            onSubmit={(event) => {
                                                event.preventDefault()
                                                const reason = editReason.trim()
                                                if (reason && reason.length <= 500)
                                                    submitPrivateAction({
                                                        type: "case-reason",
                                                        caseNo: file.caseNo,
                                                        reason,
                                                    })
                                            }}
                                        >
                                            <label>
                                                New reason
                                                <textarea
                                                    rows={2}
                                                    maxLength={500}
                                                    value={editReason}
                                                    disabled={actionsDisabled}
                                                    onChange={(event) =>
                                                        write("reasons", file.caseNo, event.target.value)
                                                    }
                                                />
                                            </label>
                                            <button
                                                type="submit"
                                                disabled={
                                                    actionsDisabled ||
                                                    !editReason.trim() ||
                                                    editReason.trim().length > 500
                                                }
                                            >
                                                Save reason
                                            </button>
                                        </form>
                                    </details>
                                    {file.action === "warn" && !file.voided && (
                                        <button
                                            type="button"
                                            className="secondary"
                                            disabled={actionsDisabled}
                                            onClick={() =>
                                                submitPrivateAction({ type: "case-void", caseNo: file.caseNo })
                                            }
                                        >
                                            Void warning
                                        </button>
                                    )}
                                    {check?.owner === true && (
                                        <details>
                                            <summary>Erase this case</summary>
                                            <form
                                                onSubmit={(event) => {
                                                    event.preventDefault()
                                                    if (eraseConfirm.trim() === "ERASE")
                                                        submitPrivateAction({
                                                            type: "case-erase",
                                                            caseNo: file.caseNo,
                                                            confirm: "erase",
                                                        })
                                                }}
                                            >
                                                <p>Its text and that of its appeals is gone for good. The case stays</p>
                                                <label>
                                                    Type ERASE to confirm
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
                                                        connected && eraseConfirm.trim() === "ERASE"
                                                            ? "true"
                                                            : undefined
                                                    }
                                                    disabled={actionsDisabled || eraseConfirm.trim() !== "ERASE"}
                                                >
                                                    Erase case
                                                </button>
                                            </form>
                                        </details>
                                    )}
                                </div>
                            )}
                        </article>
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
                </div>
            )}
        </section>
    )
}
