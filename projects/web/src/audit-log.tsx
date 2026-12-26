import type {
    DashboardAuditFeature,
    DashboardAuditSource,
    DashboardPrivateData,
    DashboardTimelineEntry,
    DashboardTimelineStream,
    DashboardTimelineUnmaskedCase,
} from "@neonflux/backend/dashboard-contracts"
import type { ConvexReactClient } from "convex/react"
import { useEffect, useRef, useState } from "react"
import type { ReactNode } from "react"
import { capital, FieldChanges, settingWords } from "./change-table"
import { dashboardApi } from "./dashboard-api"
import { areas, type AreaId } from "./dashboard-location"
import type { SectionProps } from "./dashboard-sections"
import { useLiveQuery } from "./live-query"
import { LoadProblem } from "./load-problem"
import { mentionText, type MentionNames } from "./mentions"
import { useAnimatedMount } from "./neonflux-art"
import { Empty } from "./page-parts"
import { requestError } from "./request-error"
import { SectionSkeleton } from "./section-skeleton"
import { useSignInCover } from "./sign-in-cover"
import { localTime } from "./time"

/** Features the log can be filtered by, named as the navigation names them */
export const auditFeatures: Record<DashboardAuditFeature, string> = {
    moderation: "Moderation",
    "private-data": "Cases",
    rights: "Staff rights",
    antinuke: "Anti-nuke",
    lockdown: "Lockdown",
    alerts: "Alerts",
    jail: "Jail",
    links: "Link previews",
    logs: "Logs",
    cleanup: "Cleanup",
    greetings: "Greetings",
    roles: "Roles and verification",
    rolepicker: "Role picker",
    temproles: "Temporary roles",
    memberlist: "Member list order",
    onboarding: "Newcomer checklist",
    publishing: "Messages",
    schedules: "Scheduled messages",
    sticky: "Sticky messages",
    responses: "Custom commands and automatic replies",
    commandrules: "Command permissions",
    youtube: "YouTube",
    twitch: "Twitch",
    feeds: "Social feeds and free games",
    tickets: "Tickets",
    helpdesk: "Help desk",
    suggestions: "Suggestions",
    leveling: "Levels",
    events: "Events",
    giveaways: "Giveaways",
    lfg: "Looking for group",
    profile: "Profiles",
    milestones: "Birthdays and anniversaries",
    boards: "Boards",
    showcase: "Showcases",
    voice: "Voice rooms",
    counters: "Counters",
    reminders: "Reminders",
    prefix: "Prefix",
    replies: "Reply style",
    nickname: "Bot nickname",
    sidebar: "Dashboard link",
    presets: "Presets",
    structure: "Channels",
    analytics: "Statistics",
    "member-data": "Member data",
    export: "Download",
    mcp: "AI access",
}
/** The first feature of each area above. An area holds every feature up to the next one, so a new feature lands in one by its place */
const areaStarts: Partial<Record<DashboardAuditFeature, AreaId>> = {
    moderation: "protect",
    greetings: "welcome",
    publishing: "talk",
    leveling: "play",
    prefix: "run",
}
const areaOf = {} as Record<DashboardAuditFeature, AreaId>
for (const id of Object.keys(auditFeatures) as DashboardAuditFeature[])
    areaOf[id] = areaStarts[id] ?? Object.values(areaOf).at(-1)!
