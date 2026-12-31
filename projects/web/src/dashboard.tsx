import type { ConvexReactClient } from "convex/react"
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { ComponentType, ReactNode, RefObject } from "react"
import type { DashboardMemberFeature } from "@neonflux/backend/dashboard-contracts"
import { AreaPage } from "./area-page"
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
import { dashboardApi, sessionIdentity, type WebSession } from "./dashboard-api"
import {
    areas,
    dashboardHref,
    dashboardSearch,
    isAreaId,
    isSectionId,
    isServerId,
    parseAuthError,
    placeOf,
    readRecentTasks,
    recentTasksKey,
    RECENT_TASKS_PREFIX,
    type AreaId,
    type AuthError,
    type DashboardLocation,
} from "./dashboard-location"
import { sectionNames, useMemberView, useSection } from "./dashboard-sections"
import type { SectionId, SectionProps } from "./dashboard-sections"
import {
    DraftScopeProvider,
    MemberDraftScopeProvider,
    clearAllDrafts,
    clearServerDrafts,
    hasAnyDraft,
    useDraftForms,
    useDraftScope,
    type DraftForm,
} from "./drafts"
import { EditingPresenceProvider } from "./editing-presence"
import { useConnectionStatus, useLiveClient, type ConnectionStatus } from "./live-client"
import { clearLiveQueryCache, retryFailedQueries, useLiveQuery } from "./live-query"
import { LoadAgainContext } from "./load-problem"
import { MemberSearchProvider } from "./member-search"
import { NeonFluxMascot, useAnimatedMount } from "./neonflux-art"
import { giveUpSaves, SaveBar, SaveBarProvider, savesEnd } from "./save-bar"
import { SectionSkeleton } from "./section-skeleton"
import {
    SessionProvider,
    SignIn,
    signOutAddress,
    useSession,
    useSessionBootstrap,
    type SessionBootstrap,
} from "./session"
import { SignInCoverContext } from "./sign-in-cover"
import { NamesContext, PowerSlotContext, reveal } from "./settings-form"
import { ServerPicker } from "./server-picker"
import {
    AccountContext,
    AreaNav,
    FeatureArt,
    FeatureHead,
    FeatureNav,
    OwnPagesContext,
    placeLink,
    TabStrip,
    TopBar,
    type Account,
    type OwnPages,
} from "./shell"

const OVERVIEW_MODE_PREFIX = "neonflux.overview.mode:"
const SESSION_FRESH_MS = 5 * 60 * 1000
const TAB_RETURN_REVERIFY_MS = 60 * 1000
/** How long signing out waits for saves on their way before it asks */
const SIGN_OUT_WAIT_MS = 5000
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect

