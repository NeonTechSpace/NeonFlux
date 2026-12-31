import type { ConvexReactClient } from "convex/react"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { permissionKeyTitles } from "@neonflux/contracts/permission-names"
import type { StaffClass } from "@neonflux/contracts/moderation"
import type { DashboardOverviewState, SetupProblem } from "@neonflux/backend/dashboard-contracts"
import { featureState, openingPart, type SectionStates, stateNames } from "./area-page"
import { dashboardApi, sessionIdentity } from "./dashboard-api"
import { areas, navigation, readRecentTasks, type SectionId } from "./dashboard-location"
import type { SectionProps } from "./dashboard-sections"
import { sectionLink, sectionNames } from "./dashboard-sections"
import { useDraftForms, useDraftScope } from "./drafts"
import type { ConnectionStatus } from "./live-client"
import { useLiveQuery } from "./live-query"
import { LoadProblem } from "./load-problem"
import { ArtEmblem, lightFollows, NeonFluxMascot, type EmblemMotion } from "./neonflux-art"
import { ProblemReport, type ProblemReportInput } from "./problem-report"
import { areaArt } from "./shell"

const list = (items: string[]) =>
    items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`
const staffCommands: Record<StaffClass, string> = {
    moderation: "!mod",
    security: "!security",
    cases: "!mod",
    automod: "!automod",
    appeals: "!appeal",
}
/** One problem from the bot as a sentence that names its fix, worded like the bot's !health reply */
export function problemText(problem: SetupProblem) {
    if (problem.kind === "gateway")
        return `Connection: ${problem.state}. NeonFlux reconnects automatically. If this lasts, check the bot's network and logs`
    const permissions =
        "permissions" in problem ? list(problem.permissions.map((name) => permissionKeyTitles[name] ?? name)) : ""
    const them = "permissions" in problem && problem.permissions.length > 1 ? "them" : "it"
    if (problem.kind === "dangerous-role")
        return problem.members === undefined
            ? `Safety: The everyone role gives ${permissions} to every member. Remove ${them} from the everyone role`
            : `Safety: @${problem.role.name} gives ${permissions} to ${problem.members} members. Remove ${them} from the role, or keep ${them} on a role only trusted staff hold`
    if (problem.kind === "staff-permissions")
        return `Safety: The ${problem.staffClass} staff role @${problem.role.name} lacks ${permissions}, so its members cannot run the ${staffCommands[problem.staffClass]} commands that need ${them}. Grant ${them} to the role, or choose other ${problem.staffClass} staff roles in ${sectionNames.moderation}`
    if (problem.kind === "antinuke-rank")
        return `Safety: Anti-nuke cannot stop members holding ${list(problem.roles.map((role) => `@${role.name}`))}, which rank at or above the NeonFlux role. Move the NeonFlux role above them`
    if (problem.kind === "rights-limits")
        return `Safety: Bot-only staff rights are on with limits above the default for ${list(problem.rights)}. A hacked staff account can do that much through NeonFlux before it is stopped. Lower them in ${sectionNames.rights}`
    if (problem.kind === "verification-bypass")
        return (
            `Safety: Fluxer skips its verification level for members who have any role, so ${list(problem.features.map((id) => sectionNames[id]))} let${problem.features.length > 1 ? "" : "s"} members past it. ` +
            "If you rely on the verification level, turn these off, or turn on rules verification, so members pass a web check before NeonFlux gives them any role"
        )
    if (problem.kind === "security-log-public")
        return problem.feature === "reports"
            ? `${sectionNames.reports}: Everyone can read #${problem.channel.name}, so NeonFlux holds the reports back. Restrict the channel to staff, or choose another`
            : `Safety: #${problem.channel.name} receives security or invite logs and is readable by the everyone role. Restrict it to staff or route those logs to a private channel in ${sectionNames.logs}`
    const feature = problem.feature === "general" ? "Replies" : sectionNames[problem.feature]
    if (problem.kind === "deleted-roles")
        return `${feature}: ${problem.roles.length > 1 ? `${problem.roles.length} deleted roles are` : "A deleted role is"} still in the settings. Take ${problem.roles.length > 1 ? "them" : "it"} out`
    return problem.kind === "permissions"
        ? `${feature}: Grant ${permissions} to the NeonFlux role`
        : `${feature}: Move the NeonFlux role above ${list(problem.roles.map((role) => `@${role.name}`))}`
}