const featuresByArea = areas.map(
    (area) =>
        [area, (Object.keys(auditFeatures) as DashboardAuditFeature[]).filter((id) => areaOf[id] === area.id)] as const,
)
const sources: Record<DashboardAuditSource, { filter: string; made: string }> = {
    dashboard: { filter: "Dashboard", made: "on the dashboard" },
    chat: { filter: "Chat", made: "in chat" },
    mcp: { filter: "AI access", made: "through AI access" },
    preset: { filter: "Presets", made: "with a preset" },
    backup: { filter: "Backups", made: "from a backup" },
    system: { filter: "NeonFlux itself", made: "automatically" },
}
const streams: Record<DashboardTimelineStream, string> = {
    all: "Everything",
    config: "Settings",
    moderation: "Moderation cases",
    governance: "Private data",
}
type AuditRow = Extract<DashboardTimelineEntry, { feature: DashboardAuditFeature }>
type CaseRow = Extract<DashboardTimelineEntry, { kind: "moderation-case" }>
const caseDeeds: Record<CaseRow["action"], string> = {
    log: "wrote a note about a member",
    warn: "warned a member",
    kick: "kicked a member",
    ban: "banned a member",
    unban: "lifted a ban",
    timeout: "timed a member out",
    untimeout: "ended a timeout",
    delete: "deleted a message",
    purge: "cleared messages",
    slowmode: "changed slow mode",
    lock: "locked a channel",
    unlock: "unlocked a channel",
    quarantine: "quarantined a member",
    release: "let a member out of quarantine",
    jail: "jailed a member",
    unjail: "let a member out of jail",
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
/** IDs the server's lists know, as names */
const named = (text: string, names?: MentionNames) =>
    mentionText(text, names).replace(/(?<![\w#@])\d{2,20}(?!\w)/g, (id) => {
        const channel = names?.channels?.find((item) => item.id === id),
            role = names?.roles?.find((item) => item.id === id)
        return channel ? `#${channel.name}` : role ? `@${role.name.replace(/^@/, "")}` : id
    })
/** What an entry says, as the rest of a sentence that starts with who did it, and the values that changed. An operation such as
 *  "rule-update spam" names what it did first and then the item */
export function auditSentence(entry: Pick<AuditRow, "kind" | "feature" | "setting" | "summary">, names?: MentionNames) {
    const feature = auditFeatures[entry.feature],
        summary = named(entry.summary, names)
    if (entry.kind === "server-exported")
        return { deed: "downloaded the server's data", feature: "", values: [summary] }
    if (entry.kind === "member-data-deleted") return { deed: "deleted their own data", feature: "", values: [summary] }
    if (entry.kind === "private-data-viewed")
        return { deed: "looked at private cases", feature: "", values: [`${named(entry.setting, names)}: ${summary}`] }
    const parts = entry.summary === "Saved" ? [] : entry.summary.split("; "),
        turned = parts.find((part) => /^enabled: (?:on → off|off → on)$/.test(part))
    const [type = "", ...rest] = entry.setting.split(" "),
        words = type.split("-"),
        item = rest.length ? ` ${named(rest.join(" "), names)}` : ""
    const values = parts
        .filter((part) => part !== turned)
        .map((part) => named(part, names).replace(/^[a-z][\w.[\]-]*(?=: | changed$)/, settingWords))
        // What the sentence itself says already, such as rules: changed spam
        .filter((value) => !item || !new RegExp(`: (?:added|changed|removed)${escaped(item)}$`).test(value))
        .map(capital)
    if (turned) return { deed: turned.endsWith("on") ? "turned on" : "turned off", feature, values }
    if (type === "preset") return { deed: `used the${item} preset for`, feature, values }
    if (type === "restore") return { deed: "restored", feature, values: values.length ? values : [item.trim()] }
    if (type === "dashboard-message") return { deed: "sent a message", feature: "", values }
    const doing = ["add", "create", "remove", "delete", "rename", "move"].find((verb) => words.includes(verb)),
        thing = words.filter((word) => word !== doing && !["update", "set", "settings", "change"].includes(word))
    const deed = {
        add: "added",
        create: "added",
        remove: "removed",
        delete: "removed",
        rename: "renamed",
        move: "moved",
    }[doing ?? ""]
    // Only a kebab-case operation with an item names one. Other settings, such as the prefix, are the feature themselves
    if (!item || (!deed && words.length < 2))
        return { deed: deed && !item ? `${deed} a part of` : "changed", feature, values }
    return {
        deed: `${deed ?? "changed"}${thing.length ? ` the ${thing.join(" ")}` : ""}${item} in`,
        feature,
        values,
    }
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
    if (error) return <LoadProblem>The details could not be loaded</LoadProblem>
    if (data === undefined) return <SectionSkeleton inline label="Loading the details…" />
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

/** Opens in place under its row and stays mounted until it has closed */
function Fold({ open, children }: { open: boolean; children: () => ReactNode }) {
    const presence = useAnimatedMount(open, 240)
    if (!presence.mounted) return null
    return (
        <div
            className="disclosure-collapse"
            data-state={presence.state}
            aria-hidden={presence.isClosing || undefined}
            inert={presence.isClosing ? true : undefined}
            onTransitionEnd={presence.onTransitionEnd}
        >
            <div className="disclosure-collapse-inner">{children()}</div>
        </div>
    )
}

/** One event: When, who did what from where, the values that changed, and what opens under it */
function Event({
    area,
    at,
    who,
    deed,
    made,
    values,
    open,
    toggle,
    children,
}: {
    area: AreaId
    at: number
    who: string
    deed: ReactNode
    made: string
    values: ReactNode
    open?: boolean | undefined
    toggle?: (() => void) | undefined
    children?: ReactNode
}) {
    const text = (
        <>
            <time dateTime={new Date(at).toISOString()} title={localTime(at)}>
                {new Date(at).toLocaleTimeString(undefined, { timeStyle: "short" })}
            </time>
            <span className="event-text">
                <span>
                    <strong>{who}</strong> {deed} <span className="muted">{made}</span>
                </span>
                {values}
            </span>
        </>
    )
    return (
        <li className="event" data-group={area}>
            {toggle ? (
                <button type="button" className="event-row" aria-expanded={open} onClick={toggle}>
                    {text}
                </button>
            ) : (
                <div className="event-row">{text}</div>
            )}
            {children}
        </li>
    )
}

/** Today, Yesterday or the date */
function dayName(at: number) {
    const day = new Date(at).toDateString()
    if (day === new Date().toDateString()) return "Today"
    if (day === new Date(Date.now() - 86_400_000).toDateString()) return "Yesterday"
    return new Date(at).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })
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
        <section className="case-details" aria-label={`Case ${caseNo} details`}>
            {error && (
                <p className="notice error" role="alert">
                    {error}
                </p>
            )}
            {loading && <SectionSkeleton inline label="Loading case details…" />}
            {data && (
                <>
                    <dl className="facts">
                        <div>
                            <dt>Member</dt>
                            <dd>{data.case.targetId ?? "None"}</dd>
                        </div>
                        <div>
                            <dt>By</dt>
                            <dd>{data.case.actorId ?? "NeonFlux"}</dd>
                        </div>
                        <div>
                            <dt>Reason</dt>
                            <dd>
                                {data.case.erased ? (
                                    <em>Erased by the server owner</em>
                                ) : (
                                    data.case.reason || "No reason given"
                                )}
                            </dd>
                        </div>
                        <div>
                            <dt>Result</dt>
                            <dd>
                                {capital(data.case.outcome)}
                                {data.case.voided ? ", withdrawn later" : ""}
                            </dd>
                        </div>
                    </dl>
                    {data.corrections.length > 0 && (
                        <>
                            <h3>Corrections</h3>
                            <ul className="request-list">
                                {data.corrections.map((item, idx) => (
                                    <li key={`${item.createdAt}-${idx}`}>
                                        {localTime(item.createdAt)}, {item.actorId}:{" "}
                                        {item.type === "void" ? `Withdrawn (${item.reason})` : item.reason}
                                    </li>
                                ))}
                            </ul>
                        </>
                    )}
                    {data.appeals.length > 0 && (
                        <>
                            <h3>Appeals</h3>
                            <ul className="request-list">
                                {data.appeals.map((appeal) => (
                                    <li key={appeal.appealNo}>
                                        Appeal {appeal.appealNo} ({appeal.status}):{" "}
                                        {appeal.erased ? "Erased by the server owner" : appeal.text}
                                    </li>
                                ))}
                            </ul>
                        </>
                    )}
                </>
            )}
            <button type="button" className="secondary" onClick={onClose}>
                Close
            </button>
        </section>
    )
}

