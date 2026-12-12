import type {
    DashboardAuditEntry,
    DashboardAuditFeature,
    DashboardAuditSource,
    DashboardPrivateData,
    DashboardTimelineEntry,
    DashboardTimelineStream,
    DashboardTimelineUnmaskedCase,
} from "@neonflux/backend/dashboard-contracts"
import type { ConvexReactClient } from "convex/react"
import { Fragment, useEffect, useRef, useState } from "react"
import { FieldChanges } from "./change-table"
import { dashboardApi } from "./dashboard-api"
import type { NavigationGroup } from "./dashboard-location"
import type { SectionProps } from "./dashboard-sections"
import { useLiveQuery } from "./live-query"
import type { MentionNames } from "./mentions"
import { useAnimatedMount, useSlidingThumb } from "./neonflux-art"
import { requestError } from "./request-error"
import { SectionSkeleton } from "./section-skeleton"
import { localTime } from "./time"

/** Features the log can be filtered by, named as the dashboard names their sections */
export const auditFeatures: Record<DashboardAuditFeature, string> = {
    prefix: "Prefix",
    replies: "Reply style",
    nickname: "Bot nickname",
    presets: "Setup presets",
    structure: "Server structure",
    sidebar: "Dashboard link",
    responses: "Custom commands and autoresponders",
    commandrules: "Command rules",
    moderation: "Moderation and safety",
    antinuke: "Anti-nuke",
    lockdown: "Server-wide lockdown",
    alerts: "Security alerts",
    jail: "Jail",
    "private-data": "Private cases",
    rights: "Bot-only staff rights",
    cleanup: "Message cleanup",
    logs: "Channel logs",
    roles: "Reaction roles, autorole and verification",
    rolepicker: "Role picker",
    temproles: "Temporary roles",
    onboarding: "Newcomer checklist",
    memberlist: "Member list order",
    publishing: "Drafts and templates",
    schedules: "Schedules",
    sticky: "Sticky messages",
    greetings: "Greetings",
    youtube: "YouTube alerts",
    twitch: "Twitch alerts",
    feeds: "Social feeds and free games",
    leveling: "Leveling",
    profile: "Profiles",
    milestones: "Milestones",
    boards: "Boards",
    showcase: "Showcases",
    events: "Events",
    giveaways: "Giveaways",
    lfg: "Looking for group",
    voice: "Temporary voice",
    tickets: "Tickets",
    helpdesk: "Help desk",
    suggestions: "Suggestions",
    reminders: "Personal reminders",
    counters: "Counter channels",
    analytics: "Analytics",
    "member-data": "Member data",
    export: "Server export",
    mcp: "MCP access",
}
const auditFeatureGroupOf: Record<DashboardAuditFeature, NavigationGroup> = {
    prefix: "Basics",
    replies: "Basics",
    nickname: "Basics",
    presets: "Basics",
    structure: "Basics",
    sidebar: "Basics",
    responses: "Basics",
    commandrules: "Basics",
    moderation: "Moderation",
    antinuke: "Moderation",
    lockdown: "Moderation",
    alerts: "Moderation",
    jail: "Moderation",
    "private-data": "Moderation",
    rights: "Moderation",
    cleanup: "Moderation",
    logs: "Moderation",
    roles: "Roles",
    rolepicker: "Roles",
    temproles: "Roles",
    onboarding: "Roles",
    memberlist: "Roles",
    publishing: "Messaging",
    schedules: "Messaging",
    sticky: "Messaging",
    greetings: "Messaging",
    youtube: "Messaging",
    twitch: "Messaging",
    feeds: "Messaging",
    leveling: "Community",
    profile: "Community",
    milestones: "Community",
    boards: "Community",
    showcase: "Community",
    events: "Community",
    giveaways: "Community",
    lfg: "Community",
    voice: "Community",
    tickets: "Community",
    helpdesk: "Community",
    suggestions: "Community",
    reminders: "Community",
    counters: "Community",
    analytics: "Insights",
    "member-data": "Insights",
    export: "Insights",
    mcp: "Insights",
}
const auditFeatureGroupOrder: readonly NavigationGroup[] = [
    "Basics",
    "Moderation",
    "Roles",
    "Messaging",
    "Community",
    "Insights",
]
const auditFeatureGroups: ReadonlyArray<
    readonly [NavigationGroup, ReadonlyArray<readonly [DashboardAuditFeature, string]>]