const AUTO_CHECK_COOLDOWN_MS = 60 * 1000
const REQUEST_SAFETY_TIMEOUT_MS = 10 * 1000
const OVERVIEW_MODE_PREFIX = "neonflux.overview.mode:"
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect

type SetupCheckRequestResult =
    | { status: "queued" }
    | { status: "already_queued" }
    | { status: "cooldown"; retryAfterMs: number }
    | null
    | undefined

function readOverviewModeHint(serverId: string): "fresh" | null {
    try {
        const value =
            typeof window !== "undefined" ? window.sessionStorage.getItem(`${OVERVIEW_MODE_PREFIX}${serverId}`) : null
        return value === "fresh" ? "fresh" : null
    } catch {
        return null
    }
}

/** The bot's own permission check state and request lifecycle, lifted into OverviewSection so loading -> loaded transitions never re-subscribe or lose optimistic state */
function usePermissionCheck({
    client,
    sessionToken,
    serverId,
    connected,
    connectionStatus,
}: {
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    connected: boolean
    connectionStatus?: ConnectionStatus | undefined
}) {
    const {
        data: check,
        error: checkError,
        fresh: checkFresh,
    } = useLiveQuery(client, dashboardApi.setupCheck, {
        sessionToken,
        serverId,
    })
    const [requestError, setRequestError] = useState<string | null>(null)
    const [requesting, setRequesting] = useState(false)
    const [cooldownNote, setCooldownNote] = useState<string | null>(null)
    const [coolingDown, setCoolingDown] = useState(false)
    const requestedForServerRef = useRef<string | undefined>(undefined)
    const requestSeqRef = useRef(0)
    const requestInFlightRef = useRef(false)
    const cooldownUntilRef = useRef(0)
    const requestBaseRef = useRef<{
        state: string | undefined
        checkedAt: number | undefined
        requestedAt: number | undefined
    }>({ state: undefined, checkedAt: undefined, requestedAt: undefined })
    const cooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const safetyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

    const clearSafetyTimer = useCallback(() => {
        if (safetyTimerRef.current !== null) {
            clearTimeout(safetyTimerRef.current)
            safetyTimerRef.current = null
        }
    }, [])

    const clearTimers = useCallback(() => {
        if (cooldownTimerRef.current !== null) {
            clearTimeout(cooldownTimerRef.current)
            cooldownTimerRef.current = null
        }
        clearSafetyTimer()
    }, [clearSafetyTimer])

    const sessionKey = sessionIdentity(sessionToken)

    useEffect(() => {
        requestSeqRef.current += 1
        requestInFlightRef.current = false
        cooldownUntilRef.current = 0
        requestBaseRef.current = { state: undefined, checkedAt: undefined, requestedAt: undefined }
        clearTimers()
        setRequesting(false)
        setCoolingDown(false)
        setCooldownNote(null)
        setRequestError(null)
        return () => {
            requestSeqRef.current += 1
            requestInFlightRef.current = false
            cooldownUntilRef.current = 0
            clearTimers()
        }
    }, [sessionKey, serverId, clearTimers])

    const status: ConnectionStatus = connectionStatus ?? (connected ? "live" : "offline")
    const isConnecting = status === "connecting" || status === "reconnecting"
    const unavailable = Boolean(checkError && check === undefined)
    const loadingRecord = check === undefined && !checkError
    const botChecking = check?.state === "queued"
    const isChecking = botChecking || requesting
    const isBusy = loadingRecord || unavailable || isChecking

    useEffect(() => {
        if (!connected || !checkFresh) return
        const serverKey = `${sessionKey}:${serverId}`
        if (requestedForServerRef.current === serverKey) return
        requestedForServerRef.current = serverKey
        if (requestInFlightRef.current || check?.state === "queued") return
        if (check?.checkedAt !== undefined && Date.now() - check.checkedAt < AUTO_CHECK_COOLDOWN_MS) return
        if (
            check?.state === "failed" &&
            check.requestedAt !== undefined &&
            Date.now() - check.requestedAt < AUTO_CHECK_COOLDOWN_MS
        )
            return
        requestInFlightRef.current = true
        const seq = requestSeqRef.current
        setRequestError(null)
        client
            .mutation(dashboardApi.requestSetupCheck, { sessionToken, serverId })
            .catch(() => {
                if (requestSeqRef.current === seq) {
                    setRequestError("Could not request a permission check right now. Try again")
                }
            })
            .finally(() => {
                if (requestSeqRef.current === seq) {
                    requestInFlightRef.current = false
                }
            })
    }, [
        client,
        connected,
        checkFresh,
        check?.state,
        check?.checkedAt,
        check?.requestedAt,
        sessionKey,
        sessionToken,
        serverId,
    ])

    useEffect(() => {
        if (!requesting) return
        const base = requestBaseRef.current
        const queuedArrived = check?.state === "queued"
        const checkedAdvanced = check?.checkedAt !== undefined && check.checkedAt !== base.checkedAt
        const failedAnew =
            check?.state === "failed" && (base.state !== "failed" || check.requestedAt !== base.requestedAt)
        if (queuedArrived || checkedAdvanced || failedAnew) {
            clearSafetyTimer()
            requestInFlightRef.current = false
            setRequesting(false)
        }
    }, [requesting, check?.state, check?.checkedAt, check?.requestedAt, clearSafetyTimer])

    const requestCheck = useCallback(() => {
        if (!connected || isBusy || coolingDown || requestInFlightRef.current || Date.now() < cooldownUntilRef.current)
            return
        requestInFlightRef.current = true
        const seq = ++requestSeqRef.current
        clearTimers()
        requestBaseRef.current = {
            state: check?.state,
            checkedAt: check?.checkedAt,
            requestedAt: check?.requestedAt,
        }
        setRequesting(true)
        setRequestError(null)
        setCooldownNote(null)
        setCoolingDown(false)
        cooldownUntilRef.current = 0
        safetyTimerRef.current = setTimeout(() => {
            safetyTimerRef.current = null
            if (requestSeqRef.current === seq) {
                requestInFlightRef.current = false
                setRequesting(false)
            }
        }, REQUEST_SAFETY_TIMEOUT_MS)

        void client
            .mutation(dashboardApi.requestSetupCheck, { sessionToken, serverId })
            .then((raw) => {
                if (requestSeqRef.current !== seq) return
                const result = raw as SetupCheckRequestResult
                if (!result) {
                    clearSafetyTimer()
                    requestInFlightRef.current = false
                    setRequesting(false)
                    return
                }
                if (result.status === "cooldown") {
                    clearSafetyTimer()
                    requestInFlightRef.current = false
                    setRequesting(false)
                    const retryAfterMs =
                        typeof result.retryAfterMs === "number" && Number.isFinite(result.retryAfterMs)
                            ? Math.max(0, result.retryAfterMs)
                            : 0
                    const secs = retryAfterMs > 0 ? Math.max(1, Math.ceil(retryAfterMs / 1000)) : 0
                    setCooldownNote(secs > 1 ? `Checked just now · available in ${secs}s` : "Checked just now")
                    const cooldownMs = retryAfterMs > 0 ? retryAfterMs : 3500
                    cooldownUntilRef.current = Date.now() + cooldownMs
                    setCoolingDown(true)
                    cooldownTimerRef.current = setTimeout(() => {
                        cooldownTimerRef.current = null
                        if (requestSeqRef.current === seq) {
                            cooldownUntilRef.current = 0
                            setCoolingDown(false)
                            setCooldownNote(null)
                        }
                    }, cooldownMs)
                }
            })
            .catch(() => {
                if (requestSeqRef.current !== seq) return
                clearSafetyTimer()
                requestInFlightRef.current = false
                setRequesting(false)
                setRequestError("Could not request a permission check right now. Try again")
            })
    }, [
        client,
        sessionToken,
        serverId,
        connected,
        isBusy,
        coolingDown,
        check?.state,
        check?.checkedAt,
        check?.requestedAt,
        clearTimers,
        clearSafetyTimer,
    ])

    const hasPriorResult = Boolean(check && check.checkedAt !== undefined && check.state !== "failed")
    const initialBotCheck = isChecking && !hasPriorResult
    const refreshingPrior = isChecking && hasPriorResult
    const isFailed = check?.state === "failed"
    const showFailed = isFailed && !isChecking
    const hasProblems = Boolean(check && !isFailed && !initialBotCheck && check.problems.length > 0)
    const isOk = Boolean(
        !loadingRecord && !unavailable && !initialBotCheck && check !== null && !isFailed && !hasProblems,
    )
    return {
        check,
        connected,
        status,
        isConnecting,
        unavailable,
        loadingRecord,
        isChecking,
        isBusy,
        initialBotCheck,
        refreshingPrior,
        showFailed,
        hasProblems,
        isOk,
        coolingDown,
        cooldownNote,
        requestError,
        requestCheck,
    }
}

