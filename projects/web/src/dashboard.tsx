import type { ConvexReactClient } from "convex/react"
import {
    forwardRef,
    memo,
    useCallback,
    useEffect,
    useId,
    useImperativeHandle,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react"
import type { CSSProperties, ComponentType, ReactNode, RefObject } from "react"
import type { DashboardMemberFeature } from "@neonflux/backend/dashboard-contracts"
import { MotionToggle, useCardTilt } from "./motion-preference"
import { BrandMark } from "./brand-mark"
import {
    CatalogRefreshProvider,
    clearCatalogCache,
    clearOtherCatalogCaches,
    useCatalog,
    useInviteReturn,
} from "./catalog"
import type { CatalogClock } from "./catalog"
import { CommandPalette } from "./command-palette"
import { sessionIdentity, type WebSession } from "./dashboard-api"
import { SessionProvider, SignIn, useSession, useSessionBootstrap, type SessionBootstrap } from "./session"
import { useConnectionStatus, useLiveClient, type ConnectionStatus } from "./live-client"
import { clearLiveQueryCache } from "./live-query"
import { ServerIcon, ServerPicker } from "./server-picker"
import {
    dashboardHref,
    dashboardSearch,
    isSectionId,
    isServerId,
    parseAuthError,
    searchSections,
    taskTarget,
    sectionDescriptions,
    readRecentTasks,
    recentTasksKey,
    RECENT_TASKS_PREFIX,
    sectionGroups,
    type AuthError,
    type DashboardLocation,
} from "./dashboard-location"
import { ArtEmblem, LiveObject, NeonFluxMascot, SECTION_ART, canAnimateUi, useAnimatedMount } from "./neonflux-art"
import {
    Icon,
    navigation,
    prefetchSection,
    sectionIcons,
    sectionLink,
    sectionNames,
    useMemberView,
    useSection,
} from "./dashboard-sections"
import type { SectionId, SectionProps } from "./dashboard-sections"
import {
    DraftScopeProvider,
    clearAllDrafts,
    clearServerDrafts,
    useDraftForms,
    useDraftScope,
    type DraftForm,
    hasTemporaryDraft,
} from "./drafts"
import { EditingPresenceProvider } from "./editing-presence"
import { DashboardTour, useDashboardTour } from "./dashboard-tour"
import {
    OverviewLoadingShell,
    SectionSkeleton,
    sectionSkeletonVariant,
    type SectionSkeletonVariant,
} from "./section-skeleton"

const SIDEBAR_STORAGE_KEY = "neonflux:sidebar-collapsed"
const SIDEBAR_GROUPS_STORAGE_KEY = "neonflux:sidebar-groups"
const OVERVIEW_MODE_PREFIX = "neonflux.overview.mode:"
const NAVIGATION_GROUPS = new Set<string>(navigation.map(([group]) => group))
const RAIL_GROUP_LABELS: Record<string, string> = {
    Basics: "Basics",
    Moderation: "Mod",
    Roles: "Roles",
    Messaging: "Msgs",
    Community: "Comm",
    Insights: "Insights",
}
const SESSION_FRESH_MS = 5 * 60 * 1000
const TAB_RETURN_REVERIFY_MS = 60 * 1000
const DRAWER_FOCUSABLE_SELECTOR =
    'a[href]:not([tabindex="-1"]), button:not(:disabled):not([tabindex="-1"]), input:not(:disabled):not([tabindex="-1"]), select:not(:disabled):not([tabindex="-1"]), textarea:not(:disabled):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])'
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect

interface RailTooltipState {
    label: string
    groupKey?: string | undefined
    top: number
    left: number
    draft: boolean
}

interface RailTooltipHandle {
    show: (tip: RailTooltipState) => void
    hide: () => void
    clearNow: () => void
}

const SidebarRailTooltip = memo(
    forwardRef<RailTooltipHandle, { active: boolean }>(function SidebarRailTooltip({ active }, ref) {
        const [railTip, setRailTip] = useState<RailTooltipState | null>(null)
        const lastTipRef = useRef<RailTooltipState | null>(null)
        const tipPresence = useAnimatedMount(Boolean(active && railTip), 140)
        const closeNow = tipPresence.closeNow
        if (railTip) lastTipRef.current = railTip
        useEffect(() => {
            if (!active) setRailTip(null)
        }, [active])
        useImperativeHandle(
            ref,
            () => ({
                show: (tip) => setRailTip(tip),
                hide: () => setRailTip(null),
                clearNow: () => {
                    lastTipRef.current = null
                    setRailTip(null)
                    closeNow()
                },
            }),
            [closeNow],
        )
        const shownTip = railTip ?? lastTipRef.current
        if (!tipPresence.mounted || !shownTip) return null
        return (
            <div
                className="sidebar-rail-tooltip"
                data-group={shownTip.groupKey}
                aria-hidden="true"
                data-state={tipPresence.state}
                onTransitionEnd={tipPresence.onTransitionEnd}
                style={{ "--tip-x": `${shownTip.left}px`, "--tip-y": `${shownTip.top}px` } as CSSProperties}
            >
                <span className="sidebar-rail-tooltip-label">{shownTip.label}</span>
                {shownTip.draft && <span className="sidebar-rail-tooltip-draft">Draft</span>}
            </div>
        )
    }),
)

interface SidebarNavLinkProps {
    id: SectionId
    name: string
    groupKey?: string | undefined
    href: string
    isCurrent: boolean
    hasDraft: boolean
    collapsedRef: RefObject<boolean>
    onOpen: (id: SectionId) => void
    onShowTip: (tip: RailTooltipState) => void
    onHideTip: () => void
    onClearTip: () => void
}

const SidebarNavLink = memo(function SidebarNavLink({
    id,
    name,
    groupKey,
    href,
    isCurrent,
    hasDraft,
    collapsedRef,
    onOpen,
    onShowTip,
    onHideTip,
    onClearTip,
}: SidebarNavLinkProps) {
    return (
        <a
            href={href}
            data-group={groupKey}
            aria-current={isCurrent ? "page" : undefined}
            aria-label={hasDraft ? `${name}, unsaved draft` : name}
            onMouseEnter={() => prefetchSection(id)}
            onClick={(event) => {
                onClearTip()
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                event.preventDefault()
                onOpen(id)
            }}
            onPointerEnter={(event) => {
                if (!collapsedRef.current || event.pointerType !== "mouse") return
                const rect = event.currentTarget.getBoundingClientRect()
                if (rect.width > 0)
                    onShowTip({
                        label: name,
                        ...(groupKey ? { groupKey } : {}),
                        top: rect.top + rect.height / 2,
                        left: rect.right + 10,
                        draft: hasDraft,
                    })
            }}
            onPointerLeave={onHideTip}
            onFocus={(event) => {
                prefetchSection(id)
                if (!collapsedRef.current) return
                const rect = event.currentTarget.getBoundingClientRect()
                if (rect.width > 0)
                    onShowTip({
                        label: name,
                        ...(groupKey ? { groupKey } : {}),
                        top: rect.top + rect.height / 2,
                        left: rect.right + 10,
                        draft: hasDraft,
                    })
            }}
            onBlur={onHideTip}
        >
            <Icon path={sectionIcons[id]} />
            <span className="nav-name">{name}</span>
            {hasDraft && (
                <span className="nav-draft" title="Unsaved draft">
                    <span className="visually-hidden">, unsaved draft</span>
                </span>
            )}
        </a>
    )
})

function safeAvatarUrl(raw: string | null | undefined): string | undefined {
    const trimmed = raw?.trim()
    if (!trimmed) return undefined
    if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed
    try {
        const parsed = new URL(trimmed)
        if (parsed.protocol !== "https:" || parsed.username || parsed.password) return undefined
        return parsed.href
    } catch {
        return undefined
    }
}

function UserAvatar({ name, avatar }: { name: string; avatar?: string | null | undefined }) {
    const [failedUrl, setFailedUrl] = useState<string | undefined>(undefined)
    const avatarUrl = safeAvatarUrl(avatar)
    const failed = Boolean(avatarUrl && failedUrl === avatarUrl)
    if (avatarUrl && !failed) {
        return (
            <img
                className="account-avatar"
                src={avatarUrl}
                alt=""
                width={22}
                height={22}
                decoding="async"
                referrerPolicy="no-referrer"
                onError={() => setFailedUrl(avatarUrl)}
            />
        )
    }
    return (
        <span className="account-monogram" aria-hidden="true">
            {name.trim().slice(0, 1).toUpperCase() || "?"}
        </span>
    )
}

function isVisibleInContainer(element: HTMLElement, container: HTMLElement): boolean {
    let node: HTMLElement | null = element
    while (node) {
        if (node.hidden || node.getAttribute("aria-hidden") === "true") return false
        if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
            const style = window.getComputedStyle(node)
            if (style.display === "none" || style.visibility === "hidden") return false
        }
        if (node === container) break
        node = node.parentElement
    }
    return true
}

export {
    dashboardHref,
    dashboardSearch,
    isSectionId,
    isServerId,
    parseAuthError,
    type AuthError,
    type DashboardLocation,
}
export interface NavigateOptions {
    replace?: boolean | undefined
}
interface Navigation {
    location?: DashboardLocation | undefined
    navigate?: ((location: DashboardLocation, options?: NavigateOptions) => void) | undefined
}

function readWindowAuthError(): AuthError | undefined {
    if (typeof window === "undefined") return undefined
    return parseAuthError(new URLSearchParams(window.location.search).get("authError"))
}