> = auditFeatureGroupOrder.map((group) => [
    group,
    (Object.entries(auditFeatures) as Array<[DashboardAuditFeature, string]>).filter(
        ([id]) => auditFeatureGroupOf[id] === group,
    ),
])
const auditSourceLabels: Record<DashboardAuditSource, string> = {
    dashboard: "Dashboard",
    chat: "Chat",
    mcp: "MCP",
    preset: "Preset",
    backup: "Backup",
    system: "System",
}
const streamOptions: ReadonlyArray<{ id: DashboardTimelineStream; label: string }> = [
    { id: "all", label: "All" },
    { id: "config", label: "Bot Config" },
    { id: "moderation", label: "Moderation" },
    { id: "governance", label: "Governance" },
]
const kinds: Record<Exclude<DashboardAuditEntry["kind"], "setting">, string> = {
    "member-data-deleted": "Member deleted their own data",
    "private-data-viewed": "Private data viewed",
    "server-exported": "Server exported",
}

/** One entry's before and after values, read when its Details open */
function EntryDetail({
    client,
    sessionToken,
    serverId,
    entryId,
    names,
}: {
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    entryId: string
    names?: MentionNames | undefined
}) {
    const { data, error } = useLiveQuery(client, dashboardApi.auditEntry, { sessionToken, serverId, entryId })
    if (error)
        return (
            <p className="notice error" role="alert">
                The details are unavailable. Refresh your sign-in or check your server permission
            </p>
        )
    if (data === undefined) return <SectionSkeleton inline variant="compact" label="Loading the details…" />
    if (data === null) return <p className="muted">This entry has no stored details</p>
    return (
        <>
            {data.changes.length > 0 && <FieldChanges fields={data.changes} names={names} />}
            {data.more > 0 && (
                <p className="muted">
                    {data.more === 1 ? "1 more change was" : `${data.more.toLocaleString("en-US")} more changes were`}{" "}
                    too large to store
                </p>
            )}
        </>
    )
}

function AuditDetailRow({
    open: isOpen,
    client,
    sessionToken,
    serverId,
    entryId,
    names,
}: {
    open: boolean
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    entryId: string
    names?: MentionNames | undefined
}) {
    const presence = useAnimatedMount(isOpen, 240)
    if (!presence.mounted) return null
    return (
        <tr
            className="audit-detail"
            data-state={presence.state}
            aria-hidden={presence.isClosing || undefined}
            inert={presence.isClosing ? true : undefined}
        >
            <td colSpan={6}>
                <div
                    className="audit-detail-collapse"
                    data-state={presence.state}
                    onTransitionEnd={presence.onTransitionEnd}
                >
                    <div className="audit-detail-inner">
                        <EntryDetail
                            client={client}
                            sessionToken={sessionToken}
                            serverId={serverId}
                            entryId={entryId}
                            names={names}
                        />
                    </div>
                </div>
            </td>
        </tr>
    )
}