function entryMatchesSearch(
    entry: DashboardTimelineEntry,
    query: string,
    unmasked?: DashboardTimelineUnmaskedCase,
    names?: MentionNames,
): boolean {
    if (entry.kind === "moderation-case") {
        return [
            `case #${entry.caseNo}`,
            `case ${entry.caseNo}`,
            entry.action,
            caseDeeds[entry.action],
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
    const said = auditSentence(entry, names)
    return [
        entry.actorName ?? "",
        entry.actorId,
        entry.source,
        sources[entry.source]?.made ?? "",
        auditFeatures[entry.feature],
        entry.setting,
        entry.summary,
        said.deed,
        ...said.values,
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
    next,
    visit,
}: Pick<SectionProps, "client" | "sessionToken" | "serverId"> & {
    stream: DashboardTimelineStream
    source: DashboardAuditSource | ""
    feature: string
    query: string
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
                if (result.entries.some((entry) => entryMatchesSearch(entry, query))) {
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
                {message}
            </span>
        </div>
    )
}

/** Unified role-masked dashboard timeline merging configuration audit entries, governance events and masked moderation cases */
export function AuditLogSection({ client, sessionToken, serverId, userId, catalog }: SectionProps) {
    const [stream, setStream] = useState<DashboardTimelineStream>("all"),
        [source, setSource] = useState<DashboardAuditSource | "">(""),
        [feature, setFeature] = useState(""),
        [through, setThrough] = useState(""),
        [queryInput, setQueryInput] = useState(""),
        [debouncedQuery, setDebouncedQuery] = useState(""),
        [cursors, setCursors] = useState<string[]>([]),
        [dir, setDir] = useState<"newer" | "older" | "filter">("filter"),
        [open, setOpen] = useState<ReadonlySet<string>>(new Set())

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
    // The last moment of the chosen day, in this computer's time
    const until = through ? Math.max(1, new Date(through + "T23:59:59.999").getTime() + 1) : undefined
    const requestKey = `${stream}:${source}:${feature}:${until ?? ""}:${cursor ?? "top"}`
    const { data, error, current } = useLiveQuery(client, dashboardApi.auditTimeline, {
        sessionToken,
        serverId,
        stream,
        ...(source ? { source } : {}),
        ...(feature ? { feature } : {}),
        ...(until ? { until } : {}),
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

    useSignInCover(clearUnmasked)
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
            const { validUntil } = check
            if (Date.now() >= validUntil) {
                clearUnmasked()
                return
            }
            // One timer for the whole time would run late on a computer that slept
            const timer = setInterval(() => {
                if (Date.now() >= validUntil) clearUnmasked()
            }, 1000)
            return () => clearInterval(timer)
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
    const visibleEntries = data
        ? normalizedDebouncedQuery
            ? data.entries.filter((entry) =>
                  entryMatchesSearch(
                      entry,
                      normalizedDebouncedQuery,
                      entry.kind === "moderation-case" ? unmaskedCases[String(entry.caseNo)] : undefined,
                      catalog,
                  ),
              )
            : data.entries
        : []

    const hasCases = visibleCaseNos.length > 0
    const isUnmasked =
        Object.keys(unmaskedCases).length > 0 &&
        (unmaskState === "unmasked" || (unmaskState === "checking" && unmaskRequested))
    const initialChecking = unmaskState === "checking" && !isUnmasked

    // Chat and moderation entries carry only an ID. A name another entry on the page gives for it is the same person
    const knownNames = new Map(
        data?.entries.flatMap((entry) =>
            entry.kind !== "moderation-case" && entry.actorName ? [[entry.actorId, entry.actorName] as const] : [],
        ),
    )
    const person = (id: string | undefined, name?: string) =>
        name ?? (id === undefined ? "NeonFlux" : (knownNames.get(id) ?? (id === userId ? "You" : `Member ${id}`)))
    const days: Array<{ name: string; entries: DashboardTimelineEntry[] }> = []
    for (const entry of visibleEntries) {
        const name = dayName(entry.createdAt)
        if (days.at(-1)?.name === name) days.at(-1)!.entries.push(entry)
        else days.push({ name, entries: [entry] })
    }
    const filter = (change: () => void) => {
        setDir("filter")
        change()
        setCursors([])
    }
    const closeDrawer = () => {
        drawerSeqRef.current++
        drawerInFlightCaseRef.current = null
        setDrawerCaseNo(null)
        setDrawerLoading(false)
        setDrawerData(null)
        setDrawerError("")
    }
    const caseEvent = (entry: CaseRow) => {
        const unmasked = unmaskedCases[String(entry.caseNo)],
            shownHere = !serverChanged && (drawerCaseNo ?? lastCaseNoRef.current) === entry.caseNo
        return (
            <Event
                key={entry.id}
                area="protect"
                at={entry.createdAt}
                who={person(entry.actorId)}
                deed={caseDeeds[entry.action]}
                made={entry.origin === "manual" ? "in chat" : "automatically"}
                values={
                    <span className="event-value">
                        Case {entry.caseNo}
                        {entry.voided ? ", withdrawn later" : ""}
                        {entry.outcome !== "succeeded" ? `, ${entry.outcome}` : ""}
                        {entry.erased && !unmasked ? ", erased by the server owner" : ""}
                        {unmasked && (
                            <>
                                {": "}
                                <span>
                                    {unmasked.targetId ? `Member ${unmasked.targetId}: ` : ""}
                                    {unmasked.erased ? (
                                        <em>Erased by the server owner</em>
                                    ) : (
                                        unmasked.reason || "No reason given"
                                    )}
                                    {unmasked.ruleName ? ` (${unmasked.ruleName})` : ""}
                                </span>
                            </>
                        )}
                    </span>
                }
                {...(unmasked
                    ? {
                          open: drawerCaseNo === entry.caseNo,
                          toggle: () => (drawerCaseNo === entry.caseNo ? closeDrawer() : openCaseDrawer(entry.caseNo)),
                      }
                    : {})}
            >
                {shownHere && drawerPresence.mounted && (
                    <div
                        className="disclosure-collapse"
                        data-state={drawerPresence.state}
                        aria-hidden={drawerPresence.isClosing || undefined}
                        inert={drawerPresence.isClosing ? true : undefined}
                        onTransitionEnd={drawerPresence.onTransitionEnd}
                    >
                        <div className="disclosure-collapse-inner">
                            <CaseDetailDrawer
                                caseNo={entry.caseNo}
                                data={drawerCaseNo !== null ? drawerData : lastDrawerRef.current.data}
                                loading={drawerCaseNo !== null ? drawerLoading : lastDrawerRef.current.loading}
                                error={drawerCaseNo !== null ? drawerError : lastDrawerRef.current.error}
                                onClose={closeDrawer}
                            />
                        </div>
                    </div>
                )}
            </Event>
        )
    }
    const changeEvent = (entry: AuditRow) => {
        const said = auditSentence(entry, catalog),
            isOpen = open.has(entry.id)
        return (
            <Event
                key={entry.id}
                area={areaOf[entry.feature] ?? "run"}
                at={entry.createdAt}
                who={person(entry.actorId, entry.actorName)}
                deed={
                    <>
                        {said.deed} {said.feature && <strong>{said.feature}</strong>}
                    </>
                }
                made={sources[entry.source]?.made ?? entry.source}
                values={said.values.map((value, index) => (
                    <span key={index} className="event-value">
                        {value}
                    </span>
                ))}
                {...(entry.detail
                    ? {
                          open: isOpen,
                          toggle: () => {
                              const nextOpen = new Set(open)
                              if (!nextOpen.delete(entry.id)) nextOpen.add(entry.id)
                              setOpen(nextOpen)
                          },
                      }
                    : {})}
            >
                {entry.detail && (
                    <Fold open={isOpen}>
                        {() => (
                            <EntryDetail
                                client={client}
                                sessionToken={sessionToken}
                                serverId={serverId}
                                entryId={entry.id}
                                names={catalog}
                            />
                        )}
                    </Fold>
                )}
            </Event>
        )
    }
    const filtered = Boolean(stream !== "all" || source || feature || normalizedDebouncedQuery || through)

    return (
        <section className="history" aria-label="Changes">
            <div className="history-filters" role="group" aria-label="Filters">
                <input
                    type="search"
                    aria-label="Search these entries"
                    value={queryInput}
                    placeholder="Search a name or change"
                    onChange={(event) => setQueryInput(event.target.value)}
                />
                <select
                    aria-label="Kind"
                    value={stream}
                    onChange={(event) => filter(() => setStream(event.target.value as DashboardTimelineStream))}
                >
                    {Object.entries(streams).map(([id, name]) => (
                        <option key={id} value={id}>
                            {name}
                        </option>
                    ))}
                </select>
                <select
                    aria-label="Feature"
                    value={feature}
                    onChange={(event) => filter(() => setFeature(event.target.value))}
                >
                    <option value="">Every feature</option>
                    {featuresByArea.map(([area, features]) => (
                        <optgroup key={area.id} label={area.name}>
                            {features.map((id) => (
                                <option key={id} value={id}>
                                    {auditFeatures[id]}
                                </option>
                            ))}
                        </optgroup>
                    ))}
                </select>
                <select
                    aria-label="Made from"
                    value={source}
                    onChange={(event) => filter(() => setSource(event.target.value as DashboardAuditSource | ""))}
                >
                    <option value="">From anywhere</option>
                    {Object.entries(sources).map(([id, { filter: name }]) => (
                        <option key={id} value={id}>
                            {name}
                        </option>
                    ))}
                </select>
                <label className="history-until">
                    <span>Until</span>
                    <input
                        type="date"
                        value={through}
                        onChange={(event) => filter(() => setThrough(event.target.value))}
                    />
                </label>
            </div>
            {next && !error && normalizedDebouncedQuery && queryInput.trim() === debouncedQuery && (
                <OlderMatch
                    key={JSON.stringify([sessionToken, serverId, requestKey, next, normalizedDebouncedQuery])}
                    client={client}
                    serverId={serverId}
                    sessionToken={sessionToken}
                    stream={stream}
                    source={source}
                    feature={feature}
                    query={normalizedDebouncedQuery}
                    next={next}
                    visit={(pages) => {
                        clearUnmasked()
                        setDir("older")
                        setCursors((prev) => [...prev, ...pages])
                    }}
                />
            )}
            {unmaskState === "checking" && <p role="status">Checking your access with NeonFlux…</p>}
            {unmaskState === "refused" && (
                <p className="notice error" role="alert">
                    Only the server owner and members with the private data role can see private cases
                </p>
            )}
            {unmaskState === "failed" && (
                <p className="notice error" role="alert">
                    NeonFlux could not check your access right now. Try again shortly
                </p>
            )}
            {unmaskError && (
                <p className="notice error" role="alert">
                    {unmaskError}
                </p>
            )}
            {error && <LoadProblem>The history could not be loaded</LoadProblem>}
            {!data ? (
                !error && <SectionSkeleton inline label="Loading the history…" />
            ) : !visibleEntries.length ? (
                <Empty
                    title={
                        cursor && !filtered
                            ? "Nothing older"
                            : filtered
                              ? "Nothing here matches"
                              : "Nothing changed yet"
                    }
                ></Empty>
            ) : (
                <div
                    key={renderedKey}
                    className="panel history-days"
                    data-dir={dir}
                    data-loading={showLoadingDim ? "true" : undefined}
                >
                    {(hasCases || isUnmasked) && (
                        <button
                            type="button"
                            className="secondary history-private"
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
                    {days.map((day) => (
                        <section key={day.name} aria-label={day.name}>
                            <h2>{day.name}</h2>
                            <ol className="events">
                                {day.entries.map((entry) =>
                                    entry.kind === "moderation-case" ? caseEvent(entry) : changeEvent(entry),
                                )}
                            </ol>
                        </section>
                    ))}
                </div>
            )}
            {(cursors.length > 0 || Boolean(next)) && (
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
            )}
        </section>
    )
}
