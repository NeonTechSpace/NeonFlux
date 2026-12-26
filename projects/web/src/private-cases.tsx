import { plainName } from "./form-parts"
import type { Appeal } from "@neonflux/contracts/appeal"
import { metadataMessageLink } from "@neonflux/contracts/metadata-logs"
import type { ModerationCase } from "@neonflux/contracts/moderation"
import type { PrivateDataActionOperation } from "@neonflux/contracts/private-data"
import type {
    DashboardCatalog,
    DashboardPrivateData,
    DashboardPrivateResult,
    DashboardPrivateView,
} from "@neonflux/backend/dashboard-contracts"
import { useEffect, useRef, useState } from "react"
import type { ReactNode } from "react"
import { AntiNukeIncidents } from "./antinuke-incidents"
import { CopyInstruction } from "./copy-instruction"
import { useStoredDraft } from "./drafts"
import { dashboardApi, sessionIdentity } from "./dashboard-api"
import type { SectionProps } from "./dashboard-sections"
import { useLiveQuery } from "./live-query"
import { LoadProblem } from "./load-problem"
import { MemberRequests, Refused, useRequests, waits } from "./member-requests"
import { useAnimatedMount } from "./neonflux-art"
import { Empty } from "./page-parts"
import { requestError } from "./request-error"
import { SectionSkeleton } from "./section-skeleton"
import { useSignInCover } from "./sign-in-cover"
import { localTime } from "./time"
import { MemberPicker, useMemberSearch } from "./member-search"

const COOLDOWN_NOTICE_MS = 3_500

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