type PermissionCheckModel = ReturnType<typeof usePermissionCheck>

type Step = Exclude<SectionId, "overview">
/** What a feature that is on still waits for, and the form that settles it */
export const setupSteps: Partial<Record<Step, [string, Step?, string?]>> = {
    custom: ["Make a custom command or turn one on", "custom", "form-create-custom-command"],
    auto: ["Make an automatic reply or turn one on", "auto", "form-create-autoresponder"],
    cleanup: ["Start cleaning a channel", "cleanup", "form-clean-up-a-channel"],
    logs: ["Choose a log channel", "logs", "form-log-channels"],
    reports: ["Choose a channel that only staff can read"],
    links: ["Turn on at least one kind of link"],
    reaction: ["Post a message with roles and turn it on", "reaction", "form-create-a-reaction-panel"],
    autorole: ["Choose a role for newcomers"],
    verification: ["Choose a role and post the message people react to"],
    rolepicker: ["Add roles to a menu", "rolepicker", "form-add-menu"],
    onboarding: ["Add a step that newcomers can finish, and turn on the greeting it goes with"],
    schedules: ["Schedule a message or turn one on", "schedules", "form-create-schedule"],
    tickets: ["Make a ticket category or turn one on", "tickets", "form-create-ticket-category"],
    milestones: ["Set up birthdays or anniversaries"],
    greetings: ["Set up verification, which a greeting waits for", "verification"],
    suggestions: ["Choose a channel or forum for suggestions", "suggestions", "form-suggestion-destination"],
    alerts: ["Choose a log channel for security", "logs", "form-log-channels"],
    antinuke: ["Choose a log channel for moderation or security", "logs", "form-log-channels"],
    lfg: ["Choose a channel for groups and one that opens rooms", "lfg", "form-groups"],
    showcase: ["Choose a showcase channel"],
    youtube: ["Turn a followed YouTube channel back on"],
    twitch: ["Turn a followed Twitch channel back on"],
    freegames: ["Let NeonFlux post free games in their channel again"],
    feeds: ["Turn a followed account back on"],
    jail: ["Set up the jail role and channel", "jail", "form-set-up-jail"],
    rights: ["Give a staff role a right", "rights", "form-grant-rights-to-a-role"],
    boards: ["Check the channel of a board that stopped"],
    counters: ["Turn a counter back on"],
}