function readSidebarCollapsed(): boolean {
    try {
        return typeof window !== "undefined" && window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === "1"
    } catch {
        return false
    }
}
const groupOfSection = (id: SectionId): string | undefined => (id === "overview" ? undefined : sectionGroups[id])
function readSidebarGroups(initialSection: SectionId): ReadonlySet<string> {
    const activeGroup = groupOfSection(initialSection)
    try {
        if (typeof window !== "undefined") {
            const raw = window.localStorage.getItem(SIDEBAR_GROUPS_STORAGE_KEY)
            if (raw !== null) {
                const parsed: unknown = JSON.parse(raw)
                if (Array.isArray(parsed)) {
                    const restored = new Set(
                        parsed.filter(
                            (value): value is string => typeof value === "string" && NAVIGATION_GROUPS.has(value),
                        ),
                    )
                    if (activeGroup) restored.add(activeGroup)
                    return restored
                }
            }
        }
    } catch {}
    return new Set([activeGroup ?? "Basics"])
}
function writeSidebarGroups(groups: ReadonlySet<string>) {
    try {
        if (typeof window !== "undefined") {
            window.localStorage.setItem(SIDEBAR_GROUPS_STORAGE_KEY, JSON.stringify([...groups]))
        }
    } catch {}
}
function clearOverviewModeHints(): void {
    try {
        if (typeof window === "undefined") return
        const store = window.sessionStorage
        const keys: string[] = []
        for (let index = 0; index < store.length; index++) {
            const key = store.key(index)
            if (key?.startsWith(OVERVIEW_MODE_PREFIX) || key?.startsWith(RECENT_TASKS_PREFIX)) keys.push(key)
        }
        for (const key of keys) store.removeItem(key)
    } catch {}
}
function readLeaseRemainingMs(value: number | undefined): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : undefined
}
function isEditableTarget(target: EventTarget | null): boolean {
    if (!target || typeof target !== "object") return false
    const element = target as {
        tagName?: string
        isContentEditable?: boolean
        getAttribute?: (name: string) => string | null
    }
    if (element.isContentEditable || element.getAttribute?.("contenteditable") === "true") return true
    const tag = (element.tagName ?? "").toUpperCase()
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT"
}
function useDocumentMotionEnabled(active: boolean): boolean {
    const [enabled, setEnabled] = useState(true)
    useEffect(() => {
        if (!active || typeof document === "undefined") return
        const root = document.documentElement
        const sync = () => setEnabled(!root.hasAttribute("data-still"))
        sync()
        if (typeof MutationObserver === "undefined") return
        const observer = new MutationObserver(sync)
        observer.observe(root, { attributes: true, attributeFilter: ["data-still"] })
        return () => observer.disconnect()
    }, [active])
    return enabled
}
function useShortcutLabel(): string {
    const [label, setLabel] = useState("Ctrl K")
    useEffect(() => {
        if (typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent))
            setLabel("Cmd K")
    }, [])
    return label
}