function CaseDetailDrawer({
    data,
    loading,
    error,
    caseNo,
    onClose,
}: {
    data: Extract<DashboardPrivateData, { type: "case" }> | null
    loading: boolean
    error: string
    caseNo: number
    onClose: () => void
}) {
    return (
        <section className="panel" aria-label={`Case ${caseNo} details`}>
            <div className="panel-heading">
                <h3>Case #{caseNo}</h3>
                <button type="button" className="secondary" onClick={onClose}>
                    Close
                </button>
            </div>
            {error && (
                <p className="notice error" role="alert">
                    {error}
                </p>
            )}
            {loading && <SectionSkeleton inline variant="compact" label="Loading case details…" />}
            {data && (
                <>
                    <p>
                        <strong>Action:</strong> {data.case.action}
                        {data.case.voided ? " (voided)" : ""} · <strong>Outcome:</strong> {data.case.outcome} ·{" "}
                        <strong>Origin:</strong> {data.case.origin}
                    </p>
                    <p>
                        <strong>Member:</strong> {data.case.targetId ?? "None"} · <strong>Moderator:</strong>{" "}
                        {data.case.actorId ?? "Automatic"} · <strong>When:</strong> {localTime(data.case.createdAt)}
                    </p>
                    <p>
                        <strong>Reason:</strong>{" "}
                        {data.case.erased ? <em>Erased by the server owner</em> : data.case.reason || "No reason given"}
                    </p>
                    {data.corrections.length > 0 && (
                        <>
                            <h4>Corrections ({data.corrections.length})</h4>
                            <ul className="request-list">
                                {data.corrections.map((item, idx) => (
                                    <li key={`${item.createdAt}-${idx}`}>
                                        {localTime(item.createdAt)} · {item.actorId}:{" "}
                                        {item.type === "void" ? `Voided (${item.reason})` : item.reason}
                                    </li>
                                ))}
                            </ul>
                        </>
                    )}
                    {data.appeals.length > 0 && (
                        <>
                            <h4>Appeals ({data.appeals.length})</h4>
                            <ul className="request-list">
                                {data.appeals.map((appeal) => (
                                    <li key={appeal.appealNo}>
                                        Appeal #{appeal.appealNo} ({appeal.status}) ·{" "}
                                        {appeal.erased ? "Erased by the server owner" : appeal.text}
                                    </li>
                                ))}
                            </ul>
                        </>
                    )}
                </>
            )}
        </section>
    )
}

function entryMatchesSearch(
    entry: DashboardTimelineEntry,
    query: string,
    unmasked?: DashboardTimelineUnmaskedCase,
): boolean {
    if (entry.kind === "moderation-case") {
        return [
            `case #${entry.caseNo}`,
            entry.action,
            entry.origin,
            entry.outcome,
            entry.actorId ?? "automatic",
            entry.summary,
            unmasked?.targetId ?? "",
            unmasked?.reason ?? "",
            unmasked?.ruleName ?? "",
        ]
            .join(" ")
            .toLowerCase()
            .includes(query)
    }
    return [
        entry.actorName ?? "",
        entry.actorId,
        entry.source,
        auditFeatures[entry.feature],
        entry.setting,
        entry.summary,
    ]
        .join(" ")
        .toLowerCase()
        .includes(query)
}

// Search only the masked timeline, one bounded group of older pages per explicit request.
// An active page remains live. Skipped pages never subscribe or request private details.
function OlderMatch({
    client,
    sessionToken,
    serverId,
    stream,
    source,
    feature,
    query,
    before,
    next,
    visit,
}: Pick<SectionProps, "client" | "sessionToken" | "serverId"> & {
    stream: DashboardTimelineStream
    source: DashboardAuditSource | ""
    feature: string
    query: string
    before: number
    next: string
    visit: (pages: string[]) => void
}) {
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState("")
    const [exhausted, setExhausted] = useState(false)
    const scanned = useRef<string[]>([])
    const live = useRef(true)
    useEffect(() => {
        live.current = true
        return () => {
            live.current = false
        }
    }, [])
    const find = async () => {
        if (busy || exhausted) return
        setBusy(true)
        setMessage("")
        let cursor = scanned.current.at(-1) ?? next
        const stack = scanned.current.slice(0, -1)
        try {
            for (let i = 0; i < 5; i++) {
                const result = await client.query(dashboardApi.auditTimeline, {
                    sessionToken,
                    serverId,
                    stream,
                    ...(source ? { source } : {}),
                    ...(feature ? { feature } : {}),
                    cursor,
                })
                if (!live.current) return
                stack.push(cursor)
                if (result.entries.some((entry) => entry.createdAt < before && entryMatchesSearch(entry, query))) {
                    visit(stack)
                    return
                }
                if (!result.nextCursor) {
                    setExhausted(true)
                    setMessage("No more matches in public fields")
                    return
                }
                cursor = result.nextCursor
            }
            scanned.current = [...stack, cursor]
            setMessage("No match in these five pages. Continue to search the next five")
        } catch (err) {
            if (live.current) setMessage(requestError(err, "Could not search older entries. Try again"))
        } finally {
            if (live.current) setBusy(false)
        }
    }
    return (
        <div className="actions">
            <button type="button" className="secondary" disabled={busy || exhausted} onClick={() => void find()}>
                {busy ? "Searching…" : scanned.current.length ? "Continue search" : "Find older match"}
            </button>
            <span className="field-help" role="status">
                {message || "Checks up to five older pages at a time with private details hidden"}
            </span>
        </div>
    )
}