/** The section that settles a problem, when one does */
function problemSection(problem: SetupProblem): SectionId | undefined {
    switch (problem.kind) {
        case "permissions":
            return problem.feature === "general" ? undefined : problem.feature
        case "hierarchy":
        case "deleted-roles":
            return problem.feature
        case "staff-permissions":
            return "moderation"
        case "antinuke-rank":
            return "antinuke"
        case "rights-limits":
            return "rights"
        case "verification-bypass":
            return "verification"
        case "security-log-public":
            return problem.feature === "reports" ? "reports" : "logs"
        default:
            return undefined
    }
}

const starters: ReadonlyArray<{
    preset: "balanced" | "gaming" | "support"
    title: string
    art: string
    motion: EmblemMotion
    area: "protect" | "play" | "talk"
}> = [
    {
        preset: "balanced",
        title: "Keep it safe",
        art: "/art/b-36-permission-lock.webp",
        motion: "strike",
        area: "protect",
    },
    {
        preset: "gaming",
        title: "Gaming community",
        art: "/art/b-42-music-headphones.webp",
        motion: "swing",
        area: "play",
    },
    {
        preset: "support",
        title: "Support server",
        art: "/art/b-39-support-lifebuoy.webp",
        motion: "spin",
        area: "talk",
    },
]

/** How the bot's own permission check stands, in one line */
function checkLine(model: PermissionCheckModel): { text: string; tone?: "error" } {
    if (model.unavailable) return { text: "Permission check is unavailable right now", tone: "error" }
    if (model.loadingRecord)
        return {
            text: model.status === "offline" ? "Offline. Waiting to check permissions…" : "Loading permission status…",
        }
    if (model.initialBotCheck) return { text: "Asking NeonFlux to check its permissions…" }
    if (model.check === null) return { text: "No check has run yet" }
    if (model.showFailed)
        return { text: "NeonFlux did not answer. Check that the bot is online, then check again", tone: "error" }
    if (model.hasProblems) return { text: model.refreshingPrior ? "Checking again…" : "" }
    return { text: model.refreshingPrior ? "Checking again…" : "Permissions and role order are fine" }
}