export {
    dashboardHref,
    dashboardSearch,
    isAreaId,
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
function SessionVerifyingCard() {
    return (
        <section className="lobby-card" aria-busy="true">
            <NeonFluxMascot size="compact" />
            <p role="status">Checking your sign-in…</p>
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
        [hidingStaleReturn, setHidingStaleReturn] = useState(false),
        // The sign-in that was found too old although no event told of a return
        [foundStale, setFoundStale] = useState(0)
    const hadSessionRef = useRef(Boolean(session.data))
    const signingOutRef = useRef(false)
    const hiddenAtRef = useRef<number | undefined>(undefined)
    const checkBaselineRef = useRef(0)
    const updatedAtRef = useRef(0)
    const localExpiresAtRef = useRef<number | undefined>(undefined)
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
    const activeSession = session.data ?? undefined
    // Nobody sees or uses the page until the check answered. It stays as it was below, so what was typed and the scroll position are kept
    const slept = staleSession && foundStale === session.dataUpdatedAt,
        covered = verifyingReturn || slept || (session.isError && staleSession),
        page = useRef<HTMLDivElement>(null)
    // A computer that slept with the tab open ran no timers and tells nobody, so the time itself is looked at
    useEffect(() => {
        const timer = setInterval(() => {
            if (Date.now() - updatedAtRef.current > SESSION_FRESH_MS) setFoundStale(updatedAtRef.current)
        }, 1000)
        return () => clearInterval(timer)
    }, [])
    useEffect(() => {
        if (slept && document.visibilityState !== "hidden") void session.refetch({ cancelRefetch: false })
    }, [slept])
    useIsomorphicLayoutEffect(() => {
        if (!covered) return
        const focused = document.activeElement as HTMLElement | null
        return () => {
            if (focused && page.current?.contains(focused)) focused.focus({ preventScroll: true })
        }
    }, [covered])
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
    const locationArea = location?.area
    const locationTarget = location?.target
    const hasActiveSession = Boolean(activeSession) && !covered

    useEffect(() => {
        if (!hasActiveSession || !resolvedAuthError) return
        if (navigateRef.current) {
            navigateRef.current(
                {
                    ...(locationServer ? { server: locationServer } : {}),
                    ...(locationSection ? { section: locationSection } : {}),
                    ...(locationArea ? { area: locationArea } : {}),
                    ...(locationTarget ? { target: locationTarget } : {}),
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
    }, [hasActiveSession, resolvedAuthError, locationServer, locationSection, locationArea, locationTarget])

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
    // and covers the page until the check answered once the 5m lease has expired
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

    const onSignOut = async (everywhere = false) => {
        if (signingOutRef.current || signingOut) return
        signingOutRef.current = true
        setSigningOut(true)
        setLogoutError("")
        // Saves need the sign-in until the bot applied them, so they get a moment first
        const saves = await savesEnd(client, SIGN_OUT_WAIT_MS)
        const left =
            saves === "waiting"
                ? "Some changes are not saved yet"
                : saves === "refused"
                  ? "A change could not be saved"
                  : hasAnyDraft()
                    ? "You have unsaved changes"
                    : undefined
        if (left && !window.confirm(`${left}. Sign out anyway?`)) {
            signingOutRef.current = false
            setSigningOut(false)
            return
        }
        try {
            const response = await fetch(signOutAddress(everywhere), { method: "DELETE" })
            if (!response.ok) throw new Error()
            giveUpSaves(client)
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
    }
    // What failed to load may have failed because the sign-in ran out, so it is tried once that is checked
    const checkAgain = () => void session.refetch({ cancelRefetch: false }).then(retryFailedQueries)
    const checkAgainRef = useRef(checkAgain)
    checkAgainRef.current = checkAgain
    const loadAgain = useMemo(
        () => ({ retry: () => checkAgainRef.current(), busy: session.isFetching }),
        [session.isFetching],
    )
    const checkProblem = (
        <>
            <span>Your sign-in could not be checked. NeonFlux tries again by itself, and unsaved changes are kept</span>
            <button type="button" className="secondary" disabled={session.isFetching} onClick={checkAgain}>
                Try again
            </button>
        </>
    )
    // Read access outlasts one failed check, so saving goes on until it really ends
    const accessEnded = session.isError && Date.now() >= (localExpiresAtRef.current ?? 0)
    const account: Account | undefined = activeSession && {
        name: activeSession.user.name,
        avatar: activeSession.user.avatar,
        signingOut,
        onSignOut: () => void onSignOut(),
        onSignOutEverywhere: () => void onSignOut(true),
        notice: (logoutError || accessEnded) && (
            <div className="page-notice" role="alert">
                <p className="notice error">{logoutError ? <span>{logoutError}</span> : checkProblem}</p>
            </div>
        ),
    }
    if (activeSession)
        return (
            <>
                <div className="session-page" ref={page} inert={covered}>
                    <SignInCoverContext.Provider value={covered}>
                        <AccountContext.Provider value={account}>
                            <LoadAgainContext.Provider value={loadAgain}>
                                <ManagedDashboard
                                    session={activeSession}
                                    client={client}
                                    clientManaged
                                    accessAvailable={!accessEnded && !revalidatingTab && !covered}
                                    refreshSession={checkAgain}
                                    refreshingSession={session.isFetching}
                                    clientFactory={clientFactory}
                                    catalogClock={catalogClock}
                                    location={location}
                                    navigate={navigate}
                                />
                            </LoadAgainContext.Provider>
                        </AccountContext.Provider>
                    </SignInCoverContext.Provider>
                </div>
                {covered && (
                    <div className="shell shell-lobby session-cover">
                        <TopBar />
                        <main className="lobby">
                            {session.isError && !verifyingReturn ? (
                                <p role="alert" className="notice error">
                                    {checkProblem}
                                </p>
                            ) : (
                                <SessionVerifyingCard />
                            )}
                        </main>
                    </div>
                )}
            </>
        )
    const verifying = session.isPending || verifyingReturn
    return (
        <div className="shell shell-lobby">
            <TopBar />
            <main className="lobby">
                {session.isError && !verifyingReturn && (
                    <p role="alert" className="notice error">
                        {checkProblem}
                    </p>
                )}
                {verifying && <SessionVerifyingCard />}
                {session.data === null && !verifyingReturn && (
                    <>
                        {hadSession && (
                            <p className="notice" role="status">
                                Your sign-in expired. Sign in again before saving
                            </p>
                        )}
                        <SignIn
                            returnTo={dashboardHref(location ?? {})}
                            authError={navigate ? (resolvedAuthError ?? null) : resolvedAuthError}
                        />
                    </>
                )}
            </main>
        </div>
    )
}
const memberFeatureNames: Record<DashboardMemberFeature, string> = {
    rolepicker: "Choose your roles",
    showcase: "Your showcases",
    profile: "Your profile",
    voice: "Your voice room",
    private: "Private cases",
}
/** Their names in the row of tabs, whose label says whose pages they are */
const memberTabNames: Record<DashboardMemberFeature, string> = {
    rolepicker: "Roles",
    showcase: "Showcases",
    profile: "Profile",
    voice: "Voice room",
    private: "Private cases",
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
            <p className="notice error" role="alert">
                <span>This page could not be loaded. Check your connection, or reload the page</span>
                <button type="button" className="secondary" onClick={retry}>
                    Try again
                </button>
            </p>
        )
    return <SectionSkeleton label={`Loading ${memberFeatureNames[feature]}…`} />
}
export function ManagedDashboard({
    session,
    accessAvailable,
    client: providedClient,
    clientManaged = false,
    clientFactory,
    catalogClock,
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
            {...props}
        />
    )
}
// Sections that render no channel or role pickers skip fetching the catalog until a section needs it
const CATALOG_UNUSED_SECTIONS = new Set<SectionId>(["overview", "general", "export"])

// A link or a stored draft can lead to one form. It may arrive after both the section's code and its first data
function useRevealForm(root: RefObject<HTMLElement | null>, target: string | undefined, draft: string | undefined) {
    useEffect(() => {
        const element = root.current
        if (!element || !(target || draft)) return
        const find = () => {
            const match = Array.from(element.querySelectorAll<HTMLElement>("section[data-draft-key]")).find((form) =>
                draft ? form.dataset.draftKey === draft : form.id === target,
            )
            if (match) reveal(match)
            return Boolean(match)
        }
        if (find()) return
        const observer = new window.MutationObserver(() => {
            if (find()) observer.disconnect()
        })
        observer.observe(element, { childList: true, subtree: true })
        return () => observer.disconnect()
    }, [root, target, draft])
}

const SectionView = memo(function SectionView({
    section,
    Section,
    failed,
    retry,
    sectionProps,
    connected,
    draftTarget,
}: {
    section: SectionId
    Section: ComponentType<SectionProps> | undefined
    failed: boolean
    retry: () => void
    sectionProps: SectionProps | undefined
    connected: boolean
    draftTarget: string | undefined
}) {
    const scope = useDraftScope()
    const root = useRef<HTMLDivElement>(null)
    useRevealForm(root, scope?.target, draftTarget)
    let body: ReactNode
    if (Section && sectionProps)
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
    else if (failed)
        body = (
            <p className="notice error" role="alert">
                <span>This section could not be loaded. Check your connection, or reload the page</span>
                <button type="button" className="secondary" onClick={retry}>
                    Try again
                </button>
            </p>
        )
    else body = <SectionSkeleton label={`Loading ${sectionNames[section]}…`} />
    return (
        <div className="section-content" ref={root}>
            {body}
        </div>
    )
})

type ServerDashboardProps = {
    session: WebSession
    accessAvailable: boolean
    client?: ConvexReactClient | undefined
    refreshSession?: (() => void) | undefined
    refreshingSession?: boolean | undefined
    catalogClock?: CatalogClock | undefined
} & Navigation
export function ServerDashboard({
    session,
    accessAvailable,
    client,
    refreshSession,
    refreshingSession = false,
    catalogClock,
    location,
    navigate,
}: ServerDashboardProps) {
    // Without a router, such as in tests, the location lives in component state
    const [localLocation, setLocalLocation] = useState<DashboardLocation>({})
    const here = navigate ? (location ?? {}) : localLocation,
        go = navigate ?? setLocalLocation
    const multi = session.mode === "multi",
        memberServers = session.memberServers ?? []
    const [paletteOpen, setPaletteOpen] = useState(false),
        shortcutLabel = useShortcutLabel(),
        [draftTarget, setDraftTarget] = useState<{ section: string; serverId: string; form: string }>(),
        [draftResetKey, setDraftResetKey] = useState(0),
        [powerSlot, setPowerSlot] = useState<HTMLElement | null>(null)
    const connectionStatus = useConnectionStatus(client, accessAvailable)
    const writable = connectionStatus === "live"
    const offline = useAnimatedMount(connectionStatus === "offline", 220)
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
    const area: AreaId | undefined = here.section ? undefined : here.area
    const memberServer = memberServerId ? memberServers.find((value) => value.id === memberServerId) : undefined
    // The pages of the person who is signed in. A member has nothing else here, and links from before these pages had an address of their
    // own name the section. The sign-in names what a joined server offers. For a managed one it is asked once someone reaches for the menu
    const [ownWanted, setOwnWanted] = useState(false)
    const { data: managedFeatures } = useLiveQuery(
        client!,
        dashboardApi.memberFeatures,
        client && accessAvailable && serverId && (ownWanted || here.own)
            ? { sessionToken: session.sessionToken, serverId }
            : undefined,
    )
    const ownFeatures = memberServer?.features ?? managedFeatures,
        own =
            here.own ??
            (memberServer
                ? section === "overview"
                    ? memberServer.features[0]
                    : (Object.keys(memberFeatureNames) as DashboardMemberFeature[]).find((id) => id === section)
                : undefined),
        ownServer = memberServer ?? (own ? session.servers.find((value) => value.id === serverId) : undefined),
        shownMemberFeature = ownServer && own && (ownFeatures?.includes(own) ?? true) ? own : undefined
    const pendingSection =
        !serverId && !memberServerId && here.section && here.section !== "overview" ? here.section : undefined
    const canonical = useMemo<DashboardLocation | undefined>(() => {
        if (!navigate) return undefined
        const normalizedSection = here.section === "overview" ? undefined : here.section
        if (memberServer) {
            const target: DashboardLocation = {
                server: multi ? memberServerId : undefined,
                ...(own ? { own } : { section: normalizedSection }),
            }
            if (here.section !== target.section || here.server !== target.server || here.own !== target.own)
                return target
            return undefined
        }
        if (!multi && serverId) {
            if (here.server === serverId || (!here.server && here.section === "overview"))
                return { section: normalizedSection, area: here.area, own: here.own }
            return undefined
        }
        return undefined
    }, [navigate, here.server, here.section, here.area, here.own, own, memberServer, multi, memberServerId, serverId])
    const canonicalNavigateRef = useRef(navigate)
    canonicalNavigateRef.current = navigate
    const canonicalServer = canonical?.server
    const canonicalSection = canonical?.section
    const canonicalArea = canonical?.area
    const canonicalOwn = canonical?.own
    const hasCanonical = canonical !== undefined
    useEffect(() => {
        if (!hasCanonical || !canonicalNavigateRef.current) return
        canonicalNavigateRef.current(
            {
                ...(canonicalServer ? { server: canonicalServer } : {}),
                ...(canonicalSection ? { section: canonicalSection } : {}),
                ...(canonicalArea ? { area: canonicalArea } : {}),
                ...(canonicalOwn ? { own: canonicalOwn } : {}),
                ...(here.target ? { target: here.target } : {}),
            },
            { replace: true },
        )
    }, [
        hasCanonical,
        canonicalServer,
        canonicalSection,
        canonicalArea,
        canonicalOwn,
        here.server,
        here.section,
        here.target,
    ])
    const catalogEnabled = accessAvailable && !area && !here.own && !CATALOG_UNUSED_SECTIONS.has(section)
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
    const { sessionToken } = session
    const memberSearch = useMemo(
        () => (client && serverId ? { client, sessionToken, serverId } : undefined),
        [client, sessionToken, serverId],
    )
    // Coming back from the bot invitation reloads the server list once, and the open server's channels and roles once
    const markInvite = useInviteReturn(() => {
        refreshSession?.()
        refreshCatalog()
    })
    const names = useMemo(
        () =>
            new Map([
                ...(catalog?.channels ?? []).map(({ id, name }) => [id, "#" + name] as const),
                ...(catalog?.roles ?? []).map(({ id, name }) => [id, "@" + name] as const),
            ]),
        [catalog],
    )
    const forms = useDraftForms(session.user.id, serverId)
    const drafts = useMemo(() => new Set(forms.map((form) => form.section)), [forms])
    useEffect(() => {
        setDraftTarget((current) =>
            current?.serverId === serverId && current.section === section ? current : undefined,
        )
    }, [serverId, section])
    const serverName = session.servers.find((value) => value.id === serverId)?.name ?? ""
    // Tabs, bookmarks and the history tell pages and servers apart by this
    const pageName = ownServer
        ? shownMemberFeature && memberFeatureNames[shownMemberFeature]
        : area
          ? areas.find(({ id }) => id === area)!.name
          : serverId && section !== "overview"
            ? sectionNames[section]
            : undefined
    const pageTitle = [pageName, ownServer?.name ?? serverName, "NeonFlux"].filter(Boolean).join(" · ")
    useEffect(() => {
        if (pageTitle === "NeonFlux") return
        const before = document.title
        document.title = pageTitle
        return () => {
            document.title = before
        }
    }, [pageTitle])
    const draftScope = useMemo(
        () => ({ userId: session.user.id, serverId, serverName, section, target: here.target }),
        [session.user.id, serverId, serverName, section, here.target],
    )
    const memberDrafts = useMemo(
        () => ({ userId: session.user.id, serverId: serverId || memberServerId, section: shownMemberFeature ?? "" }),
        [session.user.id, serverId, memberServerId, shownMemberFeature],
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
    // Opening another page starts at its top and moves focus there, unless a link or a draft leads to one form
    const content = useRef<HTMLElement>(null),
        focusContent = useRef(false)
    useEffect(() => {
        if (!focusContent.current) return
        focusContent.current = false
        window.scrollTo?.(0, 0)
        content.current?.focus({ preventScroll: true })
    }, [section, area, own, serverId])
    const move = useCallback(
        (next: DashboardLocation) => {
            setDraftTarget(undefined)
            focusContent.current = !next.target
            go(next)
        },
        [go],
    )
    // Cmd+K, Ctrl+K and / open search whenever there is a section or a server to jump to
    const paletteAvailable = Boolean(serverId || (multi && (session.servers.length > 0 || memberServers.length > 0)))
    useEffect(() => {
        if (!paletteAvailable) return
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
            }
        }
        window.addEventListener("keydown", onKeyDown)
        return () => window.removeEventListener("keydown", onKeyDown)
    }, [paletteAvailable, paletteOpen])
    const server = multi ? serverId || undefined : undefined
    const place = useCallback(
        (id: SectionId, target?: string): DashboardLocation => ({
            server,
            section: id === "overview" ? undefined : id,
            ...(target ? { target } : {}),
        }),
        [server],
    )
    const sectionHref = useCallback((id: SectionId) => dashboardHref(place(id)), [place])
    const openSection = useCallback((id: SectionId, target?: string) => move(place(id, target)), [move, place])
    const selectServer = useCallback(
        (id: string) => {
            if (here.own) return go({ server: id, own: here.own })
            const destination =
                pendingSection ?? ((serverId || memberServerId) && section !== "overview" ? section : undefined)
            go(
                destination
                    ? { server: id, section: destination, ...(here.target ? { target: here.target } : {}) }
                    : { server: id },
            )
        },
        [go, serverId, memberServerId, section, here.own, here.target, pendingSection],
    )
    const openArea = useCallback((id: AreaId) => placeLink({ server, area: id }, move), [server, move])
    const openSearch = useCallback(() => setPaletteOpen(true), [])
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
                      openArea,
                      openSearch,
                      searchKey: shortcutLabel,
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
            openArea,
            openSearch,
            shortcutLabel,
        ],
    )
    const invite = multi ? session.inviteUrl : undefined
    // Whoever manages the server reaches their private cases in Protect, with everyone else's
    const ownPages = useMemo<OwnPages | undefined>(
        () =>
            serverId || memberServerId
                ? {
                      pages: (ownFeatures ?? [])
                          .filter((id) => !serverId || id !== "private")
                          .map((id) => ({ id, name: memberFeatureNames[id] })),
                      open: shownMemberFeature,
                      want: () => setOwnWanted(true),
                      link: (id) =>
                          placeLink({ server: multi ? serverId || memberServerId : undefined, own: id }, move),
                  }
                : undefined,
        [serverId, memberServerId, ownFeatures, shownMemberFeature, multi, move],
    )
    const commandPalette = (
        <CommandPalette
            open={paletteOpen}
            onClose={closePalette}
            currentSection={serverId ? (here.own ? "own" : section) : undefined}
            currentServerId={serverId || memberServerId || undefined}
            drafts={drafts}
            multi={multi}
            servers={session.servers}
            memberServers={memberServers}
            onSelectSection={openSection}
            onSelectServer={selectServer}
        />
    )
    const search = paletteAvailable ? { onSearch: openSearch, searchKey: shortcutLabel } : undefined
    const offlineNotice = (text: string) =>
        offline.mounted && (
            <div
                className="notice-collapse"
                data-state={offline.state}
                aria-hidden={offline.isClosing || undefined}
                inert={offline.isClosing ? true : undefined}
                onTransitionEnd={offline.onTransitionEnd}
            >
                <div className="notice-collapse-inner">
                    <p className="notice" role="status">
                        {text}
                    </p>
                </div>
            </div>
        )
    if (!session.servers.length && !memberServers.length)
        return (
            <div className="shell shell-lobby">
                <TopBar />
                <main className="lobby">
                    <section className="lobby-card">
                        <BrandMark size="lg" />
                        <h1>No servers to manage yet</h1>
                        {invite ? (
                            <>
                                <a
                                    className="button button-primary"
                                    href={invite}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={markInvite}
                                >
                                    Add NeonFlux to a server
                                </a>
                            </>
                        ) : (
                            <p>
                                You need the Manage community permission in a server with NeonFlux to change its
                                settings
                            </p>
                        )}
                    </section>
                </main>
            </div>
        )
    if (ownServer) {
        // The pages of the person who is signed in: Their roles, showcases, profile, voice room and private cases, which the backend opens after a live check.
        // Explicit links stay when what the server offers changes
        const shown = shownMemberFeature,
            pages = ownPages!.pages,
            opened = shown ?? own,
            named = own ? memberFeatureNames[own] : sectionNames[section]
        return (
            <OwnPagesContext.Provider value={ownPages}>
                <div className="shell shell-member">
                    <TopBar
                        server={ownServer}
                        connection={connectionStatus}
                        onSwitchServer={multi ? () => go(here.own ? { own: here.own } : {}) : undefined}
                        {...(multi || serverId ? search : undefined)}
                    />
                    <main className="page" ref={content} tabIndex={-1}>
                        <header className="feature-head">
                            {serverId && (
                                <a
                                    className="feature-back"
                                    aria-label="Back to the settings"
                                    {...placeLink({ server }, move)}
                                >
                                    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                                        <path d="M15 5l-7 7 7 7" />
                                    </svg>
                                </a>
                            )}
                            {opened && <FeatureArt name={memberFeatureNames[opened]} size={72} />}
                            <h1>{shown || serverId ? named : "Member features"}</h1>
                            {!ownFeatures && <div className="feature-tabs member-tabs-loading" aria-hidden="true" />}
                            {(pages.length > 1 || (!shown && pages.length > 0)) && (
                                <TabStrip label="Your pages" open={shown}>
                                    {pages.map(({ id }) => (
                                        <a
                                            key={id}
                                            {...ownPages!.link(id)}
                                            aria-current={id === shown ? "page" : undefined}
                                        >
                                            {memberTabNames[id]}
                                        </a>
                                    ))}
                                </TabStrip>
                            )}
                        </header>
                        {offlineNotice("Offline. Reconnecting to NeonFlux…")}
                        {!shown &&
                            (serverId && own ? (
                                <p className="notice" role="status">
                                    <span>This page is off on this server</span>
                                    <a className="button secondary" {...placeLink(place(own), move, own)}>
                                        Open its settings
                                    </a>
                                </p>
                            ) : (
                                <p className="notice" role="status">
                                    You cannot open {named} on this server.{" "}
                                    {pages.length
                                        ? "Choose one of the pages above"
                                        : "No member features are available"}
                                </p>
                            ))}
                        {shown && (
                            <MemberDraftScopeProvider value={memberDrafts}>
                                <MemberFeatureView
                                    key={ownServer.id + ":" + shown}
                                    feature={shown}
                                    client={client}
                                    sessionToken={session.sessionToken}
                                    serverId={ownServer.id}
                                    connected={writable}
                                    connectionStatus={connectionStatus}
                                    userId={session.user.id}
                                />
                            </MemberDraftScopeProvider>
                        )}
                    </main>
                    {commandPalette}
                </div>
            </OwnPagesContext.Provider>
        )
    }
    if (!serverId)
        return (
            <div className="shell shell-lobby">
                <TopBar {...search} onHome={() => go({})} />
                <main className="lobby lobby-wide">
                    {requested && (
                        <p className="notice" role="status">
                            The server in this link is not available to you. NeonFlux may not be in it, or it has no
                            pages for members. Changing its settings needs the Manage community permission
                        </p>
                    )}
                    <ServerPicker
                        servers={session.servers}
                        memberServers={memberServers}
                        section={pendingSection}
                        own={here.own}
                        target={here.target}
                        inviteUrl={invite}
                        onInvite={markInvite}
                        onCheckServers={refreshSession}
                        checking={refreshingSession}
                        onSelect={selectServer}
                    />
                </main>
                {commandPalette}
            </div>
        )
    const openServer = session.servers.find((value) => value.id === serverId)!
    const openedArea = area ? areas.find(({ id }) => id === area)! : undefined
    const spot = area ? undefined : placeOf(section)
    const openDraft = (draft: DraftForm) => {
        if (!isSectionId(draft.section)) return
        const match = Array.from(content.current?.querySelectorAll<HTMLElement>("[data-draft-key]") ?? []).find(
            (form) => form.dataset.draftKey === draft.form,
        )
        if (draft.section === section && match) return reveal(match)
        openSection(draft.section)
        if (draft.section !== "messages" && draft.section !== "structure") focusContent.current = false
        setDraftTarget({ serverId, section: draft.section, form: draft.form })
    }
    const pageKey = `${session.user.id}:${serverId}:${area ?? section}:${draftResetKey}`

    return (
        <CatalogRefreshProvider value={catalogRefresh}>
            <MemberSearchProvider value={memberSearch}>
                <OwnPagesContext.Provider value={ownPages}>
                    <SaveBarProvider>
                        <div className="shell" data-area={area ?? spot?.area.id ?? "home"}>
                            <AreaNav
                                current={area ?? spot?.area.id ?? "home"}
                                server={server}
                                drafts={drafts}
                                go={move}
                            />
                            <TopBar
                                server={openServer}
                                connection={connectionStatus}
                                onSwitchServer={
                                    multi
                                        ? () =>
                                              go(
                                                  section === "overview"
                                                      ? {}
                                                      : { section, ...(here.target ? { target: here.target } : {}) },
                                              )
                                        : undefined
                                }
                                {...search}
                            />
                            <div className={spot ? "workspace has-features" : "workspace"}>
                                {spot && (
                                    <FeatureNav
                                        area={spot.area}
                                        section={section}
                                        server={server}
                                        drafts={drafts}
                                        go={move}
                                    />
                                )}
                                <main className="page" ref={content} tabIndex={-1}>
                                    {spot && section !== "overview" && (
                                        <FeatureHead
                                            section={section}
                                            server={server}
                                            drafts={drafts}
                                            go={move}
                                            powerRef={setPowerSlot}
                                        />
                                    )}
                                    {catalogError && (
                                        <p className="notice error" role="alert">
                                            <span>
                                                {catalog
                                                    ? "Could not refresh channels and roles. Showing earlier lists, or enter an ID manually"
                                                    : "Could not load channels and roles. Existing selections are kept, or enter an ID manually"}
                                            </span>
                                            <button
                                                type="button"
                                                className="secondary"
                                                disabled={catalogBusy}
                                                onClick={refreshCatalog}
                                            >
                                                {catalogRefreshing ? "Retrying…" : "Retry choices"}
                                            </button>
                                        </p>
                                    )}
                                    <p className="visually-hidden" role="status">
                                        {catalogRefreshed ? "Channel and role lists refreshed" : ""}
                                    </p>
                                    {offlineNotice(
                                        drafts.size > 0
                                            ? "Offline. Your changes are kept. Saving returns with the connection"
                                            : "Offline. Saving is paused until the connection returns",
                                    )}
                                    <DraftScopeProvider value={draftScope}>
                                        <PowerSlotContext.Provider value={powerSlot}>
                                            <NamesContext.Provider value={names}>
                                                {openedArea ? (
                                                    client && (
                                                        <AreaPage
                                                            key={pageKey}
                                                            area={openedArea}
                                                            client={client}
                                                            sessionToken={session.sessionToken}
                                                            serverId={serverId}
                                                            server={server}
                                                            go={move}
                                                        />
                                                    )
                                                ) : (
                                                    <SectionView
                                                        key={pageKey}
                                                        section={section}
                                                        Section={Section}
                                                        failed={sectionFailed}
                                                        retry={stableRetrySection}
                                                        sectionProps={sectionProps}
                                                        connected={writable}
                                                        draftTarget={
                                                            draftTarget?.serverId === serverId &&
                                                            draftTarget.section === section
                                                                ? draftTarget.form
                                                                : undefined
                                                        }
                                                    />
                                                )}
                                            </NamesContext.Provider>
                                        </PowerSlotContext.Provider>
                                    </DraftScopeProvider>
                                </main>
                            </div>
                            <SaveBar
                                section={section}
                                drafts={forms}
                                blocked={paletteOpen}
                                openDraft={openDraft}
                                discardAll={() => {
                                    clearServerDrafts(session.user.id, serverId)
                                    setDraftResetKey((value) => value + 1)
                                }}
                            />
                        </div>
                    </SaveBarProvider>
                </OwnPagesContext.Provider>
                {commandPalette}
            </MemberSearchProvider>
        </CatalogRefreshProvider>
    )
}