function actionSummary(op: PrivateDataActionOperation) {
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
/** What an action is about, so only that waits for it */
const kind = (op: PrivateDataActionOperation) => ("appealNo" in op ? `appeal ${op.appealNo}` : `case ${op.caseNo}`)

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
const noActions: [] = []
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

type Props = Pick<SectionProps, "client" | "sessionToken" | "serverId"> &
    Partial<Pick<SectionProps, "connected" | "userId" | "catalog">>
/** Private cases, appeals and member history. Every view asks the backend, which needs a live access check the bot answered,
 *  and records the view in the audit log. A passed check serves views for two minutes */
export function PrivateCasesSection(props: Props) {
    // Nothing of one sign-in or server is left for the next
    return <PrivateCases key={`${sessionIdentity(props.sessionToken)}:${props.serverId}`} {...props} />
}
function PrivateCases({ client, sessionToken, serverId, userId, connected = true, catalog }: Props) {
    const access = useLiveQuery(client, dashboardApi.privateAccess, { sessionToken, serverId })
    const [view, setView] = useState<DashboardPrivateView>({ type: "cases" }),
        [trail, setTrail] = useState<DashboardPrivateView[]>([]),
        [dir, setDir] = useState<"tab" | "forward" | "back">("tab")
    const viewKey = JSON.stringify(view)
    // The last page that was shown. It stays while a new check of the viewer's access runs, and goes when that did not pass
    const [page, setPage] = useState<{ viewKey: string; data: DashboardPrivateData }>(),
        [status, setStatus] = useState<DashboardPrivateResult["status"]>(),
        [loadingView, setLoadingView] = useState(false),
        [dimView, setDimView] = useState(false),
        [failure, setFailure] = useState(""),
        [attempt, setAttempt] = useState(0),
        [rechecking, setRechecking] = useState(false),
        [recheckNotice, setRecheckNotice] = useState(0)
    // What was written and which page is open stay, so a passed check brings both back
    const covered = useSignInCover(() => {
        setPage(undefined)
        setStatus(undefined)
    })
    const recheckPendingRef = useRef(false)
    const recheckNoticePresence = useAnimatedMount(recheckNotice > 0, 220)
    useEffect(() => {
        if (recheckNotice === 0) return
        const timer = setTimeout(() => setRecheckNotice(0), COOLDOWN_NOTICE_MS)
        return () => clearTimeout(timer)
    }, [recheckNotice])
    const memberSearch = useMemberSearch()
    const [member, setMember] = useState("")
    const [eraseConfirm, setEraseConfirm] = useState(""),
        [worked, setWorked] = useState(""),
        // Decided on this visit, which the page shows before it is loaded again
        [decided, setDecided] = useState<Record<number, Appeal["status"]>>({})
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
    const {
        open: requests,
        send,
        close,
    } = useRequests<PrivateDataActionOperation>({
        rows: access.data && (access.data.actions ?? noActions),
        kind,
        ask: async (operation, requestId) => {
            setWorked("")
            const queued = await client.mutation(dashboardApi.privateQueueAction, {
                sessionToken,
                serverId,
                requestId,
                operation,
            })
            if (queued.status !== "queued") throw new Error("The action was not queued")
            return queued
        },
        applied: (operation) => {
            setWorked(`${actionSummary(operation)}: Applied`)
            // A text that was changed since then is about something else
            if ("reason" in operation) {
                const [texts, no] =
                    "appealNo" in operation
                        ? (["answers", operation.appealNo] as const)
                        : (["reasons", operation.caseNo] as const)
                if (latestTexts.current[texts][no]?.trim() === operation.reason) write(texts, no, "")
            }
            if ("appealNo" in operation)
                setDecided((current) => ({
                    ...current,
                    [operation.appealNo]: operation.type === "appeal-approve" ? "accepted" : "rejected",
                }))
            setEraseConfirm("")
            setAttempt((n) => n + 1)
        },
    })
    const act = (operation: PrivateDataActionOperation) => {
        if (connected && !waits(requests.get(kind(operation)))) void send(operation)
    }
    const check = access.data?.check,
        passed = check?.state === "passed" ? (check.checkedAt ?? check.requestedAt) : undefined,
        stopped = check?.state === "refused" || check?.state === "failed" ? check.state : undefined
    // Kept during render, so the first render with a passed check already asks with its key, and asks once
    const [passKey, setPassKey] = useState<number>()
    if (passed !== undefined && passed !== passKey) setPassKey(passed)
    // A check that did not pass is the answer itself. Asking for the view again would only start the next check
    useEffect(() => {
        if (!stopped) return
        setPage(undefined)
        setStatus((current) => current && stopped)
    }, [stopped, check?.requestedAt])
    useEffect(() => {
        setEraseConfirm("")
        setWorked("")
    }, [viewKey])
    // A view is asked for when it opens and again when the access check passed, so that shows the view at once.
    // The check row is deleted a few minutes later, which must not ask again and record a view nobody made
    useEffect(() => {
        if (!access.data || covered) {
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
                setStatus(value.status)
                if (value.status === "ok") setPage({ viewKey, data: value.data })
                else if (value.status !== "checking") setPage(undefined)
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
    }, [Boolean(access.data), covered, viewKey, passKey, attempt])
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
    const memberValid = /^[1-9]\d{0,18}$/.test(member)
    // Without access to the check there is none to the page either
    const data = access.error ? undefined : page?.data
    const updatingView =
        Boolean(data) && !failure && (loadingView || status === "checking" || page?.viewKey !== viewKey)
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
    const waiting = (action: Parameters<typeof waits>[0]) =>
        waits(action) && (
            <span className="muted" role="status">
                Waiting for the bot
            </span>
        )
    const decision = (row: Appeal) => {
        const text = texts.value.answers[row.appealNo] ?? "",
            ready = text.trim().length > 0 && text.trim().length <= 500,
            action = requests.get(`appeal ${row.appealNo}`)
        const decide = (type: "appeal-approve" | "appeal-reject", label: string, className: string) => (
            <button
                type="button"
                className={className}
                aria-label={`${label} appeal ${row.appealNo}`}
                disabled={!connected || waits(action) || !ready}
                onClick={() => act({ type, appealNo: row.appealNo, reason: text.trim() })}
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
                        onChange={(event) => write("answers", row.appealNo, event.target.value)}
                    />
                </label>
                <div className="actions">
                    {decide("appeal-approve", "Accept", "button")}
                    {decide("appeal-reject", "Reject", "secondary")}
                    {waiting(action)}
                </div>
                <Refused request={action} close={close} />
            </div>
        )
    }
    const asDecided = (row: Appeal): Appeal => ({ ...row, status: decided[row.appealNo] ?? row.status })
    const appealRows = (appeals: Appeal[], empty: string, inCase = false) =>
        appeals.length ? (
            <ul className="case-appeals" aria-label="Appeals">
                {appeals.map(asDecided).map((row) => (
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
    const caseAction = file && requests.get(`case ${file.caseNo}`),
        caseWaits = !connected || waits(caseAction)
    // Each action stands beside what it is about. The others are listed above the page
    const here = new Set([
        ...(file && !file.erased ? [`case ${file.caseNo}`] : []),
        ...(data && "appeals" in data
            ? data.appeals.map(asDecided).flatMap((row) => (row.status === "open" ? [`appeal ${row.appealNo}`] : []))
            : []),
    ])
    const elsewhere = [...requests].flatMap(([about, row]) => (here.has(about) ? [] : [row]))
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
                        {status === "checking" ? "Checking your access with NeonFlux…" : "Updating…"}
                    </span>
                )}
            </div>
            {access.error && <LoadProblem>Private cases are not available to you in this server</LoadProblem>}
            {failure && (
                <p className="notice error" role="alert">
                    {failure}
                </p>
            )}
            <MemberRequests className="request-list" requests={elsewhere} label={actionSummary} close={close} />
            {worked && (
                <p className="notice" role="status">
                    <span>{worked}</span>
                    <button type="button" className="quiet" onClick={() => setWorked("")}>
                        Close
                    </button>
                </p>
            )}
            {!access.error &&
                !failure &&
                !data &&
                (!status ? (
                    <SectionSkeleton inline label="Loading…" />
                ) : status === "checking" ? (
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
            {status === "refused" && (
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
            {status === "failed" && (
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
            {data && page && (
                <div
                    className="private-view-stage"
                    key={page.viewKey}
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
                                                    act({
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
                                                    onChange={(event) =>
                                                        write("reasons", file.caseNo, event.target.value)
                                                    }
                                                />
                                            </label>
                                            <button
                                                type="submit"
                                                disabled={
                                                    caseWaits || !editReason.trim() || editReason.trim().length > 500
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
                                            disabled={caseWaits}
                                            onClick={() => act({ type: "case-void", caseNo: file.caseNo })}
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
                                                        act({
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
                                                    disabled={caseWaits || eraseConfirm.trim() !== "ERASE"}
                                                >
                                                    Erase case
                                                </button>
                                            </form>
                                        </details>
                                    )}
                                    {waiting(caseAction)}
                                    <Refused request={caseAction} close={close} />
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