const SHOWN_TASKS = 4
interface Task {
    key: string
    title: string
    text: string
    tone: "warn" | "setup"
    link?: { section: SectionId; target?: string | undefined; label: string } | undefined
}

/** What waits for a person: Problems the bot found, and features that are on but miss something */
function Attention({
    model,
    tasks,
    running,
    open,
    report,
}: {
    model: PermissionCheckModel
    tasks: readonly Task[]
    /** What runs, in words, while it is known */
    running: string
    open: Jump
    report: Omit<ProblemReportInput, "now">
}) {
    const [all, setAll] = useState(false)
    const line = checkLine(model)
    const shown = all ? tasks : tasks.slice(0, SHOWN_TASKS)
    const disabled =
        !model.connected || model.isBusy || model.coolingDown || model.status === "readonly" || model.isConnecting
    return (
        <section className="attention" aria-label="Needs you">
            {shown.length > 0 && (
                <ul>
                    {shown.map((task) => (
                        <li key={task.key} data-tone={task.tone}>
                            <div>
                                <strong>{task.title}</strong>
                                <p>{task.text}</p>
                            </div>
                            {task.link && (
                                <a className="button secondary" {...open(task.link.section, task.link.target)}>
                                    {task.link.label}
                                </a>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {model.requestError && (
                <p className="notice error" role="alert">
                    {model.requestError}
                </p>
            )}
            <div className="attention-check">
                {tasks.length > SHOWN_TASKS && (
                    <button type="button" className="secondary" aria-expanded={all} onClick={() => setAll(!all)}>
                        {all ? "Show fewer" : `Show all ${tasks.length}`}
                    </button>
                )}
                <p className="running-count" aria-hidden={!running || undefined}>
                    {running}
                </p>
                <p role={line.tone ? "alert" : "status"} data-tone={line.tone ?? (model.isOk ? "ok" : undefined)}>
                    {line.text}
                    {model.cooldownNote && <span> · {model.cooldownNote}</span>}
                </p>
                <button type="button" className="quiet" disabled={disabled} onClick={model.requestCheck}>
                    {model.isChecking ? "Checking…" : "Check again"}
                </button>
                <ProblemReport {...report} />
            </div>
        </section>
    )
}
type Jump = (section: SectionId, target?: string) => ReturnType<typeof sectionLink>

/** The landing page of a server: What needs a person, and the five areas with what runs in each */
export function OverviewSection({
    client,
    sessionToken,
    serverId,
    userId,
    connected,
    connectionStatus,
    sectionHref,
    openSection,
    openArea,
    openSearch,
    searchKey,
}: SectionProps) {
    const { data, error } = useLiveQuery(client, dashboardApi.overview, { sessionToken, serverId })
    const model = usePermissionCheck({ client, sessionToken, serverId, connected, connectionStatus })
    const forms = useDraftForms(userId, serverId)
    const serverName = useDraftScope()?.serverName
    const [recent, setRecent] = useState<SectionId[]>([])
    useEffect(() => setRecent(readRecentTasks(userId, serverId)), [userId, serverId])
    const [hint, setHint] = useState<"fresh" | null>(null)
    useIsomorphicLayoutEffect(() => setHint(readOverviewModeHint(serverId)), [serverId])
    const states: SectionStates = useMemo(
        () => new Map(data?.sections.map((row) => [row.id as string, row.state])),
        [data?.sections],
    )
    const count = (state: DashboardOverviewState) => data?.sections.filter((row) => row.state === state).length ?? 0
    const on = count("on"),
        setup = count("setup")
    const fresh = data ? (data.configured !== undefined ? !data.configured : on === 0 && setup === 0) : hint === "fresh"
    useEffect(() => {
        if (!data) return
        try {
            const key = OVERVIEW_MODE_PREFIX + serverId
            if (fresh) window.sessionStorage.setItem(key, "fresh")
            else window.sessionStorage.removeItem(key)
        } catch {}
    }, [data, fresh, serverId])
    const jump: Jump = (id, target) =>
        sectionLink(
            id,
            () => sectionHref(id) + (target ? "#" + target : ""),
            () => openSection(id, target),
        )
    const problems = model.hasProblems && model.check ? model.check.problems : []
    const tasks: Task[] = [
        ...problems.map((problem, index): Task => {
            const [title, ...rest] = problemText(problem).split(": "),
                section = problemSection(problem)
            return {
                key: "problem-" + index,
                title: title!,
                text: rest.join(": "),
                tone: "warn",
                link: section && { section, label: "Open" },
            }
        }),
        ...navigation
            .flatMap(([, items]) => items.map(([id]) => id as Step))
            .filter((id) => states.get(id) === "setup")
            .map((id): Task => {
                const [step, destination = id, target] = setupSteps[id] ?? ["Open it to finish the setup"]
                return {
                    key: "setup-" + id,
                    title: sectionNames[id],
                    text: step,
                    tone: "setup",
                    link: {
                        section: destination,
                        target,
                        label: destination === id ? "Finish setup" : "Open " + sectionNames[destination],
                    },
                }
            }),
    ]
    const name = serverName || "your server"
    const headline = fresh
        ? `Let’s set up ${name}`
        : tasks.length
          ? `${tasks.length === 1 ? "One thing needs" : `${tasks.length} things need`} you`
          : data && !model.showFailed && !model.unavailable
            ? `All good in ${name}`
            : name
    const running = data && !fresh ? `${on} ${on === 1 ? "feature runs" : "features run"}` : ""
    const attention = !fresh || tasks.length > 0 || model.showFailed || model.unavailable,
        report = { connection: connectionStatus, overview: data, check: model.check }
    const recentShown = recent.filter((id) => !forms.some((form) => form.section === id))

    return (
        <div className="home" data-fresh={fresh ? "true" : undefined} onPointerMove={lightFollows}>
            {error && <LoadProblem>What is set up could not be loaded</LoadProblem>}
            <header className="home-head">
                <div>
                    <h1 data-measure={"All good in " + name}>
                        <span>{headline}</span>
                    </h1>
                    {openSearch && (
                        <button type="button" className="home-search" onClick={openSearch}>
                            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                                <circle cx="11" cy="11" r="7" />
                                <path d="M20 20l-3.5-3.5" />
                            </svg>
                            <span>What do you want to set up?</span>
                            {searchKey && <kbd>{searchKey}</kbd>}
                        </button>
                    )}
                </div>
                <NeonFluxMascot size="hero" interactive />
            </header>
            {fresh && (
                <section className="starters" aria-label="Ready-made sets">
                    {starters.map((starter) => (
                        <a
                            key={starter.preset}
                            className="starter living"
                            data-area={starter.area}
                            {...jump("presets", "preset-" + starter.preset)}
                        >
                            <ArtEmblem src={starter.art} motion={starter.motion} size={84} />
                            <strong>{starter.title}</strong>
                        </a>
                    ))}
                </section>
            )}
            {attention && <Attention model={model} tasks={tasks} running={running} open={jump} report={report} />}
            <section className="doors" aria-label="Areas">
                <div className="door-grid">
                    {areas.map((area) => {
                        const picture = areaArt[area.id]
                        return (
                            <article key={area.id} className="door-tile living" data-area={area.id}>
                                <ArtEmblem src={picture.src} motion={picture.motion} size={132} />
                                <h2>
                                    <a {...(openArea?.(area.id) ?? { href: "/" + area.id })}>{area.name}</a>
                                </h2>
                                <ul>
                                    {area.features.map((feature) => {
                                        const state = featureState(feature, states),
                                            first = openingPart(feature, states)
                                        return (
                                            <li key={feature.name}>
                                                <a data-state={state} {...jump(first)}>
                                                    {feature.name}
                                                    {state && (
                                                        <span className="visually-hidden">, {stateNames[state]}</span>
                                                    )}
                                                </a>
                                            </li>
                                        )
                                    })}
                                </ul>
                            </article>
                        )
                    })}
                </div>
            </section>
            {/* A new server has no line about the bot above, and a first start is when things go wrong */}
            {!attention && (
                <div>
                    <ProblemReport {...report} />
                </div>
            )}
            {recentShown.length > 0 && (
                <nav className="recent" aria-label="Recent pages">
                    <span>Last open</span>
                    {recentShown.map((id) => (
                        <a key={id} {...jump(id)}>
                            {sectionNames[id]}
                        </a>
                    ))}
                </nav>
            )}
        </div>
    )
}