/** Unified role-masked dashboard timeline merging configuration audit entries, governance events and masked moderation cases */
export function AuditLogSection({ client, sessionToken, serverId, catalog }: SectionProps) {
    const [stream, setStream] = useState<DashboardTimelineStream>("all"),
        [source, setSource] = useState<DashboardAuditSource | "">(""),
        [feature, setFeature] = useState(""),
        [through, setThrough] = useState(""),
        [queryInput, setQueryInput] = useState(""),
        [debouncedQuery, setDebouncedQuery] = useState(""),
        [cursors, setCursors] = useState<string[]>([]),
        [dir, setDir] = useState<"newer" | "older" | "filter">("filter"),
        [open, setOpen] = useState<ReadonlySet<string>>(new Set())
    const streamBarRef = useRef<HTMLDivElement>(null)
    useSlidingThumb(streamBarRef, stream)

    const [unmaskRequested, setUnmaskRequested] = useState(false),
        [unmaskState, setUnmaskState] = useState<"idle" | "checking" | "unmasked" | "refused" | "failed">("idle"),
        [unmaskError, setUnmaskError] = useState(""),
        [unmaskedCases, setUnmaskedCases] = useState<Record<string, DashboardTimelineUnmaskedCase>>({})

    const [drawerCaseNo, setDrawerCaseNo] = useState<number | null>(null),
        [drawerLoading, setDrawerLoading] = useState(false),
        [drawerError, setDrawerError] = useState(""),
        [drawerData, setDrawerData] = useState<Extract<DashboardPrivateData, { type: "case" }> | null>(null)
    const mountedRef = useRef(true)
    const drawerSeqRef = useRef(0)
    const drawerInFlightCaseRef = useRef<number | null>(null)
    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
            drawerSeqRef.current++
            drawerInFlightCaseRef.current = null
        }
    }, [])
    const drawerPresence = useAnimatedMount(drawerCaseNo !== null, 220)
    const lastCaseNoRef = useRef<number | null>(null)
    const lastDrawerRef = useRef<{
        data: Extract<DashboardPrivateData, { type: "case" }> | null
        loading: boolean
        error: string
    }>({ data: null, loading: false, error: "" })
    const prevServerIdRef = useRef(serverId)
    const serverChanged = prevServerIdRef.current !== serverId
    if (serverChanged) {
        lastCaseNoRef.current = null
        lastDrawerRef.current = { data: null, loading: false, error: "" }
    } else if (drawerCaseNo !== null) {
        lastCaseNoRef.current = drawerCaseNo
        lastDrawerRef.current = { data: drawerData, loading: drawerLoading, error: drawerError }
    } else if (!drawerPresence.mounted) {
        lastCaseNoRef.current = null
        lastDrawerRef.current = { data: null, loading: false, error: "" }
    }

    useEffect(() => {
        const timer = setTimeout(() => setDebouncedQuery(queryInput.trim()), 200)
        return () => clearTimeout(timer)
    }, [queryInput])

    const cursor = cursors.at(-1) ?? null
    const requestKey = `${stream}:${source}:${feature}:${cursor ?? "top"}`
    const { data, error, current } = useLiveQuery(client, dashboardApi.auditTimeline, {
        sessionToken,
        serverId,
        stream,
        ...(source ? { source } : {}),
        ...(feature ? { feature } : {}),
        cursor,
    })
    const [renderedKey, setRenderedKey] = useState(requestKey)
    if (current && renderedKey !== requestKey) setRenderedKey(requestKey)
    const [showLoadingDim, setShowLoadingDim] = useState(false)
    useEffect(() => {
        if (current || !data) {
            setShowLoadingDim(false)
            return
        }
        const timer = window.setTimeout(() => setShowLoadingDim(true), 150)
        return () => window.clearTimeout(timer)
    }, [current, Boolean(data), requestKey])
    const access = useLiveQuery(client, dashboardApi.privateAccess, { sessionToken, serverId })
    const check = access.data?.check
    const checkAnswerKey =
        check && check.state !== "queued" ? `${check.state}:${check.checkedAt ?? check.requestedAt}` : "none"

    const visibleCaseNos = data
        ? data.entries
              .filter((entry): entry is Extract<DashboardTimelineEntry, { kind: "moderation-case" }> => {
                  return entry.kind === "moderation-case"
              })
              .map((entry) => entry.caseNo)
        : []
    const visibleCaseKey = visibleCaseNos.join(",")

    const closeDrawerNow = () => {
        drawerSeqRef.current++
        drawerInFlightCaseRef.current = null
        lastCaseNoRef.current = null
        lastDrawerRef.current = { data: null, loading: false, error: "" }
        drawerPresence.closeNow()
        setDrawerCaseNo(null)
        setDrawerLoading(false)
        setDrawerData(null)
        setDrawerError("")
    }

    const clearUnmasked = () => {
        setUnmaskRequested(false)
        setUnmaskState("idle")
        setUnmaskError("")
        setUnmaskedCases({})
        closeDrawerNow()
    }

    // Clear unmasked details if the active server changes
    useEffect(() => {
        prevServerIdRef.current = serverId
        clearUnmasked()
    }, [serverId])

    const prevCheckState = useRef(check?.state)
    const hasPrivateDetails = Object.keys(unmaskedCases).length > 0 || drawerCaseNo !== null || drawerPresence.mounted

    // Re-mask immediately if live access check is refused/failed, stops being passed, or expires
    useEffect(() => {
        const previousState = prevCheckState.current
        prevCheckState.current = check?.state
        if (!unmaskRequested && unmaskState !== "unmasked" && !hasPrivateDetails) return
        if (
            (check?.state === "refused" || check?.state === "failed") &&
            (hasPrivateDetails || previousState !== check.state)
        ) {
            clearUnmasked()
            setUnmaskState(check.state)
            return
        }
        if (unmaskState === "unmasked" && (!check || check.state !== "passed")) {
            clearUnmasked()
            return
        }
        if (check?.state === "passed" && check.validUntil !== undefined) {
            const remaining = check.validUntil - Date.now()
            if (remaining <= 0) {
                clearUnmasked()
                return
            }
            const timer = setTimeout(() => clearUnmasked(), remaining)
            return () => clearTimeout(timer)
        }
    }, [unmaskRequested, unmaskState, hasPrivateDetails, check?.state, check?.validUntil])

    // Run live bot-verified timeline-unmask mutation when requested or when the access check finishes passing
    useEffect(() => {
        if (!unmaskRequested || !visibleCaseNos.length) return
        if (visibleCaseNos.every((caseNo) => Object.hasOwn(unmaskedCases, String(caseNo)))) {
            if (check?.state === "passed") {
                if (unmaskState !== "unmasked") setUnmaskState("unmasked")
                return
            }
            if (check?.state === "queued") return
        }
        if (check?.state === "queued" && unmaskState === "checking") return
        let active = true
        setUnmaskError("")
        setUnmaskState("checking")
        client
            .mutation(dashboardApi.privateView, {
                sessionToken,
                serverId,
                view: { type: "timeline-unmask", caseNos: visibleCaseNos },
            })
            .then(
                (result) => {
                    if (!active) return
                    if (result.status === "checking") {
                        setUnmaskState("checking")
                    } else if (result.status === "refused") {
                        setUnmaskedCases({})
                        closeDrawerNow()
                        setUnmaskState("refused")
                        setUnmaskRequested(false)
                    } else if (result.status === "failed") {
                        setUnmaskedCases({})
                        closeDrawerNow()
                        setUnmaskState("failed")
                        setUnmaskRequested(false)
                    } else if (result.status === "ok" && result.data.type === "timeline-unmask") {
                        const { cases } = result.data
                        setUnmaskedCases((prev) => ({ ...prev, ...cases }))
                        setUnmaskState("unmasked")
                    }
                },
                (cause) => {
                    if (!active) return
                    clearUnmasked()
                    setUnmaskError(
                        requestError(cause, "Private cases could not be unmasked. Check your connection and try again"),
                    )
                },
            )
        return () => {
            active = false
        }
    }, [client, sessionToken, serverId, unmaskRequested, visibleCaseKey, checkAnswerKey])

    const openCaseDrawer = (caseNo: number) => {
        if (drawerInFlightCaseRef.current === caseNo) return
        const seq = ++drawerSeqRef.current
        drawerInFlightCaseRef.current = caseNo
        setDrawerCaseNo(caseNo)
        setDrawerData(null)
        setDrawerError("")
        setDrawerLoading(true)
        client
            .mutation(dashboardApi.privateView, {
                sessionToken,
                serverId,
                view: { type: "case", caseNo },
            })
            .then(
                (result) => {
                    if (!mountedRef.current || seq !== drawerSeqRef.current) return
                    drawerInFlightCaseRef.current = null
                    setDrawerLoading(false)
                    if (result.status === "ok" && result.data.type === "case") {
                        setDrawerData(result.data)
                    } else if (result.status === "refused") {
                        clearUnmasked()
                        setUnmaskState("refused")
                    } else {
                        setDrawerError("Verify access again to open case details")
                    }
                },
                (cause) => {
                    if (!mountedRef.current || seq !== drawerSeqRef.current) return
                    drawerInFlightCaseRef.current = null
                    setDrawerLoading(false)
                    setDrawerError(requestError(cause, "Case details could not be loaded"))
                },
            )
    }

    const next = current ? data?.nextCursor : null
    const normalizedDebouncedQuery = debouncedQuery.toLowerCase()
    const before = through ? new Date(through + "T23:59:59.999").getTime() + 1 : Infinity
    const visibleEntries = data
        ? normalizedDebouncedQuery || through
            ? data.entries.filter(
                  (entry) =>
                      entry.createdAt < before &&
                      entryMatchesSearch(
                          entry,
                          normalizedDebouncedQuery,
                          entry.kind === "moderation-case" ? unmaskedCases[String(entry.caseNo)] : undefined,
                      ),
              )
            : data.entries
        : []

    const hasCases = visibleCaseNos.length > 0
    const isUnmasked =
        Object.keys(unmaskedCases).length > 0 &&
        (unmaskState === "unmasked" || (unmaskState === "checking" && unmaskRequested))
    const initialChecking = unmaskState === "checking" && !isUnmasked

    return (
        <section className="panel" aria-labelledby="audit-title">
            <h2 id="audit-title">Audit log</h2>
            <p className="muted">
                History of setting changes and moderation cases (kept 180 days). Private details stay hidden until
                verified
            </p>
            <div className="audit-controls">
                <div ref={streamBarRef} className="segmented-bar" role="group" aria-label="Audit stream">
                    {streamOptions.map((option) => (
                        <button
                            key={option.id}
                            type="button"
                            className={stream === option.id ? "seg-btn is-active" : "seg-btn"}
                            aria-pressed={stream === option.id}
                            onClick={() => {
                                setDir("filter")
                                setStream(option.id)
                                setCursors([])
                            }}
                        >
                            {option.label}
                        </button>
                    ))}
                </div>
                <label className="inline-field">
                    Filter page
                    <input
                        type="search"
                        value={queryInput}
                        placeholder="Actor, action or change…"
                        onChange={(event) => setQueryInput(event.target.value)}
                    />
                </label>
                <label className="inline-field">
                    Through date
                    <input type="date" value={through} onChange={(event) => setThrough(event.target.value)} />
                </label>
                <label className="inline-field">
                    Source
                    <select
                        value={source}
                        onChange={(event) => {
                            setDir("filter")
                            setSource(event.target.value as DashboardAuditSource | "")
                            setCursors([])
                        }}
                    >
                        <option value="">All sources</option>
                        {Object.entries(auditSourceLabels).map(([id, label]) => (
                            <option key={id} value={id}>
                                {label}
                            </option>
                        ))}
                    </select>
                </label>
                <label className="inline-field">
                    Feature
                    <select
                        value={feature}
                        onChange={(event) => {
                            setDir("filter")
                            setFeature(event.target.value)
                            setCursors([])
                        }}
                    >
                        <option value="">All features</option>
                        {auditFeatureGroups.map(([group, entries]) => (
                            <optgroup key={group} label={group}>
                                {entries.map(([id, name]) => (
                                    <option key={id} value={id}>
                                        {name}
                                    </option>
                                ))}
                            </optgroup>
                        ))}
                    </select>
                </label>
                {(hasCases || isUnmasked) && (
                    <button
                        type="button"
                        className="secondary"
                        disabled={initialChecking}
                        onClick={() => {
                            if (isUnmasked || unmaskRequested) clearUnmasked()
                            else {
                                setUnmaskState("checking")
                                setUnmaskRequested(true)
                            }
                        }}
                    >
                        {isUnmasked ? "Hide private cases" : initialChecking ? "Checking…" : "Show private cases"}
                    </button>
                )}
            </div>
            {next && !error && (normalizedDebouncedQuery || through) && queryInput.trim() === debouncedQuery && (
                <OlderMatch
                    key={JSON.stringify([sessionToken, serverId, requestKey, next, normalizedDebouncedQuery, through])}
                    client={client}
                    serverId={serverId}
                    sessionToken={sessionToken}
                    stream={stream}
                    source={source}
                    feature={feature}
                    query={normalizedDebouncedQuery}
                    before={before}
                    next={next}
                    visit={(pages) => {
                        clearUnmasked()
                        setDir("older")
                        setCursors((prev) => [...prev, ...pages])
                    }}
                />
            )}
            {unmaskState === "checking" && <p role="status">Checking your access with NeonFlux…</p>}
            {isUnmasked && (
                <p className="muted" role="status">
                    Private cases shown for this session
                </p>
            )}
            {unmaskState === "refused" && (
                <p className="notice error" role="alert">
                    Only the server owner or members with the private data role can view private cases
                </p>
            )}
            {unmaskState === "failed" && (
                <p className="notice error" role="alert">
                    NeonFlux could not verify your private data access right now. Try again shortly
                </p>
            )}
            {unmaskError && (
                <p className="notice error" role="alert">
                    {unmaskError}
                </p>
            )}
            {error && (
                <p className="notice error" role="alert">
                    The audit log is unavailable. Refresh your sign-in or check your server permission
                </p>
            )}
            {!data ? (
                !error && <SectionSkeleton inline variant="table" label="Loading the audit log…" />
            ) : !data.entries.length ? (
                <p className="muted">{cursor ? "No older entries" : "No entries yet"}</p>
            ) : !visibleEntries.length ? (
                <p className="muted">No entries on this page match the current filters</p>
            ) : (
                <table className="audit-table">
                    <thead>
                        <tr>
                            <th>When</th>
                            <th>Who</th>
                            <th>From</th>
                            <th>Feature</th>
                            <th>Action</th>
                            <th>Change</th>
                        </tr>
                    </thead>
                    <tbody
                        key={renderedKey}
                        className="audit-tbody"
                        data-dir={dir}
                        data-loading={showLoadingDim ? "true" : undefined}
                    >
                        {visibleEntries.map((entry) => {
                            if (entry.kind === "moderation-case") {
                                const unmasked = unmaskedCases[String(entry.caseNo)]
                                return (
                                    <tr key={entry.id}>
                                        <td data-label="When">{localTime(entry.createdAt)}</td>
                                        <td data-label="Who">{entry.actorId ?? "Automatic"}</td>
                                        <td data-label="From">{entry.origin === "manual" ? "Chat" : "System"}</td>
                                        <td data-label="Feature">Moderation and safety</td>
                                        <td data-label="Action">
                                            <strong>
                                                Case #{entry.caseNo} ({entry.action}
                                                {entry.voided ? ", voided" : ""})
                                            </strong>
                                        </td>
                                        <td data-label="Change">
                                            {unmasked ? (
                                                <div className="audit-change-cell">
                                                    <span>
                                                        {unmasked.targetId ? `Member ${unmasked.targetId}: ` : ""}
                                                        {unmasked.erased ? (
                                                            <em>Erased by the server owner</em>
                                                        ) : (
                                                            unmasked.reason || "No reason given"
                                                        )}
                                                        {unmasked.ruleName ? ` (${unmasked.ruleName})` : ""}
                                                    </span>
                                                    <button
                                                        type="button"
                                                        className="secondary audit-detail-btn"
                                                        disabled={drawerLoading && drawerCaseNo === entry.caseNo}
                                                        onClick={() => openCaseDrawer(entry.caseNo)}
                                                    >
                                                        Case details
                                                    </button>
                                                </div>
                                            ) : (
                                                entry.summary
                                            )}
                                        </td>
                                    </tr>
                                )
                            }
                            return (
                                <Fragment key={entry.id}>
                                    <tr>
                                        <td data-label="When">{localTime(entry.createdAt)}</td>
                                        <td data-label="Who">
                                            {entry.actorName ? `${entry.actorName} (${entry.actorId})` : entry.actorId}
                                        </td>
                                        <td data-label="From">{auditSourceLabels[entry.source] ?? entry.source}</td>
                                        <td data-label="Feature">{auditFeatures[entry.feature]}</td>
                                        <td data-label="Action">
                                            {entry.kind === "setting" ? (
                                                entry.setting
                                            ) : (
                                                <strong>{kinds[entry.kind]}</strong>
                                            )}
                                        </td>
                                        <td data-label="Change">
                                            <div className="audit-change-cell">
                                                <span>
                                                    {entry.kind === "private-data-viewed"
                                                        ? `${entry.setting}. ${entry.summary}`
                                                        : entry.summary}
                                                </span>
                                                {entry.detail && (
                                                    <button
                                                        type="button"
                                                        className="secondary audit-detail-btn"
                                                        aria-expanded={open.has(entry.id)}
                                                        onClick={() => {
                                                            const nextOpen = new Set(open)
                                                            if (!nextOpen.delete(entry.id)) nextOpen.add(entry.id)
                                                            setOpen(nextOpen)
                                                        }}
                                                    >
                                                        Details
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                    {entry.detail && (
                                        <AuditDetailRow
                                            open={open.has(entry.id)}
                                            client={client}
                                            sessionToken={sessionToken}
                                            serverId={serverId}
                                            entryId={entry.id}
                                            names={catalog}
                                        />
                                    )}
                                </Fragment>
                            )
                        })}
                    </tbody>
                </table>
            )}
            {!serverChanged && drawerPresence.mounted && lastCaseNoRef.current !== null && (
                <div
                    className="disclosure-collapse"
                    data-state={drawerPresence.state}
                    aria-hidden={drawerPresence.isClosing || undefined}
                    inert={drawerPresence.isClosing ? true : undefined}
                    onTransitionEnd={drawerPresence.onTransitionEnd}
                >
                    <div className="disclosure-collapse-inner">
                        <CaseDetailDrawer
                            caseNo={drawerCaseNo ?? lastCaseNoRef.current}
                            data={drawerCaseNo !== null ? drawerData : lastDrawerRef.current.data}
                            loading={drawerCaseNo !== null ? drawerLoading : lastDrawerRef.current.loading}
                            error={drawerCaseNo !== null ? drawerError : lastDrawerRef.current.error}
                            onClose={() => {
                                drawerSeqRef.current++
                                drawerInFlightCaseRef.current = null
                                setDrawerCaseNo(null)
                                setDrawerLoading(false)
                                setDrawerData(null)
                                setDrawerError("")
                            }}
                        />
                    </div>
                </div>
            )}
            <div className="actions">
                <button
                    type="button"
                    className="secondary"
                    disabled={!cursors.length || (!current && !error)}
                    onClick={() => {
                        setDir("newer")
                        setCursors((prev) => prev.slice(0, -1))
                    }}
                >
                    Newer
                </button>
                <button
                    type="button"
                    className="secondary"
                    disabled={!next}
                    onClick={() => {
                        if (next) {
                            setDir("older")
                            setCursors((prev) => [...prev, next])
                        }
                    }}
                >
                    Older
                </button>
            </div>
        </section>
    )
}
