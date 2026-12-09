import type { ConvexReactClient } from "convex/react"
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { CSSProperties } from "react"
import { permissionKeyTitles } from "@neonflux/contracts/permission-names"
import type { StaffClass } from "@neonflux/contracts/moderation"
import type { DashboardOverviewState, SetupProblem } from "@neonflux/backend/dashboard-contracts"
import { dashboardApi, sessionIdentity } from "./dashboard-api"
import { sectionDescriptions, type NavigationGroup, type SectionId } from "./dashboard-location"
import type { SectionProps } from "./dashboard-sections"
import { Icon, navigation, sectionIcons, sectionLink, sectionNames } from "./dashboard-sections"
import { useDraftSections } from "./drafts"
import { fuzzyOptions } from "./fuzzy"
import type { ConnectionStatus } from "./live-client"
import { useLiveQuery } from "./live-query"
import {
    ArtEmblem,
    LiveObject,
    NeonFluxMascot,
    SECTION_ART,
    useAnimatedMount,
    useSlidingThumb,
    type EmblemMotion,
} from "./neonflux-art"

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
            "If you rely on the verification level, turn these off, or use rules verification with advanced verification on, so members solve a challenge before NeonFlux gives a role and autorole waits for it"
        )
    if (problem.kind === "security-log-public")
        return `Safety: #${problem.channel.name} receives security or invite logs and is readable by the everyone role. Restrict it to staff or route those logs to a private channel in ${sectionNames.logs}`
    const feature = problem.feature === "general" ? "Replies" : sectionNames[problem.feature]
    return problem.kind === "permissions"
        ? `${feature}: Grant ${permissions} to the NeonFlux role`
        : `${feature}: Move the NeonFlux role above ${list(problem.roles.map((role) => `@${role.name}`))}`
}

const AUTO_CHECK_COOLDOWN_MS = 60 * 1000
const OVERVIEW_MODE_PREFIX = "neonflux.overview.mode:"
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect

function readOverviewModeHint(serverId: string): "fresh" | null {
    try {
        const value =
            typeof window !== "undefined" ? window.sessionStorage.getItem(`${OVERVIEW_MODE_PREFIX}${serverId}`) : null
        return value === "fresh" ? "fresh" : null
    } catch {
        return null
    }
}

/** The bot's own permission check. The bot reads Fluxer with its token, so opening this asks it for a fresh check without using your sign-in.
 *  Skips duplicate automatic requests when the bot already answered within the last minute, while Check again always runs */