export function Dashboard({
    clientFactory,
    catalogClock,
    authError,
    initialBootstrap,
    ...props
}: Navigation & {
    clientFactory?: ((url: string) => ConvexReactClient) | undefined
    catalogClock?: CatalogClock | undefined
    authError?: AuthError | undefined
    initialBootstrap?: SessionBootstrap | undefined
}) {
    return (
        <SessionProvider {...(initialBootstrap !== undefined ? { initialBootstrap } : {})}>
            <DashboardSession
                clientFactory={clientFactory}
                catalogClock={catalogClock}
                authError={authError}
                {...props}
            />
        </SessionProvider>
    )
}
function SessionVerifyingCard({ message }: { message: string }) {
    return (
        <section className="panel status-card verifying-card" aria-busy="true">
            <div className="status-card-emblem">
                <NeonFluxMascot size="compact" />
            </div>
            <p className="eyebrow">NeonFlux</p>
            <p role="status" className="verifying-label">
                {message}
            </p>
            <div className="verifying-skeleton" aria-hidden="true">
                <span className="skeleton-bar wide" style={{ height: "4px" }} />
                <div className="verifying-skeleton-row">
                    <span className="skeleton-block" style={{ width: "36px", height: "36px", borderRadius: "10px" }} />
                    <div className="verifying-skeleton-copy">
                        <span className="skeleton-bar" style={{ width: "68%", height: "12px" }} />
                        <span className="skeleton-bar" style={{ width: "44%", height: "10px" }} />
                    </div>
                    <span className="skeleton-pill" style={{ width: "60px" }} />
                </div>
            </div>
        </section>
    )
}
function DashboardSession({
    location,
    navigate,
    authError,
    clientFactory,
    catalogClock,
}: Navigation & {
    authError?: AuthError | undefined
    clientFactory?: ((url: string) => ConvexReactClient) | undefined
    catalogClock?: CatalogClock | undefined
}) {
    const session = useSession(),
        bootstrap = useSessionBootstrap(),
        client = useLiveClient(session.data?.convexUrl, clientFactory),
        [signingOut, setSigningOut] = useState(false),
        [logoutError, setLogoutError] = useState(""),
        [hadSession, setHadSession] = useState(() => Boolean(session.data)),
        [revalidatingTab, setRevalidatingTab] = useState(false),
        [hidingStaleReturn, setHidingStaleReturn] = useState(false)
    const hadSessionRef = useRef(Boolean(session.data))
    const signingOutRef = useRef(false)
    const hiddenAtRef = useRef<number | undefined>(undefined)
    const checkBaselineRef = useRef(0)
    const updatedAtRef = useRef(0)
    const localExpiresAtRef = useRef<number | undefined>(undefined)
    const mainRef = useRef<HTMLElement | null>(null)
    useCardTilt(mainRef)
    updatedAtRef.current = session.dataUpdatedAt
    if (session.data) hadSessionRef.current = true

    const bootstrapRef = useRef(bootstrap)
    bootstrapRef.current = bootstrap
    useIsomorphicLayoutEffect(() => {
        if (!session.data) {
            localExpiresAtRef.current = undefined
            return
        }
        const now = Date.now()
        const currentBootstrap = bootstrapRef.current
        const bootstrapRemaining =
            currentBootstrap.status === "authenticated" && currentBootstrap.session === session.data
                ? currentBootstrap.leaseRemainingMs
                : undefined
        const remainingMs =
            readLeaseRemainingMs(session.data.leaseRemainingMs ?? bootstrapRemaining) ??
            Math.max(0, session.data.expiresAt - now)
        localExpiresAtRef.current = now + remainingMs
    }, [session.data, session.dataUpdatedAt])

    const staleSession = Boolean(
        session.data && session.dataUpdatedAt > 0 && Date.now() - session.dataUpdatedAt > SESSION_FRESH_MS,
    )
    const verifyingReturn = hidingStaleReturn || (staleSession && session.isFetching)
    const activeSession =
        session.data && !verifyingReturn && !(session.isError && staleSession) ? session.data : undefined
    const sessionAccount = session.data
        ? `${session.data.user.id}:${sessionIdentity(session.data.sessionToken)}`
        : undefined
    const latestSessionAccountRef = useRef<string | undefined>(sessionAccount)
    latestSessionAccountRef.current = sessionAccount
    const sessionTokenRef = useRef<string | undefined>(session.data?.sessionToken)
    sessionTokenRef.current = session.data?.sessionToken
    const lastClientRef = useRef<ConvexReactClient | undefined>(client)
    if (client) lastClientRef.current = client
    useEffect(() => {
        if (!sessionAccount) return
        if (sessionTokenRef.current) clearOtherCatalogCaches(sessionTokenRef.current)
        return () => {
            if (latestSessionAccountRef.current !== sessionAccount) {
                clearCatalogCache()
                clearOverviewModeHints()
                if (lastClientRef.current) clearLiveQueryCache(lastClientRef.current)
            }
        }
    }, [sessionAccount])
    const resolvedAuthError =
        authError !== undefined ? parseAuthError(authError) : navigate ? undefined : readWindowAuthError()
    const navigateRef = useRef(navigate)
    navigateRef.current = navigate
    const locationServer = location?.server
    const locationSection = location?.section
    const hasActiveSession = Boolean(activeSession)

    useEffect(() => {
        if (!hasActiveSession || !resolvedAuthError) return
        if (navigateRef.current) {
            navigateRef.current(
                {
                    ...(locationServer ? { server: locationServer } : {}),
                    ...(locationSection ? { section: locationSection } : {}),
                },
                { replace: true },
            )
            return
        }
        if (typeof window !== "undefined" && typeof window.history?.replaceState === "function") {
            const url = new URL(window.location.href)
            if (url.searchParams.has("authError")) {
                url.searchParams.delete("authError")
                window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`)
            }
        }
    }, [hasActiveSession, resolvedAuthError, locationServer, locationSection])

    useEffect(() => {
        if (session.data) {
            hadSessionRef.current = true
            setHadSession(true)
        } else if (session.data === null) {
            clearCatalogCache()
            clearOverviewModeHints()
        }
    }, [session.data])

    // Returning after >= 60s re-verifies silently within the 5m read lease (pausing writes without unmounting),
    // and hides dashboard content behind verification once the 5m lease has expired
    useEffect(() => {
        if (typeof document === "undefined" || typeof window === "undefined") return
        let mounted = true
        const checkOnReturn = () => {
            const hiddenAt = hiddenAtRef.current
            if (hiddenAt === undefined || !hadSessionRef.current) return
            hiddenAtRef.current = undefined
            const now = Date.now()
            const sessionAge = updatedAtRef.current > 0 ? now - updatedAtRef.current : Infinity
            const hiddenFor = now - hiddenAt
            const leaseExpired =
                sessionAge >= SESSION_FRESH_MS ||
                (localExpiresAtRef.current !== undefined && now >= localExpiresAtRef.current)
            if (hiddenFor < TAB_RETURN_REVERIFY_MS && !leaseExpired) return
            const token = ++checkBaselineRef.current
            if (leaseExpired) {
                setRevalidatingTab(false)
                setHidingStaleReturn(true)
            } else {
                setHidingStaleReturn(false)
                setRevalidatingTab(true)
            }
            void session.refetch({ cancelRefetch: false }).finally(() => {
                if (mounted && checkBaselineRef.current === token) {
                    setRevalidatingTab(false)
                    setHidingStaleReturn(false)
                }
            })
        }
        const onVisibilityChange = () => {
            if (document.visibilityState === "hidden") hiddenAtRef.current ??= Date.now()
            else checkOnReturn()
        }
        document.addEventListener("visibilitychange", onVisibilityChange)
        window.addEventListener("focus", checkOnReturn)
        return () => {
            mounted = false
            document.removeEventListener("visibilitychange", onVisibilityChange)
            window.removeEventListener("focus", checkOnReturn)
        }
    }, [session.refetch])

    return (
        <div className="app">
            <AppHeader
                userName={activeSession?.user.name}
                userAvatar={activeSession?.user.avatar}
                checkingSession={session.isPending || verifyingReturn}
                onNavigateHome={navigate ? () => navigate({}) : undefined}
                signingOut={signingOut}
                onSignOut={async () => {
                    if (signingOutRef.current || signingOut) return
                    if (
                        hasTemporaryDraft() &&
                        !window.confirm(
                            "Signing out clears all drafts, including edits that could not be stored. Continue?",
                        )
                    )
                        return
                    signingOutRef.current = true
                    setSigningOut(true)
                    setLogoutError("")
                    try {
                        const response = await fetch("/api/session", { method: "DELETE" })
                        if (!response.ok) throw new Error()
                        clearAllDrafts()
                        clearCatalogCache()
                        clearOverviewModeHints()
                        if (client) clearLiveQueryCache(client)
                        window.location.replace("/")
                    } catch {
                        signingOutRef.current = false
                        setLogoutError("Sign-out failed. Try again")
                        setSigningOut(false)
                    }
                }}
            />
            <main className="app-main" ref={mainRef}>
                {logoutError && (
                    <p role="alert" className="notice error">
                        {logoutError}
                    </p>
                )}
                {session.isPending && <SessionVerifyingCard message="Checking your sign-in…" />}
                {!session.isPending && verifyingReturn && <SessionVerifyingCard message="Checking your sign-in…" />}
                {session.isError && !verifyingReturn && (
                    <div role="alert" className="notice error">
                        <span>Unable to refresh your sign-in. Check draft storage before leaving</span>
                        <button
                            type="button"
                            className="secondary"
                            disabled={session.isFetching}
                            onClick={() => void session.refetch({ cancelRefetch: false })}
                        >
                            Try again
                        </button>
                    </div>
                )}
                {session.data === null && !verifyingReturn && (
                    <>
                        {hadSession && (
                            <p className="notice status-banner" role="status">
                                Your sign-in expired. Sign in again before saving
                            </p>
                        )}
                        <SignIn
                            returnTo={dashboardHref(location ?? {})}
                            authError={navigate ? (resolvedAuthError ?? null) : resolvedAuthError}
                        />
                    </>
                )}
                {activeSession && (
                    <ManagedDashboard
                        session={activeSession}
                        client={client}
                        clientManaged
                        accessAvailable={!session.isError && !revalidatingTab}
                        refreshSession={() => void session.refetch({ cancelRefetch: false })}
                        refreshingSession={session.isFetching}
                        clientFactory={clientFactory}
                        catalogClock={catalogClock}
                        location={location}
                        navigate={navigate}
                        tiltHandled
                    />
                )}
            </main>
        </div>
    )
}
function AppHeader({
    userName,
    userAvatar,
    checkingSession = false,
    motionEnabled,
    onToggleMotion,
    signingOut = false,
    onSignOut,
    onNavigateHome,
}: {
    userName?: string | undefined
    userAvatar?: string | null | undefined
    checkingSession?: boolean | undefined
    motionEnabled?: boolean | undefined
    onToggleMotion?: (() => void) | undefined
    signingOut?: boolean
    onSignOut: () => void
    onNavigateHome?: (() => void) | undefined
}) {
    const brandContent = (
        <>
            <BrandMark size="sm" />
            <h1>
                Neon<span className="brand-flux">Flux</span>
            </h1>
        </>
    )
    return (
        <header className="header">
            {userName ? (
                <a
                    className="brand brand-link"
                    href="/"
                    onClick={(event) => {
                        if (
                            !onNavigateHome ||
                            event.defaultPrevented ||
                            event.button !== 0 ||
                            event.metaKey ||
                            event.ctrlKey ||
                            event.shiftKey ||
                            event.altKey
                        )
                            return
                        event.preventDefault()
                        onNavigateHome()
                    }}
                >
                    {brandContent}
                </a>
            ) : (
                <div className="brand">{brandContent}</div>
            )}
            <div className="header-actions">
                <MotionToggle
                    {...(motionEnabled !== undefined ? { enabled: motionEnabled } : {})}
                    {...(onToggleMotion ? { onToggle: onToggleMotion } : {})}
                />
                {userName ? (
                    <>
                        <span className="header-divider" aria-hidden="true" />
                        <div className="account">
                            <span className="account-identity">
                                <UserAvatar name={userName} avatar={userAvatar} />
                                <span className="account-name">{userName}</span>
                            </span>
                            <button
                                type="button"
                                className="account-signout"
                                data-busy={signingOut ? "true" : undefined}
                                disabled={signingOut}
                                onClick={onSignOut}
                            >
                                {signingOut && (
                                    <svg
                                        className="btn-spinner"
                                        viewBox="0 0 16 16"
                                        width="12"
                                        height="12"
                                        fill="none"
                                        aria-hidden="true"
                                    >
                                        <circle
                                            cx="8"
                                            cy="8"
                                            r="6"
                                            stroke="currentColor"
                                            strokeOpacity="0.25"
                                            strokeWidth="2"
                                        />
                                        <path
                                            d="M14 8a6 6 0 0 0-6-6"
                                            stroke="currentColor"
                                            strokeWidth="2"
                                            strokeLinecap="round"
                                        />
                                    </svg>
                                )}
                                {signingOut ? "Signing out…" : "Sign out"}
                            </button>
                        </div>
                    </>
                ) : checkingSession ? (
                    <>
                        <span className="header-divider" aria-hidden="true" />
                        <div className="account account-loading" aria-hidden="true">
                            <span className="account-identity">
                                <span className="account-monogram" />
                                <span className="skeleton-bar" style={{ width: 72 }} />
                            </span>
                            <span className="skeleton-bar" style={{ width: 54, height: 28, borderRadius: 7 }} />
                        </div>
                    </>
                ) : null}
            </div>
        </header>
    )
}
const CONNECTION_LABELS: Record<Exclude<ConnectionStatus, "live">, string> = {
    connecting: "Connecting…",
    reconnecting: "Reconnecting…",
    offline: "Offline",
    readonly: "Read only",
}
function ServerConnectionLine({ state }: { state: ConnectionStatus }) {
    return (
        <span
            className="server-sync-slot"
            data-state={state}
            aria-hidden={state === "live" || undefined}
            style={{ display: "inline-flex", alignItems: "center", minHeight: "24px" }}
        >
            {state !== "live" && (
                <span className={`server-sync is-${state}`}>
                    <svg className="server-sync-wave" viewBox="0 0 20 11" width="20" height="11" aria-hidden="true">
                        {state === "offline" ? (
                            <>
                                <path d="M2 5.5h4.5M13.5 5.5h4.5" />
                                <path d="M8.4 2.9l3.2 5.2M11.6 2.9l-3.2 5.2" />
                            </>
                        ) : state === "readonly" ? (
                            <>
                                <path d="M2 3.7h16" />
                                <path d="M2 7.3h16" />
                            </>
                        ) : (
                            <path d="M2.5 5.5h2.5M8.75 5.5h2.5M15 5.5h2.5" />
                        )}
                    </svg>
                    <span className="server-sync-label">{CONNECTION_LABELS[state]}</span>
                </span>
            )}
        </span>
    )
}
const memberFeatureNames: Record<DashboardMemberFeature, string> = {
    rolepicker: "Choose your roles",
    showcase: "Showcases",
    profile: "Your profile",
    voice: "Your voice room",
    private: "Private cases",
}
const memberFeatureSkeletons: Record<DashboardMemberFeature, SectionSkeletonVariant> = {
    rolepicker: "cards",
    showcase: "cards",
    private: "table",
    profile: "form",
    voice: "form",
}
function MemberFeatureView({
    feature,
    client,
    sessionToken,
    serverId,
    connected,
    connectionStatus,
    userId,
}: {
    feature: DashboardMemberFeature
    client: ConvexReactClient | undefined
    sessionToken: string
    serverId: string
    connected: boolean
    connectionStatus: ConnectionStatus
    userId: string
}) {
    const { component: View, failed, retry } = useMemberView(feature)
    if (View && client)
        return (
            <View
                key={`${userId}:${serverId}:${feature}`}
                client={client}
                sessionToken={sessionToken}
                serverId={serverId}
                connected={connected}
                connectionStatus={connectionStatus}
            />
        )
    if (failed)
        return (
            <section className="panel">
                <p className="notice error" role="alert">
                    <span>This member view could not be loaded. Check your connection</span>
                    <button type="button" className="secondary" onClick={retry}>
                        Try again
                    </button>
                </p>
            </section>
        )
    return (
        <SectionSkeleton variant={memberFeatureSkeletons[feature]} label={`Loading ${memberFeatureNames[feature]}…`} />
    )
}
export function ManagedDashboard({
    session,
    accessAvailable,
    client: providedClient,
    clientManaged = false,
    clientFactory,
    catalogClock,
    tiltHandled,
    ...props
}: {
    session: WebSession
    accessAvailable: boolean
    refreshSession: () => void
    refreshingSession: boolean
    client?: ConvexReactClient | undefined
    clientManaged?: boolean | undefined
    clientFactory?: ((url: string) => ConvexReactClient) | undefined
    catalogClock?: CatalogClock | undefined
    tiltHandled?: boolean | undefined
} & Navigation) {
    const ownedClient = useLiveClient(clientManaged ? undefined : session.convexUrl, clientFactory)
    const client = clientManaged ? providedClient : ownedClient
    const account = `${session.user.id}:${sessionIdentity(session.sessionToken)}`
    const latestAccountRef = useRef<string>(account)
    latestAccountRef.current = account
    const sessionTokenRef = useRef(session.sessionToken)
    sessionTokenRef.current = session.sessionToken
    const clientRef = useRef<ConvexReactClient | undefined>(client)
    if (client) clientRef.current = client
    useEffect(() => {
        if (clientManaged) return
        clearOtherCatalogCaches(sessionTokenRef.current)
        return () => {
            if (latestAccountRef.current !== account) {
                if (clientRef.current) clearLiveQueryCache(clientRef.current)
                clearCatalogCache()
                clearOverviewModeHints()
            }
        }
    }, [clientManaged, account])
    return (
        <ServerDashboard
            key={account}
            session={session}
            accessAvailable={accessAvailable}
            client={client}
            catalogClock={catalogClock}
            tiltHandled={tiltHandled}
            {...props}
        />
    )
}
// Sections that render no channel or role pickers skip fetching the catalog until a section needs it
const CATALOG_UNUSED_SECTIONS = new Set<SectionId>(["overview", "general", "private", "export", "presets"])

function revealForm(form: HTMLElement) {
    for (
        let ancestor = form.closest("details");
        ancestor;
        ancestor = ancestor.parentElement?.closest("details") ?? null
    )
        ancestor.open = true
    form.focus({ preventScroll: true })
    form.scrollIntoView?.({ block: "start" })
}

// Forms may arrive after both the section bundle and the initial subscription.
// Observe their arrival without subscribing to any other section or copying field values.
function SectionOutline({
    section,
    target,
    draft,
    openSection,
}: {
    section: SectionId
    target?: string | undefined
    draft?: string | undefined
    openSection: SectionProps["openSection"]
}) {
    const ref = useRef<HTMLDivElement>(null)
    const [links, setLinks] = useState<Array<{ id: string; title: string }>>([])
    useEffect(() => {
        const root = ref.current?.closest(".section-content")
        if (!root) return
        let pending = Boolean(target || draft)
        const update = () => {
            const forms = Array.from(root.querySelectorAll<HTMLElement>("section[data-draft-key]"))
            const next = forms
                .filter((form) => form.id)
                .map((form) => ({ id: form.id, title: form.getAttribute("aria-label")! }))
            setLinks((current) =>
                current.length === next.length &&
                current.every((link, index) => link.id === next[index]?.id && link.title === next[index]?.title)
                    ? current
                    : next,
            )
            if (!pending) return
            const match = forms.find((form) => (draft ? form.dataset.draftKey === draft : form.id === target))
            if (match) {
                pending = false
                revealForm(match)
            }
        }
        update()
        const observer = new window.MutationObserver((records) => {
            if (
                records.some((record) =>
                    [...record.addedNodes, ...record.removedNodes].some(
                        (node) =>
                            node instanceof HTMLElement &&
                            (node.hasAttribute("data-draft-key") || node.querySelector("[data-draft-key]")),
                    ),
                )
            )
                update()
        })
        observer.observe(root, { childList: true, subtree: true })
        return () => observer.disconnect()
    }, [target, draft])
    return (
        <div ref={ref} className="section-outline">
            {links.length >= 3 && (
                <details>
                    <summary>Jump to a form ({links.length})</summary>
                    <nav aria-label="Section outline">
                        {links.map(({ id, title }) => (
                            <a
                                key={id}
                                href={"#" + id}
                                onClick={(event) => {
                                    if (
                                        event.button !== 0 ||
                                        event.metaKey ||
                                        event.ctrlKey ||
                                        event.shiftKey ||
                                        event.altKey
                                    )
                                        return
                                    event.preventDefault()
                                    event.currentTarget.closest("details")!.open = false
                                    const form = document.getElementById(id)
                                    if (target === id && form) revealForm(form)
                                    else openSection(section, id)
                                }}
                            >
                                {title}
                            </a>
                        ))}
                    </nav>
                </details>
            )}
        </div>
    )
}

interface ActiveSectionViewProps {
    section: SectionId
    Section: ComponentType<SectionProps> | undefined
    sectionFailed: boolean
    retrySection: () => void
    sectionProps: SectionProps | undefined
    userId: string
    serverId: string
    connected: boolean
    draftResetKey: number
    draftTarget?: string | undefined
}

const ActiveSectionView = memo(function ActiveSectionView({
    section,
    Section,
    sectionFailed,
    retrySection,
    sectionProps,
    userId,
    serverId,
    connected,
    draftResetKey,
    draftTarget,
}: ActiveSectionViewProps) {
    const scope = useDraftScope()
    const stage =
        section !== "overview" ? (
            <header className="section-stage" data-group={sectionGroups[section].toLowerCase()}>
                <div className="section-stage-copy">
                    <span className="stage-eyebrow">{sectionGroups[section]}</span>
                    <p className="section-stage-title">{sectionNames[section]}</p>
                    <p className="section-stage-desc">{sectionDescriptions[section]}</p>
                </div>
                <div className="section-stage-art" aria-hidden="true">
                    {section === "logs" || section === "audit" ? (
                        <LiveObject name="logs-scroll" size={72} />
                    ) : section === "backup" || section === "export" ? (
                        <LiveObject name="data-database" size={72} />
                    ) : section === "structure" || section === "cleanup" ? (
                        <LiveObject name="toolbox" size={72} />
                    ) : (
                        <ArtEmblem src={SECTION_ART[section].src} motion={SECTION_ART[section].motion} size={72} />
                    )}
                </div>
            </header>
        ) : null

    let body: ReactNode
    if (Section && sectionProps) {
        body = (
            <EditingPresenceProvider
                client={sectionProps.client}
                sessionToken={sectionProps.sessionToken}
                serverId={sectionProps.serverId}
                section={section}
                currentUserId={sectionProps.userId}
                connected={connected}
            >
                <Section {...sectionProps} />
            </EditingPresenceProvider>
        )
    } else if (sectionFailed) {
        body = (
            <section className="panel">
                <p className="notice error" role="alert">
                    <span>This section could not be loaded. Check your connection</span>
                    <button type="button" className="secondary" onClick={retrySection}>
                        Try again
                    </button>
                </p>
            </section>
        )
    } else if (section === "overview") {
        body = <OverviewLoadingShell />
    } else {
        body = <SectionSkeleton variant={sectionSkeletonVariant(section)} label={`Loading ${sectionNames[section]}…`} />
    }

    return (
        <div className="section-content" key={`${userId}:${serverId}:${section}:${draftResetKey}`}>
            {stage}
            {section !== "overview" && section !== "presets" && sectionProps && (
                <SectionOutline
                    section={section}
                    target={scope?.target}
                    draft={draftTarget}
                    openSection={sectionProps.openSection}
                />
            )}
            {body}
        </div>
    )
})

export function ServerDashboard({
    session,
    accessAvailable,
    client,
    refreshSession,
    refreshingSession = false,
    catalogClock,
    tiltHandled = false,
    location,
    navigate,
}: {
    session: WebSession
    accessAvailable: boolean
    client?: ConvexReactClient | undefined
    refreshSession?: (() => void) | undefined
    refreshingSession?: boolean | undefined
    catalogClock?: CatalogClock | undefined
    tiltHandled?: boolean | undefined
} & Navigation) {
    // Without a router, such as in tests, the location lives in component state
    const [localLocation, setLocalLocation] = useState<DashboardLocation>({})
    const here = navigate ? (location ?? {}) : localLocation,
        go = navigate ?? setLocalLocation
    const multi = session.mode === "multi",
        memberServers = session.memberServers ?? []
    const [menuOpen, setMenuOpen] = useState(false),
        [sidebarCollapsed, setSidebarCollapsed] = useState(false),
        [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(
            () => new Set([groupOfSection(here.section ?? "overview") ?? "Basics"]),
        ),
        [paletteOpen, setPaletteOpen] = useState(false),
        shortcutLabel = useShortcutLabel(),
        [reviewOpen, setReviewOpen] = useState(false),
        [draftTarget, setDraftTarget] = useState<{ section: string; serverId: string; form: string }>(),
        [confirmDiscardAll, setConfirmDiscardAll] = useState(false),
        [draftResetKey, setDraftResetKey] = useState(0),
        [sectionQuery, setSectionQuery] = useState(""),
        searchId = useId(),
        draftsNoteId = useId()
    const railTipRef = useRef<RailTooltipHandle>(null)
    const sidebarCollapsedRef = useRef(sidebarCollapsed)
    sidebarCollapsedRef.current = sidebarCollapsed
    const showRailTip = useCallback((tip: RailTooltipState) => railTipRef.current?.show(tip), [])
    const hideRailTip = useCallback(() => railTipRef.current?.hide(), [])
    const clearRailTipNow = useCallback(() => railTipRef.current?.clearNow(), [])
    const connectionStatus = useConnectionStatus(client, accessAvailable)
    const writable = connectionStatus === "live"
    const isOffline = connectionStatus === "offline"
    const offlineBannerPresence = useAnimatedMount(isOffline, 220)
    const requested = here.server ?? ""
    const serverId = session.servers.some((server) => server.id === requested)
        ? requested
        : multi || requested
          ? ""
          : (session.servers[0]?.id ?? "")
    // A server the user only joined opens the member view, which renders no manager section
    const memberServerId = serverId
        ? ""
        : memberServers.some((server) => server.id === requested)
          ? requested
          : multi || requested
            ? ""
            : (memberServers[0]?.id ?? "")
    const section: SectionId = here.section ?? "overview"
    const memberServer = memberServerId ? memberServers.find((value) => value.id === memberServerId) : undefined
    const shownMemberFeature = memberServer
        ? section === "overview"
            ? memberServer.features[0]
            : memberServer.features.find((feature) => feature === section)
        : undefined
    const pendingSection =
        !serverId && !memberServerId && here.section && here.section !== "overview" ? here.section : undefined
    const canonical = useMemo<DashboardLocation | undefined>(() => {
        if (!navigate) return undefined
        const normalizedSection = here.section === "overview" ? undefined : here.section
        if (memberServer) {
            const target: DashboardLocation = {
                server: multi ? memberServerId : undefined,
                section: normalizedSection,
            }
            if (here.section !== target.section || here.server !== target.server) return target
            return undefined
        }
        if (!multi && serverId) {
            if (here.server === serverId || (!here.server && here.section === "overview")) {
                return { section: normalizedSection }
            }
            return undefined
        }
        return undefined
    }, [navigate, here.server, here.section, memberServer, multi, memberServerId, serverId])
    const canonicalNavigateRef = useRef(navigate)
    canonicalNavigateRef.current = navigate
    const canonicalServer = canonical?.server
    const canonicalSection = canonical?.section
    const hasCanonical = canonical !== undefined
    useEffect(() => {
        if (!hasCanonical || !canonicalNavigateRef.current) return
        canonicalNavigateRef.current(
            {
                ...(canonicalServer ? { server: canonicalServer } : {}),
                ...(canonicalSection ? { section: canonicalSection } : {}),
                ...(here.target ? { target: here.target } : {}),
            },
            { replace: true },
        )
    }, [hasCanonical, canonicalServer, canonicalSection, here.server, here.section, here.target])
    const catalogEnabled = accessAvailable && !CATALOG_UNUSED_SECTIONS.has(section)
    const {
        catalog,
        loading: catalogLoading,
        error: catalogError,
        refresh: refreshCatalog,
        busy: catalogBusy,
        refreshing: catalogRefreshing,
        refreshed: catalogRefreshed,
    } = useCatalog(client, session.sessionToken, serverId, catalogEnabled, catalogClock)
    const catalogRefresh = useMemo(
        () => ({ refresh: refreshCatalog, busy: catalogBusy, refreshing: catalogRefreshing }),
        [refreshCatalog, catalogBusy, catalogRefreshing],
    )
    // Coming back from the bot invitation reloads the server list once, and the open server's channels and roles once
    const markInvite = useInviteReturn(() => {
        refreshSession?.()
        refreshCatalog()
    })
    const forms = useDraftForms(session.user.id, serverId)
    const drafts = useMemo(() => new Set(forms.map((form) => form.section)), [forms])
    const draftBarPresence = useAnimatedMount(Boolean(serverId) && forms.length > 0, 220)
    const owner = session.user.id + ":" + serverId
    const previousDrafts = useRef<{ owner: string; forms: DraftForm[] }>({ owner, forms })
    if (forms.length || previousDrafts.current.owner !== owner) previousDrafts.current = { owner, forms }
    const shownForms = previousDrafts.current.forms
    useEffect(() => {
        setConfirmDiscardAll(false)
        setReviewOpen(false)
    }, [owner, section, forms.length === 0])
    useEffect(() => {
        setDraftTarget((current) =>
            current?.serverId === serverId && current.section === section ? current : undefined,
        )
    }, [serverId, section])
    const serverName = session.servers.find((value) => value.id === serverId)?.name ?? ""
    const draftScope = useMemo(
        () => ({ userId: session.user.id, serverId, serverName, section, target: here.target }),
        [session.user.id, serverId, serverName, section, here.target],
    )
    useEffect(() => {
        if (!serverId || section === "overview") return
        const key = recentTasksKey(session.user.id, serverId)
        const recent = readRecentTasks(session.user.id, serverId)
        try {
            window.sessionStorage.setItem(
                key,
                JSON.stringify([section, ...recent.filter((id) => id !== section)].slice(0, 4)),
            )
        } catch {}
    }, [section, session.user.id, serverId])
    const { component: Section, failed: sectionFailed, retry: retrySection } = useSection(section)
    const retrySectionRef = useRef(retrySection)
    retrySectionRef.current = retrySection
    const stableRetrySection = useCallback(() => retrySectionRef.current(), [])
    // A section chosen from the menu moves focus to the content, because the menu closes on small screens
    const layoutRef = useRef<HTMLDivElement>(null),
        content = useRef<HTMLDivElement>(null),
        draftBarRef = useRef<HTMLElement>(null),
        focusContent = useRef(false),
        skipMenuReturnFocusRef = useRef(false),
        menuTriggerRef = useRef<HTMLButtonElement>(null),
        drawerCloseRef = useRef<HTMLButtonElement>(null),
        drawerNavRef = useRef<HTMLElement>(null),
        wasMenuOpenRef = useRef(false),
        pendingFocusGroupRef = useRef<string | null>(null),
        prevSidebarCollapsedRef = useRef(sidebarCollapsed),
        sidebarAnimsRef = useRef<Animation[]>([])
    // The draft bar appears after an edit. Keep a focused control visible when it first appears.
    const hasDrafts = forms.length > 0
    useIsomorphicLayoutEffect(() => {
        const active = document.activeElement
        const bar = draftBarRef.current
        if (
            hasDrafts &&
            bar &&
            active instanceof HTMLElement &&
            content.current?.contains(active) &&
            active !== content.current &&
            active.getBoundingClientRect().bottom > bar.getBoundingClientRect().top
        )
            active.scrollIntoView?.({ block: "center" })
    }, [hasDrafts])
    const localTiltActive = Boolean(serverId) && !tiltHandled
    const documentMotionEnabled = useDocumentMotionEnabled(localTiltActive)
    useCardTilt(content, localTiltActive && documentMotionEnabled)
    const tour = useDashboardTour(session.user.id)
    const tourPresence = useAnimatedMount(tour.open, 240)
    const [tourSessionKey, setTourSessionKey] = useState(0)
    const [prevTourOpen, setPrevTourOpen] = useState(tour.open)
    if (tour.open !== prevTourOpen) {
        setPrevTourOpen(tour.open)
        if (tour.open) setTourSessionKey((value) => value + 1)
    }
    const initialSectionRef = useRef<SectionId>(here.section ?? "overview")
    // Restore persisted sidebar preferences before paint so SSR and client hydration stay identical without flash
    useIsomorphicLayoutEffect(() => {
        const collapsed = readSidebarCollapsed()
        if (typeof document !== "undefined") {
            document.documentElement.toggleAttribute("data-sidebar-collapsed", collapsed)
        }
        if (collapsed) {
            prevSidebarCollapsedRef.current = true
            sidebarCollapsedRef.current = true
            setSidebarCollapsed(true)
        }
        const storedGroups = readSidebarGroups(initialSectionRef.current)
        setOpenGroups((current) =>
            current.size === storedGroups.size && [...storedGroups].every((group) => current.has(group))
                ? current
                : storedGroups,
        )
    }, [])
    const activeGroup = groupOfSection(section)
    const prevActiveGroupRef = useRef(activeGroup)
    useEffect(() => {
        if (activeGroup === prevActiveGroupRef.current) return
        prevActiveGroupRef.current = activeGroup
        if (!activeGroup) return
        setOpenGroups((current) => {
            if (current.has(activeGroup)) return current
            const next = new Set(current)
            next.add(activeGroup)
            writeSidebarGroups(next)
            return next
        })
    }, [activeGroup])
    useEffect(() => {
        hideRailTip()
        if (focusContent.current) {
            focusContent.current = false
            content.current?.focus()
        }
    }, [section, hideRailTip])
    useEffect(() => {
        if (typeof document === "undefined") return
        if (menuOpen) {
            wasMenuOpenRef.current = true
            skipMenuReturnFocusRef.current = false
            const previousOverflow = document.body.style.overflow
            document.body.style.overflow = "hidden"
            drawerCloseRef.current?.focus({ preventScroll: true })
            const mobileQuery =
                typeof window !== "undefined" && typeof window.matchMedia === "function"
                    ? window.matchMedia("(max-width: 900px)")
                    : null
            const onMediaChange = (event: MediaQueryListEvent) => {
                const matches = typeof event.matches === "boolean" ? event.matches : Boolean(mobileQuery?.matches)
                if (!matches) setMenuOpen(false)
            }
            mobileQuery?.addEventListener("change", onMediaChange)
            return () => {
                document.body.style.overflow = previousOverflow
                mobileQuery?.removeEventListener("change", onMediaChange)
            }
        }
        if (wasMenuOpenRef.current) {
            wasMenuOpenRef.current = false
            if (skipMenuReturnFocusRef.current) {
                skipMenuReturnFocusRef.current = false
                if (focusContent.current) {
                    focusContent.current = false
                    content.current?.focus()
                }
            } else {
                menuTriggerRef.current?.focus({ preventScroll: true })
            }
        }
    }, [menuOpen])
    useEffect(() => {
        if (!menuOpen || paletteOpen || typeof window === "undefined") return
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Tab" || event.defaultPrevented) return
            const nav = drawerNavRef.current
            if (!nav) return
            const focusable = Array.from(nav.querySelectorAll<HTMLElement>(DRAWER_FOCUSABLE_SELECTOR)).filter(
                (element) => isVisibleInContainer(element, nav),
            )
            if (!focusable.length) return
            const first = focusable[0]!
            const last = focusable.at(-1)!
            const active = document.activeElement
            if (event.shiftKey) {
                if (active === first || !active || !nav.contains(active)) {
                    event.preventDefault()
                    last.focus()
                }
            } else if (active === last || !active || !nav.contains(active)) {
                event.preventDefault()
                first.focus()
            }
        }
        window.addEventListener("keydown", onKeyDown)
        return () => window.removeEventListener("keydown", onKeyDown)
    }, [menuOpen, paletteOpen])
    useEffect(() => {
        if (!sidebarCollapsed) hideRailTip()
    }, [sidebarCollapsed, hideRailTip])
    useIsomorphicLayoutEffect(() => {
        if (prevSidebarCollapsedRef.current === sidebarCollapsed) return
        prevSidebarCollapsedRef.current = sidebarCollapsed
        const layout = layoutRef.current
        if (!layout) return
        if (
            typeof window !== "undefined" &&
            typeof window.matchMedia === "function" &&
            window.matchMedia("(max-width: 900px)").matches
        ) {
            return
        }

        // Suppress simultaneous group accordion transitions during rail collapse/expand snap
        layout.dataset.railSnap = "1"
        let raf1 = 0
        let raf2 = 0
        if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
            raf1 = window.requestAnimationFrame(() => {
                raf1 = 0
                raf2 = window.requestAnimationFrame(() => {
                    raf2 = 0
                    delete layout.dataset.railSnap
                })
            })
        } else {
            delete layout.dataset.railSnap
        }

        for (const anim of sidebarAnimsRef.current) anim.cancel()
        sidebarAnimsRef.current = []

        if (canAnimateUi()) {
            const sign = sidebarCollapsed ? 1 : -1
            const easing = "cubic-bezier(0.22, 1, 0.36, 1)"
            const navEl = drawerNavRef.current
            const contentEl = content.current
            const draftBarEl = draftBarRef.current
            const nextAnims: Animation[] = []
            if (navEl && typeof navEl.animate === "function") {
                nextAnims.push(
                    navEl.animate(
                        [
                            { transform: `translate3d(${sign * 10}px, 0, 0)`, opacity: 0.72 },
                            { transform: "translate3d(0, 0, 0)", opacity: 1 },
                        ],
                        { duration: 220, easing },
                    ),
                )
            }
            if (contentEl && typeof contentEl.animate === "function") {
                nextAnims.push(
                    contentEl.animate(
                        [{ transform: `translate3d(${sign * 16}px, 0, 0)` }, { transform: "translate3d(0, 0, 0)" }],
                        { duration: 220, easing },
                    ),
                )
            }
            if (draftBarEl && typeof draftBarEl.animate === "function") {
                nextAnims.push(
                    draftBarEl.animate(
                        [{ transform: `translate3d(${sign * 16}px, 0, 0)` }, { transform: "translate3d(0, 0, 0)" }],
                        { duration: 220, easing, composite: "add" },
                    ),
                )
            }
            sidebarAnimsRef.current = nextAnims
        }

        return () => {
            if (raf1) window.cancelAnimationFrame(raf1)
            if (raf2) window.cancelAnimationFrame(raf2)
            delete layout.dataset.railSnap
            for (const anim of sidebarAnimsRef.current) anim.cancel()
            sidebarAnimsRef.current = []
        }
    }, [sidebarCollapsed])
    useEffect(() => {
        if (sidebarCollapsed || !pendingFocusGroupRef.current) return
        const group = pendingFocusGroupRef.current
        pendingFocusGroupRef.current = null
        const groupKey = group.toLowerCase()
        const button = drawerNavRef.current?.querySelector<HTMLElement>(`button[aria-controls="nav-group-${groupKey}"]`)
        button?.focus({ preventScroll: true })
        if (typeof button?.scrollIntoView === "function") {
            button.scrollIntoView({ block: "nearest" })
        }
    }, [sidebarCollapsed, openGroups])
    const lastScrolledSectionRef = useRef<SectionId | null>(null)
    useEffect(() => {
        if (lastScrolledSectionRef.current === section) return
        if (activeGroup && !openGroups.has(activeGroup)) return
        lastScrolledSectionRef.current = section
        const activeLink = drawerNavRef.current?.querySelector<HTMLElement>('a[aria-current="page"]')
        if (typeof activeLink?.scrollIntoView === "function") {
            activeLink.scrollIntoView({ block: "nearest" })
        }
    }, [section, activeGroup, openGroups])
    // Global Cmd+K / Ctrl+K and / shortcuts open the command palette whenever a server or switcher is available
    const paletteAvailable = Boolean(serverId || (multi && (session.servers.length > 0 || memberServers.length > 0)))
    useEffect(() => {
        if (!paletteAvailable || typeof window === "undefined") return
        const onKeyDown = (event: KeyboardEvent) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
                event.preventDefault()
                setPaletteOpen((open) => !open)
            } else if (
                event.key === "/" &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.altKey &&
                !event.defaultPrevented &&
                !paletteOpen &&
                !isEditableTarget(event.target)
            ) {
                event.preventDefault()
                setPaletteOpen(true)
            } else if (event.key === "Escape" && menuOpen && !paletteOpen && !event.defaultPrevented) {
                setMenuOpen(false)
            }
        }
        window.addEventListener("keydown", onKeyDown)
        return () => window.removeEventListener("keydown", onKeyDown)
    }, [paletteAvailable, menuOpen, paletteOpen])

    const toggleSidebar = useCallback(() => {
        const next = !sidebarCollapsedRef.current
        sidebarCollapsedRef.current = next
        setSidebarCollapsed(next)
        if (typeof document !== "undefined") {
            document.documentElement.toggleAttribute("data-sidebar-collapsed", next)
        }
        if (next) {
            pendingFocusGroupRef.current = null
            setSectionQuery("")
        }
        try {
            window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? "1" : "0")
        } catch {}
    }, [])

    const toggleSidebarGroup = useCallback((group: string) => {
        setOpenGroups((current) => {
            const next = new Set(current)
            if (next.has(group)) next.delete(group)
            else next.add(group)
            writeSidebarGroups(next)
            return next
        })
    }, [])

    const place = useCallback(
        (id: SectionId) => ({
            server: multi ? serverId : undefined,
            section: id === "overview" ? undefined : id,
        }),
        [multi, serverId],
    )
    const sectionHref = useCallback((id: SectionId) => dashboardHref(place(id)), [place])
    const expandSidebarToGroup = useCallback(
        (group: string) => {
            clearRailTipNow()
            pendingFocusGroupRef.current = group
            sidebarCollapsedRef.current = false
            setSidebarCollapsed(false)
            if (typeof document !== "undefined") {
                document.documentElement.toggleAttribute("data-sidebar-collapsed", false)
            }
            try {
                window.localStorage.setItem(SIDEBAR_STORAGE_KEY, "0")
            } catch {}
            setOpenGroups((current) => {
                if (current.has(group)) return current
                const next = new Set(current)
                next.add(group)
                writeSidebarGroups(next)
                return next
            })
        },
        [clearRailTipNow],
    )
    const sectionRef = useRef(section)
    sectionRef.current = section
    const openSection = useCallback(
        (id: SectionId, target?: string) => {
            setDraftTarget(undefined)
            clearRailTipNow()
            const targetGroup = groupOfSection(id)
            if (targetGroup) {
                prevActiveGroupRef.current = targetGroup
                setOpenGroups((current) => {
                    if (current.has(targetGroup)) return current
                    const next = new Set(current)
                    next.add(targetGroup)
                    writeSidebarGroups(next)
                    return next
                })
            }
            if (id !== sectionRef.current || target) {
                if (wasMenuOpenRef.current) skipMenuReturnFocusRef.current = true
                focusContent.current = !target
            }
            setMenuOpen(false)
            go(target ? { ...place(id), target } : place(id))
        },
        [clearRailTipNow, go, place],
    )
    const selectServer = useCallback(
        (id: string) => {
            setMenuOpen(false)
            setSectionQuery("")
            const destination =
                pendingSection ?? ((serverId || memberServerId) && section !== "overview" ? section : undefined)
            go(
                destination
                    ? { server: id, section: destination, ...(here.target ? { target: here.target } : {}) }
                    : { server: id },
            )
        },
        [go, serverId, memberServerId, section, here.target, pendingSection],
    )
    const closePalette = useCallback(() => setPaletteOpen(false), [])
    const sectionProps = useMemo<SectionProps | undefined>(
        () =>
            client
                ? {
                      section,
                      client,
                      sessionToken: session.sessionToken,
                      turnstileSiteConfigured: session.turnstileSiteConfigured === true,
                      serverId,
                      userId: session.user.id,
                      connected: writable,
                      connectionStatus,
                      catalog,
                      catalogLoading,
                      catalogError,
                      refreshCatalog,
                      multi,
                      sectionHref,
                      openSection,
                  }
                : undefined,
        [
            section,
            client,
            session.sessionToken,
            session.turnstileSiteConfigured,
            serverId,
            session.user.id,
            writable,
            connectionStatus,
            catalog,
            catalogLoading,
            catalogError,
            refreshCatalog,
            multi,
            sectionHref,
            openSection,
        ],
    )
    const invite = multi ? session.inviteUrl : undefined
    const commandPalette = (
        <CommandPalette
            open={paletteOpen}
            onClose={closePalette}
            currentSection={serverId ? section : undefined}
            currentServerId={serverId || memberServerId || undefined}
            drafts={drafts}
            multi={multi}
            servers={session.servers}
            memberServers={memberServers}
            onSelectSection={openSection}
            onSelectServer={selectServer}
        />
    )
    if (!session.servers.length && !memberServers.length)
        return (
            <section className="panel status-card no-access-card">
                <div className="status-card-emblem">
                    <BrandMark size="lg" />
                </div>
                <p className="eyebrow">Server access</p>
                <h2>No manageable servers</h2>
                {invite ? (
                    <>
                        <p className="status-card-copy">
                            Add NeonFlux to a server you manage to configure it here. It will appear automatically when
                            you return
                        </p>
                        <div className="status-card-actions">
                            <a
                                className="button button-primary"
                                href={invite}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={markInvite}
                            >
                                Add NeonFlux to a server
                            </a>
                        </div>
                    </>
                ) : (
                    <p className="status-card-copy">
                        You need Manage community permission in a server with NeonFlux to edit its settings
                    </p>
                )}
            </section>
        )
    if (memberServer) {
        const server = memberServer
        // The member view offers only the server's member features: the role picker, showcases, profiles, the voice room page and private cases, which the backend opens after a live check.
        // Keep explicit member links stable when feature availability changes
        const shown = shownMemberFeature
        const memberPlace = (id: SectionId) => ({
            server: multi ? memberServerId : undefined,
            section: id,
        })
        const memberHref = (id: SectionId) => dashboardHref(memberPlace(id)),
            openMember = (id: SectionId) => go(memberPlace(id))
        return (
            <>
                <div className="content">
                    <div className="server-header">
                        <div className="server-identity">
                            <ServerIcon server={server} />
                            <div className="server-title">
                                <p className="eyebrow">{shown ? memberFeatureNames[shown] : "Member features"}</p>
                                <h2>{server.name}</h2>
                                <ServerConnectionLine state={connectionStatus} />
                            </div>
                        </div>
                        {multi && (
                            <div className="server-toolbar-actions">
                                <button
                                    type="button"
                                    className="search-trigger"
                                    aria-label="Open command palette"
                                    onClick={() => setPaletteOpen(true)}
                                >
                                    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                                        <circle cx="11" cy="11" r="7" />
                                        <path d="M20 20l-3.5-3.5" />
                                    </svg>
                                    <span className="search-trigger-label">Search</span>
                                    <kbd className="search-trigger-key">{shortcutLabel}</kbd>
                                </button>
                                <div className="server-switch">
                                    <button
                                        type="button"
                                        className="ghost-action"
                                        onClick={() => go(section === "overview" ? {} : { section })}
                                    >
                                        Switch server
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                    {offlineBannerPresence.mounted && (
                        <div
                            className="notice-collapse"
                            data-state={offlineBannerPresence.state}
                            aria-hidden={offlineBannerPresence.isClosing || undefined}
                            inert={offlineBannerPresence.isClosing ? true : undefined}
                            onTransitionEnd={offlineBannerPresence.onTransitionEnd}
                        >
                            <div className="notice-collapse-inner">
                                <p className="notice" role="status">
                                    Offline. Reconnecting to NeonFlux…
                                </p>
                            </div>
                        </div>
                    )}
                    {!shown && (
                        <p className="notice" role="status">
                            {sectionNames[section]} is unavailable on this server with the current access.{" "}
                            {server.features.length
                                ? "Choose an available member feature below"
                                : "No member features are available"}
                        </p>
                    )}
                    {(server.features.length > 1 || (!shown && server.features.length > 0)) && (
                        <nav className="inline-field member-nav" aria-label="Member features">
                            {server.features.map((id) => (
                                <a
                                    key={id}
                                    {...sectionLink(id, memberHref, openMember)}
                                    aria-current={id === shown ? "page" : undefined}
                                >
                                    {memberFeatureNames[id]}
                                </a>
                            ))}
                        </nav>
                    )}
                    {shown && (
                        <MemberFeatureView
                            key={memberServerId + ":" + shown}
                            feature={shown}
                            client={client}
                            sessionToken={session.sessionToken}
                            serverId={memberServerId}
                            connected={writable}
                            connectionStatus={connectionStatus}
                            userId={session.user.id}
                        />
                    )}
                </div>
                {commandPalette}
            </>
        )
    }
    if (!serverId)
        return (
            <>
                {requested && (
                    <p className="notice" role="status">
                        The server in this link is not available to you. You need Manage community permission in it, and
                        NeonFlux must be in it
                    </p>
                )}
                <ServerPicker
                    servers={session.servers}
                    memberServers={memberServers}
                    section={pendingSection}
                    target={here.target}
                    inviteUrl={invite}
                    onInvite={markInvite}
                    onCheckServers={refreshSession}
                    checking={refreshingSession}
                    onSelect={selectServer}
                />
                {commandPalette}
            </>
        )
    const server = session.servers.find((value) => value.id === serverId)!
    const link = (id: SectionId, name: string, group?: string, target?: string) => (
        <SidebarNavLink
            key={id}
            id={id}
            name={name}
            groupKey={group?.toLowerCase()}
            href={sectionHref(id) + (target ? "#" + target : "")}
            isCurrent={section === id}
            hasDraft={drafts.has(id)}
            collapsedRef={sidebarCollapsedRef}
            onOpen={target ? () => openSection(id, target) : openSection}
            onShowTip={showRailTip}
            onHideTip={hideRailTip}
            onClearTip={clearRailTipNow}
        />
    )
    // While the search field has text, matching sections replace the groups. The matches are the same links
    const activeSearch = !(sidebarCollapsed && !menuOpen) && Boolean(sectionQuery.trim())
    const found = activeSearch ? searchSections(sectionQuery) : undefined
    const temporary = shownForms.some((form) => form.temporary)
    const draftCount = shownForms.length
    const reviewDraft = (entry: DraftForm) => {
        if (!isSectionId(entry.section)) return
        setReviewOpen(false)
        setConfirmDiscardAll(false)
        const match = Array.from(content.current?.querySelectorAll<HTMLElement>("[data-draft-key]") ?? []).find(
            (form) => form.dataset.draftKey === entry.form,
        )
        if (entry.section === section && match) {
            revealForm(match)
            return
        }
        openSection(entry.section)
        if (entry.section !== "messages" && entry.section !== "structure") focusContent.current = false
        setDraftTarget({ serverId, section: entry.section, form: entry.form })
    }

    return (
        <CatalogRefreshProvider value={catalogRefresh}>
            <div ref={layoutRef} className={`layout${sidebarCollapsed ? " sidebar-collapsed" : ""}`}>
                <div
                    className={menuOpen ? "drawer-backdrop is-open" : "drawer-backdrop"}
                    aria-hidden="true"
                    onClick={() => setMenuOpen(false)}
                />
                <aside className={`sidebar${menuOpen ? " drawer-open" : ""}`} onScroll={hideRailTip}>
                    <div className="sidebar-controls">
                        <button
                            ref={menuTriggerRef}
                            type="button"
                            className="section-menu secondary"
                            aria-expanded={menuOpen}
                            aria-controls="configuration-navigation"
                            onClick={() => setMenuOpen((value) => !value)}
                        >
                            <span>{sectionNames[section]}</span>
                            <span className="section-menu-hint">Sections</span>
                        </button>
                        <span className="sidebar-rail-title">Sections</span>
                        <button
                            type="button"
                            className="sidebar-collapse"
                            aria-expanded={!sidebarCollapsed}
                            aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
                            title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
                            onClick={toggleSidebar}
                        >
                            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                                <rect x="3" y="4" width="18" height="16" rx="2.5" />
                                <path d="M9 4v16" />
                                <path className="sidebar-collapse-chevron" d="M15.5 9.5L13 12l2.5 2.5" />
                            </svg>
                        </button>
                    </div>
                    <nav
                        ref={drawerNavRef}
                        id="configuration-navigation"
                        className={menuOpen ? "menu-open" : ""}
                        aria-label="Configuration sections"
                    >
                        <div className="drawer-header">
                            <span className="drawer-title">Sections</span>
                            <button
                                ref={drawerCloseRef}
                                type="button"
                                className="secondary drawer-close"
                                aria-label="Close sections menu"
                                onClick={() => setMenuOpen(false)}
                            >
                                Close
                            </button>
                        </div>
                        <div className="section-search">
                            <label className="visually-hidden" htmlFor={`${searchId}-search`}>
                                Find a section
                            </label>
                            <input
                                id={`${searchId}-search`}
                                type="search"
                                autoComplete="off"
                                value={sectionQuery}
                                placeholder="Filter sections…"
                                onChange={(event) => setSectionQuery(event.target.value)}
                                onKeyDown={(event) => {
                                    if (event.key === "Escape") {
                                        if (sectionQuery) {
                                            event.preventDefault()
                                            event.stopPropagation()
                                            event.nativeEvent.stopPropagation()
                                            setSectionQuery("")
                                        }
                                    } else if (event.key === "Enter" && found?.[0])
                                        openSection(found[0], taskTarget(found[0], sectionQuery))
                                }}
                            />
                            <p className="visually-hidden" role="status">
                                {found
                                    ? `${found.length} ${found.length === 1 ? "section matches" : "sections match"}`
                                    : ""}
                            </p>
                        </div>
                        <div className="nav-mode-stage" key={found ? "search" : "groups"}>
                            {found ? (
                                <div className="nav-group">
                                    {found.map((id) =>
                                        link(id, sectionNames[id], groupOfSection(id), taskTarget(id, sectionQuery)),
                                    )}
                                    {!found.length && <p className="muted nav-empty">No section matches</p>}
                                </div>
                            ) : (
                                <>
                                    <div className="nav-group nav-group-overview">{link("overview", "Overview")}</div>
                                    {navigation.map(([group, items]) => {
                                        const isOpen = openGroups.has(group)
                                        const showItems = isOpen || (sidebarCollapsed && !menuOpen)
                                        const groupHasDraft = items.some(([id]) => drafts.has(id))
                                        const groupContainsCurrent = items.some(([id]) => id === section)
                                        const groupKey = group.toLowerCase()
                                        const itemsId = `nav-group-${groupKey}`
                                        return (
                                            <div
                                                className={`nav-group${groupContainsCurrent ? " has-active" : ""}`}
                                                data-group={groupKey}
                                                key={group}
                                            >
                                                {sidebarCollapsed && !menuOpen && (
                                                    <button
                                                        type="button"
                                                        className="nav-rail-cat"
                                                        aria-label={`Expand ${group} section`}
                                                        onClick={() => expandSidebarToGroup(group)}
                                                    >
                                                        {RAIL_GROUP_LABELS[group] ?? group}
                                                    </button>
                                                )}
                                                <button
                                                    type="button"
                                                    className={`nav-group-toggle${groupContainsCurrent ? " is-active-group" : ""}`}
                                                    aria-expanded={isOpen}
                                                    aria-controls={itemsId}
                                                    onClick={() => toggleSidebarGroup(group)}
                                                >
                                                    <span className="nav-ring" aria-hidden="true" />
                                                    <span className="nav-heading">{group}</span>
                                                    {!isOpen && groupHasDraft && (
                                                        <>
                                                            <span className="nav-group-draft" aria-hidden="true" />
                                                            <span className="visually-hidden">, unsaved drafts</span>
                                                        </>
                                                    )}
                                                    <span className="nav-group-chevron" aria-hidden="true">
                                                        <svg className="icon" viewBox="0 0 24 24">
                                                            <path d="M9 6l6 6-6 6" />
                                                        </svg>
                                                    </span>
                                                </button>
                                                <div
                                                    id={itemsId}
                                                    className={
                                                        showItems ? "nav-group-collapse is-open" : "nav-group-collapse"
                                                    }
                                                    aria-hidden={!showItems}
                                                    inert={!showItems ? true : undefined}
                                                >
                                                    <div className="nav-group-items">
                                                        {groupContainsCurrent && (
                                                            <span className="nav-rail-signal" aria-hidden="true" />
                                                        )}
                                                        {items.map(([id, name]) => link(id, name, group))}
                                                    </div>
                                                </div>
                                            </div>
                                        )
                                    })}
                                </>
                            )}
                        </div>
                    </nav>
                </aside>
                <div
                    className={`content${drafts.size > 0 ? " has-draft-bar" : ""}`}
                    ref={content}
                    tabIndex={-1}
                    inert={menuOpen ? true : undefined}
                >
                    <div className="server-header">
                        <div className="server-identity">
                            <ServerIcon server={server} />
                            <div className="server-title">
                                <h2>{server.name}</h2>
                                <ServerConnectionLine state={connectionStatus} />
                            </div>
                        </div>
                        <div className="server-toolbar-actions">
                            <button
                                type="button"
                                className="search-trigger"
                                aria-label="Open command palette"
                                onClick={() => setPaletteOpen(true)}
                            >
                                <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                                    <circle cx="11" cy="11" r="7" />
                                    <path d="M20 20l-3.5-3.5" />
                                </svg>
                                <span className="search-trigger-label">Search</span>
                                <kbd className="search-trigger-key">{shortcutLabel}</kbd>
                            </button>
                            <button type="button" className="ghost-action" onClick={tour.start}>
                                Dashboard tour
                            </button>
                            {multi && (
                                <div className="server-switch">
                                    <button
                                        type="button"
                                        className="ghost-action"
                                        aria-describedby={drafts.size > 0 ? draftsNoteId : undefined}
                                        onClick={() => {
                                            setMenuOpen(false)
                                            go(
                                                section === "overview"
                                                    ? {}
                                                    : { section, ...(here.target ? { target: here.target } : {}) },
                                            )
                                        }}
                                    >
                                        Switch server
                                    </button>
                                    {drafts.size > 0 && (
                                        <span id={draftsNoteId} className="visually-hidden">
                                            {forms.length} unsaved {forms.length === 1 ? "change" : "changes"}.{" "}
                                            {temporary
                                                ? "Some edits cannot be stored"
                                                : "Stored in this tab until sign-out, subject to storage limits"}
                                        </span>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                    {catalogError && (
                        <p className="notice error" role="alert">
                            <span>
                                {catalog
                                    ? "Could not refresh channels and roles. Showing earlier lists, or enter an ID manually"
                                    : "Could not load channels and roles. Existing selections are kept, or enter an ID manually"}
                            </span>
                            <button type="button" className="secondary" disabled={catalogBusy} onClick={refreshCatalog}>
                                {catalogRefreshing ? "Retrying…" : "Retry choices"}
                            </button>
                        </p>
                    )}
                    <p className="visually-hidden" role="status">
                        {catalogRefreshed ? "Channel and role lists refreshed" : ""}
                    </p>
                    {offlineBannerPresence.mounted && (
                        <div
                            className="notice-collapse"
                            data-state={offlineBannerPresence.state}
                            aria-hidden={offlineBannerPresence.isClosing || undefined}
                            inert={offlineBannerPresence.isClosing ? true : undefined}
                            onTransitionEnd={offlineBannerPresence.onTransitionEnd}
                        >
                            <div className="notice-collapse-inner">
                                <p className="notice" role="status">
                                    {drafts.size > 0
                                        ? "Offline. Review unsaved changes before leaving. Saving will return when the live connection returns"
                                        : "Offline. Reconnecting to NeonFlux… Saving is paused until the live connection returns"}
                                </p>
                            </div>
                        </div>
                    )}
                    {tourPresence.mounted && (
                        <div
                            className="tour-collapse"
                            data-state={tourPresence.state}
                            aria-hidden={tourPresence.isClosing || undefined}
                            inert={tourPresence.isClosing ? true : undefined}
                            onTransitionEnd={tourPresence.onTransitionEnd}
                        >
                            <div className="tour-collapse-inner">
                                <DashboardTour
                                    key={tourSessionKey}
                                    onClose={() => {
                                        tour.close()
                                        content.current?.focus({ preventScroll: true })
                                    }}
                                />
                            </div>
                        </div>
                    )}
                    <DraftScopeProvider value={draftScope}>
                        <ActiveSectionView
                            section={section}
                            Section={Section}
                            sectionFailed={sectionFailed}
                            retrySection={stableRetrySection}
                            sectionProps={sectionProps}
                            userId={session.user.id}
                            serverId={serverId}
                            connected={writable}
                            draftResetKey={draftResetKey}
                            draftTarget={
                                draftTarget?.serverId === serverId && draftTarget.section === section
                                    ? draftTarget.form
                                    : undefined
                            }
                        />
                    </DraftScopeProvider>
                </div>
            </div>
            <SidebarRailTooltip ref={railTipRef} active={Boolean(serverId && sidebarCollapsed)} />
            {draftBarPresence.mounted && draftCount > 0 && (
                <aside
                    ref={draftBarRef}
                    className="floating-draft-bar"
                    aria-label="Unsaved drafts"
                    onKeyDown={(event) => {
                        if (event.key === "Escape" && reviewOpen) {
                            event.preventDefault()
                            setReviewOpen(false)
                            setConfirmDiscardAll(false)
                            event.currentTarget.querySelector("button")?.focus()
                        }
                    }}
                    data-state={draftBarPresence.state}
                    aria-hidden={draftBarPresence.isClosing || undefined}
                    inert={draftBarPresence.isClosing || menuOpen || paletteOpen ? true : undefined}
                    onTransitionEnd={draftBarPresence.onTransitionEnd}
                >
                    <button
                        className="secondary draft-review-toggle"
                        type="button"
                        aria-expanded={reviewOpen}
                        onClick={() => {
                            setReviewOpen(!reviewOpen)
                            setConfirmDiscardAll(false)
                        }}
                    >
                        <span className="floating-draft-mark" aria-hidden="true" />
                        {reviewOpen
                            ? "Close review"
                            : draftCount === 1
                              ? "Review 1 change"
                              : "Review " + draftCount + " changes"}
                    </button>
                    <span className="draft-storage" role="status">
                        {temporary
                            ? "Some edits will be lost on leaving"
                            : shownForms.some((entry) => entry.status === "Save failed")
                              ? "Save failed · Review changes"
                              : "Stored in this tab"}
                    </span>
                    {reviewOpen && (
                        <>
                            <div className="draft-review">
                                <strong>{server.name}</strong>
                                <p className="muted">
                                    Save each form separately. This tab keeps up to 50 drafts until sign-out
                                </p>
                                {Array.from(new Set(shownForms.map((entry) => entry.section))).map(
                                    (id) =>
                                        isSectionId(id) && (
                                            <div key={id}>
                                                <h3>{sectionNames[id]}</h3>
                                                {shownForms
                                                    .filter((entry) => entry.section === id)
                                                    .map((entry, index) => (
                                                        <button
                                                            type="button"
                                                            key={entry.form}
                                                            className="secondary"
                                                            onClick={() => reviewDraft(entry)}
                                                        >
                                                            <span>{entry.title || "Form " + (index + 1)}</span>
                                                            {entry.toggles?.map((change) => (
                                                                <small key={change}>{change}</small>
                                                            ))}
                                                            {entry.status && <strong>{entry.status}</strong>}
                                                            {entry.temporary && (
                                                                <strong>
                                                                    Only available while this form stays open
                                                                </strong>
                                                            )}
                                                        </button>
                                                    ))}
                                            </div>
                                        ),
                                )}
                            </div>
                            <div className="floating-draft-actions">
                                <div
                                    key={confirmDiscardAll ? "confirm" : "idle"}
                                    className="floating-draft-action-group"
                                >
                                    {confirmDiscardAll ? (
                                        <>
                                            <button
                                                type="button"
                                                className="danger-button"
                                                onClick={() => {
                                                    clearServerDrafts(session.user.id, serverId)
                                                    setConfirmDiscardAll(false)
                                                    setDraftResetKey((value) => value + 1)
                                                }}
                                            >
                                                Confirm discard all
                                            </button>
                                            <button
                                                type="button"
                                                className="secondary"
                                                onClick={() => setConfirmDiscardAll(false)}
                                            >
                                                Cancel
                                            </button>
                                        </>
                                    ) : (
                                        <button
                                            type="button"
                                            className="secondary"
                                            onClick={() => setConfirmDiscardAll(true)}
                                        >
                                            Discard all drafts
                                        </button>
                                    )}
                                </div>
                            </div>
                        </>
                    )}
                </aside>
            )}
            {commandPalette}
        </CatalogRefreshProvider>
    )
}