function PermissionCheck({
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
    const [failed, setFailed] = useState(false)
    const [detailsOpen, setDetailsOpen] = useState(true)
    const problemsId = useId()
    const requestedForServerRef = useRef<string | undefined>(undefined)
    const request = useCallback(() => {
        if (!connected) return
        setFailed(false)
        client.mutation(dashboardApi.requestSetupCheck, { sessionToken, serverId }).catch(() => setFailed(true))
    }, [client, sessionToken, serverId, connected])
    const sessionKey = sessionIdentity(sessionToken)
    useEffect(() => {
        if (!connected || !checkFresh) return
        const serverKey = `${sessionKey}:${serverId}`
        if (requestedForServerRef.current === serverKey) return
        requestedForServerRef.current = serverKey
        if (check?.state === "queued") return
        if (check?.checkedAt !== undefined && Date.now() - check.checkedAt < AUTO_CHECK_COOLDOWN_MS) return
        if (
            check?.state === "failed" &&
            check.requestedAt !== undefined &&
            Date.now() - check.requestedAt < AUTO_CHECK_COOLDOWN_MS
        )
            return
        request()
    }, [connected, checkFresh, check?.state, check?.checkedAt, check?.requestedAt, request, sessionKey, serverId])
    const status: ConnectionStatus = connectionStatus ?? (connected ? "live" : "offline")
    const isConnecting = status === "connecting" || status === "reconnecting"
    const unavailable = checkError && check === undefined
    const loadingRecord = check === undefined && !checkError
    const botChecking = check?.state === "queued"
    const hasPriorResult = Boolean(check && check.checkedAt !== undefined)
    const initialBotCheck = botChecking && !hasPriorResult
    const refreshingPrior = botChecking && hasPriorResult
    const isFailed = check?.state === "failed"
    const hasProblems = Boolean(check && !isFailed && !initialBotCheck && check.problems.length > 0)
    const isOk = Boolean(
        !loadingRecord && !unavailable && !initialBotCheck && check !== null && !isFailed && !hasProblems,
    )
    const detailsPresence = useAnimatedMount(hasProblems && Boolean(check) && detailsOpen, 260)
    const lastProblemsRef = useRef<SetupProblem[]>([])
    if (hasProblems && check) lastProblemsRef.current = check.problems
    const shownProblems = hasProblems && check ? check.problems : lastProblemsRef.current
    const stripClass = `health-strip${isFailed || unavailable ? " is-error" : hasProblems ? " is-warn" : isOk ? " is-ok" : ""}`
    return (
        <section className={stripClass} aria-labelledby="permission-check-title">
            <div className="health-strip-row">
                <div className="health-strip-main">
                    {hasProblems || isFailed || unavailable ? (
                        <ArtEmblem src="/art/b-25-errors-beacon.webp" motion="swing" size={32} className="health-art" />
                    ) : (
                        <LiveObject name="testing-flask" size={32} className="health-art" />
                    )}
                    <h3 id="permission-check-title">Permission check</h3>
                    {unavailable ? (
                        <p className="health-summary is-error" role="alert">
                            Permission check is unavailable right now
                        </p>
                    ) : loadingRecord ? (
                        status === "offline" ? (
                            <p className="health-summary" role="status">
                                Offline. Waiting to check permissions…
                            </p>
                        ) : (
                            <p className="health-summary" role="status">
                                Loading permission status…
                            </p>
                        )
                    ) : initialBotCheck ? (
                        <p className="health-summary" role="status">
                            Asking NeonFlux to check its permissions…
                        </p>
                    ) : check === null ? (
                        <p className="health-summary" role="status">
                            No check has run yet
                        </p>
                    ) : isFailed ? (
                        <p className="health-summary is-error" role="alert">
                            NeonFlux did not answer. Check that the bot is online, then check again
                        </p>
                    ) : hasProblems && check ? (
                        <p className="health-summary is-warn" role="status">
                            {check.problems.length === 1
                                ? "1 item needs attention"
                                : `${check.problems.length} items need attention`}
                            {refreshingPrior && <span className="health-refreshing"> · Refreshing…</span>}
                        </p>
                    ) : (
                        <p className="health-summary" role="status">
                            No problems found. Every enabled feature has the permissions and role position it needs
                            {refreshingPrior && <span className="health-refreshing"> · Refreshing…</span>}
                        </p>
                    )}
                </div>
                <div className="health-strip-actions">
                    {hasProblems && (
                        <button
                            type="button"
                            className="ghost-action health-details-btn"
                            aria-expanded={detailsOpen}
                            aria-controls={detailsOpen ? problemsId : undefined}
                            onClick={() => setDetailsOpen((current) => !current)}
                        >
                            <span>{detailsOpen ? "Hide details" : "Show details"}</span>
                            <svg
                                className="health-details-chevron"
                                viewBox="0 0 16 16"
                                width="12"
                                height="12"
                                fill="none"
                                aria-hidden="true"
                            >
                                <path
                                    d="M4 6l4 4 4-4"
                                    stroke="currentColor"
                                    strokeWidth="1.8"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                />
                            </svg>
                        </button>
                    )}
                    <button
                        type="button"
                        className="ghost-action health-check-btn"
                        data-refreshing={botChecking ? "true" : undefined}
                        data-connecting={
                            !botChecking && ((!connected && isConnecting) || (connected && loadingRecord))
                                ? "true"
                                : undefined
                        }
                        disabled={loadingRecord || unavailable || botChecking || !connected}
                        onClick={request}
                    >
                        <svg
                            className="inline-refresh-icon"
                            viewBox="0 0 16 16"
                            width="13"
                            height="13"
                            fill="none"
                            aria-hidden="true"
                        >
                            <path
                                d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5V6H10"
                                stroke="currentColor"
                                strokeWidth="1.7"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                            />
                        </svg>
                        <span>Check again</span>
                    </button>
                </div>
            </div>
            {failed && (
                <p className="notice error health-notice" role="alert">
                    The check could not be requested. Refresh your sign-in or try again
                </p>
            )}
            {detailsPresence.mounted && shownProblems.length > 0 && (
                <div
                    className="health-problems-collapse"
                    data-state={detailsPresence.state}
                    aria-hidden={detailsPresence.isClosing || undefined}
                    inert={detailsPresence.isClosing ? true : undefined}
                    onTransitionEnd={detailsPresence.onTransitionEnd}
                >
                    <div className="health-problems-inner">
                        <ul id={problemsId} className="health-problems">
                            {shownProblems.map((problem, index) => (
                                <li key={index}>
                                    <span className="health-problem-text">{problemText(problem)}</span>
                                </li>
                            ))}
                        </ul>
                    </div>
                </div>
            )}
        </section>
    )
}

function ArrowSvg({ className = "button-arrow" }: { className?: string }) {
    return (
        <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
                d="M3.5 8h9M8.5 4l4 4-4 4"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </svg>
    )
}

type FeatureSectionId = Exclude<SectionId, "overview">
type OverviewFilter = "all" | "on" | "setup" | "off" | "drafts"
type CategoryFilter = NavigationGroup | "all"

interface CatalogItem {
    id: FeatureSectionId
    name: string
    group: NavigationGroup
    description: string
}

const allCatalogItems: readonly CatalogItem[] = navigation.flatMap(([group, items]) =>
    items.map(([id, name]) => ({ id, name, group, description: sectionDescriptions[id] })),
)
const catalogById = new Map<FeatureSectionId, CatalogItem>(allCatalogItems.map((item) => [item.id, item]))
const allSectionCount = allCatalogItems.length
const navigationGroups: readonly NavigationGroup[] = navigation.map(([group]) => group)

const starterPresets: ReadonlyArray<{
    title: string
    kicker: string
    art: string
    motion: EmblemMotion
    tone: "blue" | "violet" | "pink"
    focusGroup: "security" | "community"
    description: string
    manifest: string
    cta: string
}> = [
    {
        title: "Moderation and safety",
        kicker: "Safety baseline",
        art: "/art/b-15-guard-shield.webp",
        motion: "lift",
        tone: "blue",
        focusGroup: "security",
        description: "Block spam, dangerous files, raids, and suspicious alts with layered moderation",
        manifest: "AutoMod · Alt guard · Probation · Lockdown prep",
        cta: "Preview safety bundle",
    },
    {
        title: "Community essentials",
        kicker: "Community kit",
        art: "/art/b-46-levels-trophy.webp",
        motion: "swing",
        tone: "violet",
        focusGroup: "community",
        description: "Launch XP leveling, event threads, profiles, giveaways, reminders, and analytics",
        manifest: "Leveling · Events · Profiles · Giveaways · Reminders",
        cta: "Preview community kit",
    },
    {
        title: "Support desk",
        kicker: "Help and tickets",
        art: "/art/b-39-support-lifebuoy.webp",
        motion: "spin",
        tone: "pink",
        focusGroup: "community",
        description: "Open private support tickets with a starter category, 90-day history, and templates",
        manifest: "Tickets · Help desk · Drafts and templates · Analytics",
        cta: "Preview support kit",
    },
]

const starterFeatureIds: readonly FeatureSectionId[] = ["greetings", "reaction", "logs", "custom"]
const starterFeatures: readonly CatalogItem[] = starterFeatureIds.map((id) => catalogById.get(id)!)

const normalizeSearch = (value: string) =>
    value
        .normalize("NFC")
        .replace(/[\uFE0E\uFE0F]/g, "")
        .toLowerCase()
        .trim()

function actionLabel(state: DashboardOverviewState | undefined, forceFeature = false): string {
    if (state === "on") return "Configure"
    if (state === "setup") return "Finish setup"
    if (state === "off" || forceFeature) return "Set up"
    return "Open"
}

function searchCatalog(items: readonly CatalogItem[], rawQuery: string): CatalogItem[] {
    const needle = normalizeSearch(rawQuery)
    if (!needle) return [...items]
    const direct: Array<{ item: CatalogItem; rank: number }> = []
    const matched = new Set<FeatureSectionId>()
    for (const item of items) {
        const name = normalizeSearch(item.name)
        const id = normalizeSearch(item.id)
        const group = normalizeSearch(item.group)
        const description = normalizeSearch(item.description)
        let rank = Infinity
        if (id === needle || name.startsWith(needle)) rank = 0
        else if (name.includes(needle)) rank = 1
        else if (group.startsWith(needle) || description.includes(needle) || id.includes(needle)) rank = 2
        if (Number.isFinite(rank)) {
            direct.push({ item, rank })
            matched.add(item.id)
        }
    }
    direct.sort((a, b) => a.rank - b.rank || a.item.name.localeCompare(b.item.name))
    const remaining = items.filter((item) => !matched.has(item.id))
    const fuzzyIds = fuzzyOptions(
        remaining.map(({ id, name }) => ({ id, name })),
        needle,
    )
    const fuzzy = fuzzyIds
        .map((option) => catalogById.get(option.id as FeatureSectionId))
        .filter((item): item is CatalogItem => item !== undefined)
    return [...direct.map((entry) => entry.item), ...fuzzy]
}

/** The landing page of a server: Calm setup summary, permission check, focused next steps, and a filterable catalog */
export function OverviewSection({
    client,
    sessionToken,
    serverId,
    userId,
    connected,
    connectionStatus,
    sectionHref,
    openSection,
}: SectionProps) {
    const { data, error } = useLiveQuery(client, dashboardApi.overview, { sessionToken, serverId })
    const drafts = useDraftSections(userId, serverId)
    const [modeHint, setModeHint] = useState<"fresh" | null>(null)
    useIsomorphicLayoutEffect(() => {
        setModeHint(readOverviewModeHint(serverId))
    }, [serverId])
    const [filter, setFilter] = useState<OverviewFilter>("all")
    const [category, setCategory] = useState<CategoryFilter>("Basics")
    const [query, setQuery] = useState("")
    const [catalogOpen, setCatalogOpen] = useState<boolean | null>(null)
    const prevDraftCountRef = useRef(drafts.size)
    useEffect(() => {
        if (prevDraftCountRef.current === 0 && drafts.size > 0) {
            setCatalogOpen(true)
        }
        prevDraftCountRef.current = drafts.size
    }, [drafts.size])
    const catalogSearchId = useId()
    const filtersRef = useRef<HTMLDivElement>(null)
    const categoriesRef = useRef<HTMLDivElement>(null)
    const syncFilterFade = useCallback(() => {
        const node = filtersRef.current
        if (!node) return
        const maxScroll = node.scrollWidth - node.clientWidth
        const left = node.scrollLeft > 2
        const right = maxScroll > 2 && node.scrollLeft < maxScroll - 2
        if (left) node.dataset.fadeLeft = "true"
        else delete node.dataset.fadeLeft
        if (right) node.dataset.fadeRight = "true"
        else delete node.dataset.fadeRight
    }, [])
    const states = useMemo(() => new Map(data?.sections.map((row) => [row.id as string, row.state])), [data?.sections])
    const total = data?.sections.length ?? 0,
        on = data?.sections.filter((row) => row.state === "on").length ?? 0,
        setup = data?.sections.filter((row) => row.state === "setup").length ?? 0,
        off = data?.sections.filter((row) => row.state === "off").length ?? 0
    const isFresh = data !== undefined && (data.configured !== undefined ? !data.configured : on === 0 && setup === 0)
    useEffect(() => {
        if (data === undefined) return
        try {
            if (typeof window === "undefined") return
            const storageKey = `${OVERVIEW_MODE_PREFIX}${serverId}`
            if (isFresh) window.sessionStorage.setItem(storageKey, "fresh")
            else window.sessionStorage.removeItem(storageKey)
        } catch {}
    }, [data, isFresh, serverId])
    const expectFresh = data !== undefined ? isFresh : modeHint === "fresh"
    const effectiveCatalogOpen = catalogOpen ?? drafts.size > 0
    const showCatalog = data !== undefined && (!isFresh || effectiveCatalogOpen)
    const catalogPresence = useAnimatedMount(showCatalog, 340)
    useEffect(() => {
        if (!showCatalog) return
        syncFilterFade()
        const node = filtersRef.current
        if (!node) return
        const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncFilterFade) : null
        observer?.observe(node)
        window.addEventListener("resize", syncFilterFade)
        return () => {
            observer?.disconnect()
            window.removeEventListener("resize", syncFilterFade)
        }
    }, [showCatalog, catalogPresence.mounted, data, drafts.size, syncFilterFade])
    const activeFilter = filter === "drafts" && drafts.size === 0 ? "all" : filter
    useSlidingThumb(
        filtersRef,
        `${showCatalog}:${activeFilter}:${drafts.size}:${on}:${setup}:${off}:${catalogPresence.mounted}`,
    )
    const trimmedQuery = query.trim()
    const setupItems = useMemo(() => allCatalogItems.filter((item) => states.get(item.id) === "setup"), [states])
    const activeItems = useMemo(() => allCatalogItems.filter((item) => states.get(item.id) === "on"), [states])
    const showCategoryTabs = activeFilter === "all" && !trimmedQuery
    const categoryTabsPresence = useAnimatedMount(showCategoryTabs, 220)
    useSlidingThumb(categoriesRef, `${showCategoryTabs}:${category}:${catalogPresence.mounted}`)
    const catalogItems = useMemo(() => {
        const byState = allCatalogItems.filter((item) => {
            if (activeFilter === "all") return true
            if (activeFilter === "drafts") return drafts.has(item.id)
            return states.get(item.id) === activeFilter
        })
        if (trimmedQuery) return searchCatalog(byState, trimmedQuery)
        if (activeFilter === "all" && category !== "all") {
            return byState.filter((item) => item.group === category)
        }
        return byState
    }, [activeFilter, category, drafts, states, trimmedQuery])
    const showCatalogCategoryMeta = !showCategoryTabs || category === "all"

    const renderQuickLaunchCard = (item: CatalogItem, index: number) => {
        const state = states.get(item.id)
        const hasDraft = drafts.has(item.id)
        const cardState = state ?? "off"
        const art = SECTION_ART[item.id]
        return (
            <li key={item.id} style={{ "--i": index } as CSSProperties}>
                <a
                    className={`feature-card state-${cardState}${hasDraft ? " has-draft" : ""}`}
                    data-state={cardState}
                    data-group={item.group.toLowerCase()}
                    {...sectionLink(item.id, sectionHref, openSection)}
                >
                    {item.id === "logs" ? (
                        <LiveObject name="logs-scroll" size={46} />
                    ) : (
                        <ArtEmblem src={art.src} motion={art.motion} size={46} />
                    )}
                    <div className="quick-launch-copy">
                        <span className="feature-card-title">{item.name}</span>
                        <p className="feature-card-desc">{item.description}</p>
                    </div>
                    <span className="feature-card-action">{actionLabel(state, true)}</span>
                </a>
            </li>
        )
    }

    const renderSetupStripCard = (item: CatalogItem) => {
        const hasDraft = drafts.has(item.id)
        const art = SECTION_ART[item.id]
        return (
            <li key={item.id}>
                <a
                    className={`feature-card state-setup${hasDraft ? " has-draft" : ""}`}
                    data-state="setup"
                    data-group={item.group.toLowerCase()}
                    {...sectionLink(item.id, sectionHref, openSection)}
                >
                    {item.id === "logs" ? (
                        <LiveObject name="logs-scroll" size={44} />
                    ) : (
                        <ArtEmblem src={art.src} motion={art.motion} size={44} />
                    )}
                    <div className="quick-launch-copy setup-strip-copy">
                        <div className="setup-strip-head">
                            <span className="feature-card-title">{item.name}</span>
                            <span className="feature-card-meta">{item.group}</span>
                            {hasDraft && <span className="draft-tag">Unsaved draft</span>}
                        </div>
                        <p className="feature-card-desc">{item.description}</p>
                    </div>
                    <span className="feature-card-action">Finish setup</span>
                </a>
            </li>
        )
    }

    const renderActiveSwitchboardCard = (item: CatalogItem) => {
        const hasDraft = drafts.has(item.id)
        const art = SECTION_ART[item.id]
        return (
            <li key={item.id}>
                <a
                    className={`feature-card state-on${hasDraft ? " has-draft" : ""}`}
                    data-state="on"
                    data-group={item.group.toLowerCase()}
                    {...sectionLink(item.id, sectionHref, openSection)}
                >
                    <div className="feature-card-top">
                        {item.id === "logs" ? (
                            <LiveObject name="logs-scroll" size={40} />
                        ) : (
                            <ArtEmblem src={art.src} motion={art.motion} size={42} />
                        )}
                        <span className="feature-card-title">{item.name}</span>
                        <span className="state-tag on">On</span>
                    </div>
                    <p className="feature-card-desc">{item.description}</p>
                    <div className="feature-card-foot">
                        {hasDraft ? (
                            <span className="draft-tag">Unsaved draft</span>
                        ) : (
                            <span className="feature-card-meta">{item.group}</span>
                        )}
                        <span className="feature-card-action">Configure</span>
                    </div>
                </a>
            </li>
        )
    }

    const renderCatalogCard = (item: CatalogItem, showMeta: boolean, index: number) => {
        const state = states.get(item.id)
        const hasDraft = drafts.has(item.id)
        return (
            <li key={item.id} style={{ "--i": index } as CSSProperties}>
                <a
                    className={`feature-card${state ? ` state-${state}` : ""}${hasDraft ? " has-draft" : ""}`}
                    data-state={state ?? "tool"}
                    data-group={item.group.toLowerCase()}
                    {...sectionLink(item.id, sectionHref, openSection)}
                >
                    <div className="feature-card-top">
                        <Icon path={sectionIcons[item.id]} />
                        <span className="feature-card-title">{item.name}</span>
                        {state === "on" && <span className="state-tag on">On</span>}
                        {state === "setup" && <span className="state-tag setup">Needs setup</span>}
                    </div>
                    <p className="feature-card-desc">{item.description}</p>
                    <div className="feature-card-foot">
                        {hasDraft ? (
                            <span className="draft-tag">Unsaved draft</span>
                        ) : showMeta ? (
                            <span className="feature-card-meta">{item.group}</span>
                        ) : null}
                        <span className="feature-card-action">{actionLabel(state)}</span>
                    </div>
                </a>
            </li>
        )
    }

    const setupPercent = setup > 0 ? Math.max(6, Math.round((setup / Math.max(total, 1)) * 100)) : 0
    const rawOnPercent = on > 0 ? Math.max(8, Math.round((on / Math.max(total, 1)) * 100)) : 0
    const onPercent = setup > 0 ? Math.min(rawOnPercent, 100 - setupPercent) : rawOnPercent
    const presetsLink = sectionLink("presets", sectionHref, openSection)

    return (
        <>
            {error && (
                <p className="notice error" role="alert">
                    Setup progress is unavailable. Refresh your sign-in or check your server permission
                </p>
            )}
            <section
                className={`command-stage${!data ? "" : isFresh ? " is-fresh" : " is-active"}`}
                aria-labelledby="overview-title"
            >
                <div className="command-stage-main">
                    <div className="command-stage-copy">
                        <div className="command-stage-kicker">
                            <span
                                className={`stage-eyebrow${!data ? (error ? " is-error" : " is-loading") : isFresh ? " is-standby" : setup > 0 ? " is-setup" : on > 0 ? " is-live" : " is-standby"}`}
                            >
                                {!data
                                    ? error
                                        ? "Unavailable"
                                        : "Checking server"
                                    : isFresh
                                      ? "Get started"
                                      : setup > 0
                                        ? "Needs setup"
                                        : on > 0
                                          ? "Active server"
                                          : "Configured"}
                            </span>
                            {drafts.size > 0 && (
                                <span className="draft-tag">
                                    {drafts.size === 1 ? "1 unsaved draft" : `${drafts.size} unsaved drafts`}
                                </span>
                            )}
                        </div>
                        <h2 id="overview-title" className="overview-title">
                            Overview
                        </h2>
                        {!data ? (
                            error ? (
                                <p className="overview-subtitle">Setup progress could not be loaded right now</p>
                            ) : (
                                <p className="overview-subtitle" role="status">
                                    Loading setup progress…
                                </p>
                            )
                        ) : isFresh ? (
                            <p className="overview-subtitle">
                                No features are turned on yet. Pick a preset or turn on one feature below
                            </p>
                        ) : on === 0 && setup === 0 ? (
                            <p className="overview-subtitle">
                                0 of {total} features are on. Pick a preset or turn on a feature below
                            </p>
                        ) : (
                            <p className="overview-subtitle">
                                {on} of {total} features are on
                                {setup
                                    ? `. ${setup} ${setup === 1 ? "needs" : "need"} setup, such as a channel or first rule`
                                    : ""}
                            </p>
                        )}
                        <div className="command-stage-actions">
                            {!data && !error ? (
                                <div className="command-stage-actions-skeleton" aria-hidden="true">
                                    <span className="skeleton-bar command-cta-skeleton" />
                                    <span className="skeleton-bar command-cta-skeleton is-secondary" />
                                </div>
                            ) : isFresh ? (
                                <>
                                    <a
                                        className="button command-cta-primary"
                                        {...sectionLink("presets", sectionHref, openSection)}
                                    >
                                        Explore presets
                                    </a>
                                    <a
                                        className="button secondary command-cta-secondary"
                                        {...sectionLink("general", sectionHref, openSection)}
                                    >
                                        General settings
                                    </a>
                                </>
                            ) : setupItems.length > 0 ? (
                                <>
                                    <a
                                        className="button command-cta-primary"
                                        {...sectionLink(setupItems[0]!.id, sectionHref, openSection)}
                                    >
                                        {setupItems.length === 1
                                            ? "Finish setup"
                                            : `Finish setup (${setupItems.length})`}
                                    </a>
                                    <a
                                        className="button secondary command-cta-secondary"
                                        {...sectionLink("presets", sectionHref, openSection)}
                                    >
                                        Setup presets
                                    </a>
                                </>
                            ) : (
                                <>
                                    <a
                                        className="button command-cta-primary"
                                        {...sectionLink("presets", sectionHref, openSection)}
                                    >
                                        Setup presets
                                    </a>
                                    <a
                                        className="button secondary command-cta-secondary"
                                        {...sectionLink("general", sectionHref, openSection)}
                                    >
                                        General settings
                                    </a>
                                </>
                            )}
                        </div>
                    </div>
                    {!expectFresh ? (
                        <div className="bench-stage-right">
                            <div className={`bench-telemetry${!data ? " is-loading" : ""}`} aria-hidden="true">
                                <div className="bench-metrics">
                                    <div className="bench-metric">
                                        <span
                                            className={`bench-metric-value${data && on > 0 ? " is-live" : " is-muted"}`}
                                        >
                                            {data ? on : "--"}
                                        </span>
                                        <span className="bench-metric-label">Running</span>
                                    </div>
                                    <div className="bench-metric">
                                        <span
                                            className={`bench-metric-value${data && setup > 0 ? " is-brass" : " is-muted"}`}
                                        >
                                            {data ? setup : "--"}
                                        </span>
                                        <span className="bench-metric-label">Need setup</span>
                                    </div>
                                    <div className="bench-metric">
                                        <span className="bench-metric-value is-muted">{data ? off : "--"}</span>
                                        <span className="bench-metric-label">Available</span>
                                    </div>
                                </div>
                                <div className="bench-rail">
                                    {data && on > 0 && (
                                        <span className="bench-rail-on" style={{ width: `${onPercent}%` }} />
                                    )}
                                    {data && setup > 0 && (
                                        <span className="bench-rail-setup" style={{ width: `${setupPercent}%` }} />
                                    )}
                                </div>
                            </div>
                            <NeonFluxMascot size="compact" interactive />
                        </div>
                    ) : (
                        <NeonFluxMascot size="hero" interactive />
                    )}
                </div>
                <progress className="visually-hidden" max={total || 1} value={data ? on : 0} aria-label="Features on">
                    {data ? `${on} of ${total}` : error ? "Unavailable" : "Loading"}
                </progress>
                {drafts.size > 0 && (
                    <p className="visually-hidden" role="status">
                        Unsaved drafts in{" "}
                        {[...drafts].map((id) => sectionNames[id as keyof typeof sectionNames] ?? id).join(", ")}. They
                        stay in this tab until you save or discard them
                    </p>
                )}
                <div className="command-stage-dock">
                    <PermissionCheck
                        client={client}
                        sessionToken={sessionToken}
                        serverId={serverId}
                        connected={connected}
                        connectionStatus={connectionStatus}
                    />
                </div>
            </section>
            {isFresh && (
                <>
                    <section className="overview-section" aria-labelledby="overview-starters-title">
                        <div className="overview-section-head">
                            <div>
                                <h3 id="overview-starters-title">Start with a preset</h3>
                                <p className="overview-section-sub">
                                    Turn on a balanced bundle of settings without changing channels or roles
                                </p>
                            </div>
                            <a className="overview-text-link" {...sectionLink("presets", sectionHref, openSection)}>
                                <span>All 6 presets</span>
                                <ArrowSvg />
                            </a>
                        </div>
                        <div className="starter-grid">
                            {starterPresets.map((starter, index) => (
                                <a
                                    key={starter.title}
                                    className="starter-card"
                                    data-tone={starter.tone}
                                    style={{ "--i": index } as CSSProperties}
                                    {...presetsLink}
                                    onClick={(event) => {
                                        if (
                                            event.button === 0 &&
                                            !event.metaKey &&
                                            !event.ctrlKey &&
                                            !event.shiftKey &&
                                            !event.altKey
                                        ) {
                                            try {
                                                window.sessionStorage.setItem(
                                                    "neonflux:preset-focus",
                                                    starter.focusGroup,
                                                )
                                            } catch {}
                                        }
                                        presetsLink.onClick(event)
                                    }}
                                >
                                    <div className="starter-card-head">
                                        <ArtEmblem src={starter.art} motion={starter.motion} size={64} />
                                        <span className="starter-card-kicker">{starter.kicker}</span>
                                    </div>
                                    <span className="starter-card-title">{starter.title}</span>
                                    <p className="starter-card-desc">{starter.description}</p>
                                    <div className="starter-manifest">{starter.manifest}</div>
                                    <div className="starter-card-foot">
                                        <span className="starter-card-cta">{starter.cta}</span>
                                    </div>
                                </a>
                            ))}
                        </div>
                    </section>
                    <section className="overview-section" aria-labelledby="overview-pick-title">
                        <div className="overview-section-head">
                            <div>
                                <h3 id="overview-pick-title">Or turn on one feature</h3>
                                <p className="overview-section-sub">
                                    Start small with one core tool and add more whenever needed
                                </p>
                            </div>
                            <button
                                type="button"
                                className="ghost-action overview-browse-btn"
                                aria-expanded={showCatalog}
                                onClick={() => setCatalogOpen((current) => !(current ?? drafts.size > 0))}
                            >
                                {showCatalog ? "Hide feature catalog" : `Browse all sections (${allSectionCount})`}
                            </button>
                        </div>
                        <ul className="quick-launch-grid">
                            {starterFeatures.map((item, index) => renderQuickLaunchCard(item, index))}
                        </ul>
                    </section>
                </>
            )}
            {data && !isFresh && setupItems.length > 0 && (
                <section className="overview-section" aria-labelledby="overview-setup-title">
                    <div className="overview-section-head">
                        <div>
                            <h3 id="overview-setup-title">Needs setup</h3>
                            <p className="overview-section-sub">
                                Turned on, waiting for a channel, role, or first rule
                            </p>
                        </div>
                    </div>
                    <ul className="setup-strip-list">{setupItems.map((item) => renderSetupStripCard(item))}</ul>
                </section>
            )}
            {data && !isFresh && activeItems.length > 0 && (
                <section className="overview-section" aria-labelledby="overview-active-title">
                    <div className="overview-section-head">
                        <div>
                            <h3 id="overview-active-title">Active features</h3>
                            <p className="overview-section-sub">Running on this server right now</p>
                        </div>
                    </div>
                    <ul className="feature-grid active-switchboard-grid">
                        {activeItems.map((item) => renderActiveSwitchboardCard(item))}
                    </ul>
                </section>
            )}
            {catalogPresence.mounted && (
                <div
                    className="overview-catalog-collapse"
                    data-interactive={isFresh ? "true" : undefined}
                    data-state={catalogPresence.state}
                    aria-hidden={catalogPresence.isClosing || undefined}
                    inert={catalogPresence.isClosing ? true : undefined}
                    onTransitionEnd={catalogPresence.onTransitionEnd}
                >
                    <div className="overview-catalog-inner">
                        <section className="overview-section overview-catalog" aria-labelledby="overview-catalog-title">
                            <div className="overview-section-head">
                                <div>
                                    <h3 id="overview-catalog-title">All features and tools</h3>
                                    <p className="overview-section-sub">
                                        Browse one category at a time or search across every section
                                    </p>
                                </div>
                            </div>
                            <div className="catalog-controls">
                                <div className="catalog-controls-row">
                                    <div className="catalog-search">
                                        <label className="visually-hidden" htmlFor={catalogSearchId}>
                                            Search features and tools
                                        </label>
                                        <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                                            <circle cx="11" cy="11" r="7" />
                                            <path d="M20 20l-3.5-3.5" />
                                        </svg>
                                        <input
                                            id={catalogSearchId}
                                            type="search"
                                            className="catalog-search-input"
                                            autoComplete="off"
                                            value={query}
                                            placeholder="Search features and tools…"
                                            onChange={(event) => setQuery(event.target.value)}
                                        />
                                    </div>
                                    <div
                                        ref={filtersRef}
                                        className="overview-filters"
                                        role="group"
                                        aria-label="Filter features by state"
                                        onScroll={syncFilterFade}
                                    >
                                        <button
                                            type="button"
                                            className={`filter-tab${activeFilter === "all" ? " is-active" : ""}`}
                                            aria-pressed={activeFilter === "all"}
                                            onClick={() => setFilter("all")}
                                        >
                                            All ({allSectionCount})
                                        </button>
                                        <button
                                            type="button"
                                            className={`filter-tab${activeFilter === "on" ? " is-active" : ""}`}
                                            aria-pressed={activeFilter === "on"}
                                            onClick={() => setFilter("on")}
                                        >
                                            Active ({on})
                                        </button>
                                        <button
                                            type="button"
                                            className={`filter-tab${activeFilter === "setup" ? " is-active" : ""}`}
                                            aria-pressed={activeFilter === "setup"}
                                            onClick={() => setFilter("setup")}
                                        >
                                            Needs setup ({setup})
                                        </button>
                                        <button
                                            type="button"
                                            className={`filter-tab${activeFilter === "off" ? " is-active" : ""}`}
                                            aria-pressed={activeFilter === "off"}
                                            onClick={() => setFilter("off")}
                                        >
                                            Off ({off})
                                        </button>
                                        {drafts.size > 0 && (
                                            <button
                                                type="button"
                                                className={`filter-tab${activeFilter === "drafts" ? " is-active" : ""}`}
                                                aria-pressed={activeFilter === "drafts"}
                                                onClick={() => setFilter("drafts")}
                                            >
                                                Drafts ({drafts.size})
                                            </button>
                                        )}
                                    </div>
                                </div>
                                {categoryTabsPresence.mounted && (
                                    <div
                                        className="catalog-categories-collapse"
                                        data-state={categoryTabsPresence.state}
                                        aria-hidden={categoryTabsPresence.isClosing || undefined}
                                        inert={categoryTabsPresence.isClosing ? true : undefined}
                                        onTransitionEnd={categoryTabsPresence.onTransitionEnd}
                                    >
                                        <div className="catalog-categories-inner">
                                            <div
                                                ref={categoriesRef}
                                                className="catalog-categories"
                                                role="group"
                                                aria-label="Filter features by category"
                                            >
                                                {navigationGroups.map((group) => (
                                                    <button
                                                        key={group}
                                                        type="button"
                                                        className={`category-tab${category === group ? " is-active" : ""}`}
                                                        data-group={group.toLowerCase()}
                                                        aria-pressed={category === group}
                                                        onClick={() => setCategory(group)}
                                                    >
                                                        {group}
                                                    </button>
                                                ))}
                                                <button
                                                    type="button"
                                                    className={`category-tab${category === "all" ? " is-active" : ""}`}
                                                    aria-pressed={category === "all"}
                                                    onClick={() => setCategory("all")}
                                                >
                                                    All categories
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                )}
                            </div>
                            {catalogItems.length === 0 ? (
                                <div className="overview-empty">
                                    <p className="muted">
                                        {trimmedQuery
                                            ? `No features match "${trimmedQuery}"`
                                            : "No features match this filter"}
                                    </p>
                                    {(trimmedQuery || activeFilter !== "all") && (
                                        <button
                                            type="button"
                                            className="secondary"
                                            onClick={() => {
                                                setQuery("")
                                                setFilter("all")
                                                setCategory("Basics")
                                            }}
                                        >
                                            Reset filters
                                        </button>
                                    )}
                                </div>
                            ) : (
                                <ul
                                    className="feature-grid"
                                    key={`${activeFilter}:${showCategoryTabs ? category : "search"}`}
                                >
                                    {catalogItems.map((item, index) =>
                                        renderCatalogCard(item, showCatalogCategoryMeta, index),
                                    )}
                                </ul>
                            )}
                        </section>
                    </div>
                </div>
            )}
        </>
    )
}
