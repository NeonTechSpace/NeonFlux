import { lightArrival } from "./arrival"
import { createContext, useContext, useEffect, useId, useRef, useState } from "react"
import type { CSSProperties, MouseEvent, ReactNode } from "react"
import { BrandMark } from "./brand-mark"
import type { DashboardSession } from "@neonflux/backend/dashboard-contracts"
import type { OwnFeature } from "@neonflux/contracts/own-pages"
import {
    areas,
    dashboardHref,
    placeOf,
    sectionNames,
    type Area,
    type AreaId,
    type DashboardLocation,
    type Feature,
    type SectionId,
} from "./dashboard-location"
import { prefetchSection } from "./dashboard-sections"
import type { ConnectionStatus } from "./live-client"
import { MotionToggle } from "./motion-preference"
import { ArtEmblem, LiveObject, type EmblemMotion, type LiveObjectName } from "./neonflux-art"
import { ServerIcon } from "./server-picker"

type Go = (location: DashboardLocation) => void
/** A plain click moves in place, while modified clicks keep the browser's own behavior */
export function placeLink(location: DashboardLocation, go: Go, first?: SectionId) {
    return {
        href: dashboardHref(location),
        onFocus: () => first && prefetchSection(first),
        onMouseEnter: () => first && prefetchSection(first),
        onClick: (event: MouseEvent) => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            go(location)
        },
    }
}

const art = (file: string, motion: EmblemMotion = "lift") => ({ src: `/art/${file}.webp`, motion })
export const areaArt: Record<AreaId, ReturnType<typeof art>> = {
    protect: art("b-15-guard-shield"),
    welcome: art("b-34-welcome-door"),
    talk: art("b-32-announce-megaphone", "swing"),
    play: art("b-46-levels-trophy", "swing"),
    run: art("b-24-config-sliders"),
}
const featureArt: Record<string, ReturnType<typeof art> | LiveObjectName> = {
    Moderation: art("b-38-moderation-gavel", "strike"),
    "Raid protection": art("b-25-errors-beacon", "swing"),
    Logs: "logs-scroll",
    Cleanup: "toolbox",
    Greetings: art("b-34-welcome-door"),
    Verification: art("b-36-permission-lock", "strike"),
    Roles: art("b-51-roles-tags", "swing"),
    "Newcomer checklist": art("b-35-member-badge"),
    Messages: art("b-32-announce-megaphone", "swing"),
    Commands: art("b-55-cli-terminal"),
    Feeds: art("b-13-events-bell", "swing"),
    Support: art("b-39-support-lifebuoy", "spin"),
    Levels: art("b-46-levels-trophy", "swing"),
    Events: art("b-61-event-calendar"),
    Profiles: art("b-35-member-badge"),
    Highlights: art("b-65-award-medal", "swing"),
    "Voice rooms": art("b-56-voice-microphone", "swing"),
    "Counters and reminders": art("b-24-config-sliders"),
    General: art("b-24-config-sliders"),
    Presets: art("b-37-admin-crown"),
    Channels: art("b-67-docs-map"),
    Statistics: "monitoring-telescope",
    History: art("b-57-search-magnifier", "swing"),
    Backups: "transcripts-drawer",
    "AI access": art("b-69-oauth-keycard"),
    // The pages of the person who is signed in
    "Choose your roles": art("b-51-roles-tags", "swing"),
    "Your showcases": art("b-74-screenshot-camera"),
    "Your profile": art("b-35-member-badge"),
    "Your voice room": art("b-56-voice-microphone", "swing"),
    "Private cases": art("b-36-permission-lock", "strike"),
}
export function FeatureArt({ name, size }: { name: string; size: number }) {
    const picture = featureArt[name] ?? "toolbox"
    if (typeof picture === "string") return <LiveObject name={picture} size={size} />
    return <ArtEmblem src={picture.src} motion={picture.motion} size={size} />
}

/** The signed-in account and its sign-out, which the bar at the top shows on every page */
export interface Account {
    name: string
    avatar?: string | null | undefined
    signingOut: boolean
    onSignOut: () => void
    /** Ends the sign-ins on every other device too */
    onSignOutEverywhere: () => void
    /** A problem with the sign-in, shown above the page */
    notice?: ReactNode
}
export const AccountContext = createContext<Account | undefined>(undefined)

/** The pages of the person who is signed in on the open server, such as their roles and their profile */
export interface OwnPages {
    pages: ReadonlyArray<{ id: OwnFeature; name: string }>
    open: OwnFeature | undefined
    /** Someone reaches for the menu, so the pages are looked up before it opens */
    want: () => void
    link: (id: OwnFeature) => ReturnType<typeof placeLink>
}
export const OwnPagesContext = createContext<OwnPages | undefined>(undefined)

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
    const [failedUrl, setFailedUrl] = useState<string>()
    const url = safeAvatarUrl(avatar)
    if (url && failedUrl !== url)
        return (
            <img
                className="account-avatar"
                src={url}
                alt=""
                width={36}
                height={36}
                decoding="async"
                referrerPolicy="no-referrer"
                onError={() => setFailedUrl(url)}
            />
        )
    return (
        <span className="account-monogram" aria-hidden="true">
            {name.trim().slice(0, 1).toUpperCase() || "?"}
        </span>
    )
}
function AccountMenu({ account }: { account: Account }) {
    const [open, setOpen] = useState(false)
    const own = useContext(OwnPagesContext)
    const root = useRef<HTMLDivElement>(null),
        id = useId()
    useEffect(() => {
        if (!open) return
        const onPointerDown = (event: PointerEvent) => {
            if (!root.current?.contains(event.target as Node)) setOpen(false)
        }
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return
            event.stopPropagation()
            setOpen(false)
            root.current?.querySelector("button")?.focus()
        }
        document.addEventListener("pointerdown", onPointerDown)
        document.addEventListener("keydown", onKeyDown, true)
        return () => {
            document.removeEventListener("pointerdown", onPointerDown)
            document.removeEventListener("keydown", onKeyDown, true)
        }
    }, [open])
    return (
        <div
            ref={root}
            className="account"
            onBlur={(event) => {
                if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
            }}
        >
            <button
                type="button"
                className="account-button"
                aria-label={`Account: ${account.name}`}
                aria-expanded={open}
                aria-controls={open ? id : undefined}
                onPointerEnter={own?.want}
                onFocus={own?.want}
                onClick={() => setOpen(!open)}
            >
                <UserAvatar name={account.name} avatar={account.avatar} />
            </button>
            {open && (
                <div id={id} className="account-menu">
                    <p>{account.name}</p>
                    {own && own.pages.length > 0 && (
                        <nav aria-label="Your pages">
                            {own.pages.map((page) => {
                                const link = own.link(page.id)
                                return (
                                    <a
                                        key={page.id}
                                        {...link}
                                        aria-current={page.id === own.open ? "page" : undefined}
                                        onClick={(event) => {
                                            link.onClick(event)
                                            setOpen(false)
                                        }}
                                    >
                                        {page.name}
                                    </a>
                                )
                            })}
                        </nav>
                    )}
                    <MotionToggle />
                    <a href="https://neonflux.neontechspace.com/docs/" target="_blank" rel="noopener noreferrer">
                        Help and guides
                    </a>
                    <a
                        href="https://neonflux.neontechspace.com/docs/features/your-data/"
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        Your data
                    </a>
                    <button
                        type="button"
                        data-busy={account.signingOut ? "true" : undefined}
                        disabled={account.signingOut}
                        onClick={account.onSignOut}
                    >
                        {account.signingOut ? "Signing out…" : "Sign out"}
                    </button>
                    <button type="button" disabled={account.signingOut} onClick={account.onSignOutEverywhere}>
                        Sign out everywhere
                    </button>
                </div>
            )}
        </div>
    )
}

const CONNECTION_LABELS: Record<Exclude<ConnectionStatus, "live">, string> = {
    connecting: "Connecting…",
    reconnecting: "Reconnecting…",
    offline: "Offline",
    readonly: "Read only",
}
function ConnectionPill({ state }: { state: ConnectionStatus }) {
    if (state === "live") return null
    return (
        <span className="connection" data-state={state}>
            {CONNECTION_LABELS[state]}
        </span>
    )
}

/** The bar at the top of every page: which server is open, search, and the account */
export function TopBar({
    server,
    connection,
    onSwitchServer,
    onSearch,
    searchKey,
    onHome,
}: {
    server?: { id: string; name: string; icon?: string | null } | undefined
    connection?: ConnectionStatus | undefined
    onSwitchServer?: (() => void) | undefined
    onSearch?: (() => void) | undefined
    searchKey?: string | undefined
    onHome?: (() => void) | undefined
}) {
    const account = useContext(AccountContext)
    const identity = server && (
        <>
            <ServerIcon server={server as DashboardSession["servers"][number]} />
            <span className="topbar-server-name">{server.name}</span>
        </>
    )
    return (
        <>
            <header className="topbar">
                {identity ? (
                    onSwitchServer ? (
                        <button
                            type="button"
                            className="topbar-server"
                            aria-label={`${server.name}. Switch server`}
                            onClick={onSwitchServer}
                        >
                            {identity}
                            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                                <path d="M8 10l4-4 4 4M8 14l4 4 4-4" />
                            </svg>
                        </button>
                    ) : (
                        <span className="topbar-server">{identity}</span>
                    )
                ) : (
                    <a
                        className="topbar-brand"
                        href="/"
                        onClick={(event) => {
                            if (!onHome || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey)
                                return
                            event.preventDefault()
                            onHome()
                        }}
                    >
                        <BrandMark size="sm" />
                        NeonFlux
                    </a>
                )}
                {connection && <ConnectionPill state={connection} />}
                <div className="topbar-actions">
                    {onSearch && (
                        <button type="button" className="search-button" aria-label="Search" onClick={onSearch}>
                            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                                <circle cx="11" cy="11" r="7" />
                                <path d="M20 20l-3.5-3.5" />
                            </svg>
                            <span>Search</span>
                            {searchKey && <kbd>{searchKey}</kbd>}
                        </button>
                    )}
                    {account ? <AccountMenu account={account} /> : <MotionToggle />}
                </div>
            </header>
            {account?.notice}
        </>
    )
}

const firstSection = (feature: Feature) => feature.tabs[0]![0] as SectionId

/** Home and the five areas. A column on the left, and a bar at the bottom on phones */
export function AreaNav({
    current,
    server,
    drafts,
    go,
}: {
    current: AreaId | "home"
    server: string | undefined
    drafts: ReadonlySet<string>
    go: Go
}) {
    return (
        <nav className="area-nav" aria-label="Areas">
            <a
                className="area-link"
                data-area="home"
                aria-current={current === "home" ? "page" : undefined}
                {...placeLink({ server }, go)}
            >
                <img src="/art/neonflux-bot.webp" alt="" width={40} height={40} decoding="async" />
                <span>Home</span>
            </a>
            {areas.map((area) => {
                const draft = area.features.some(({ tabs }) => tabs.some(([id]) => drafts.has(id)))
                return (
                    <a
                        key={area.id}
                        className="area-link"
                        data-area={area.id}
                        aria-current={current === area.id ? "page" : undefined}
                        aria-label={draft ? `${area.name}, unsaved changes` : undefined}
                        {...placeLink({ server, area: area.id }, go)}
                    >
                        <img src={areaArt[area.id].src} alt="" width={40} height={40} decoding="async" />
                        <span>{area.name}</span>
                        {draft && <i className="draft-dot" aria-hidden="true" />}
                    </a>
                )
            })}
        </nav>
    )
}

/** The features next to the open one, so moving inside an area takes one click */
export function FeatureNav({
    area,
    section,
    server,
    drafts,
    go,
}: {
    area: Area
    section: SectionId
    server: string | undefined
    drafts: ReadonlySet<string>
    go: Go
}) {
    return (
        <nav className="feature-nav" aria-label={`${area.name} features`}>
            {area.features.map((feature) => {
                const first = firstSection(feature),
                    current = feature.tabs.some(([id]) => id === section),
                    draft = feature.tabs.some(([id]) => drafts.has(id))
                return (
                    <a
                        key={feature.name}
                        aria-current={current ? "true" : undefined}
                        {...placeLink({ server, section: first }, go, first)}
                    >
                        {feature.name}
                        {draft && (
                            <>
                                <i className="draft-dot" aria-hidden="true" />
                                <span className="visually-hidden">, unsaved changes</span>
                            </>
                        )}
                    </a>
                )
            })}
        </nav>
    )
}

/** A row of tabs that scrolls when it is too long, with the open one in sight. Its cut edges fade, so a name never seems to end there */
export function TabStrip({ label, open, children }: { label: string; open: string | undefined; children: ReactNode }) {
    const tabs = useRef<HTMLElement>(null)
    useEffect(() => {
        const strip = tabs.current
        if (!strip) return
        const edges = () => {
            const left = strip.scrollLeft,
                right = strip.scrollWidth - strip.clientWidth - left
            strip.toggleAttribute("data-more-left", left > 4)
            strip.toggleAttribute("data-more-right", right > 4)
        }
        const sizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(edges)
        sizes?.observe(strip)
        for (const tab of strip.children) sizes?.observe(tab)
        strip.addEventListener("scroll", edges, { passive: true })
        edges()
        return () => {
            sizes?.disconnect()
            strip.removeEventListener("scroll", edges)
        }
    }, [children])
    useEffect(() => {
        const center = () => {
            const strip = tabs.current,
                tab = strip?.querySelector<HTMLElement>("[aria-current]")
            if (strip && tab) strip.scrollLeft = tab.offsetLeft - (strip.clientWidth - tab.offsetWidth) / 2
        }
        center()
        // The names get wider once the font is there
        const fonts = (document as { fonts?: FontFaceSet }).fonts
        if (fonts?.status === "loading") void fonts.ready.then(center)
    }, [open])
    return (
        <nav className="feature-tabs" ref={tabs} aria-label={label}>
            {children}
        </nav>
    )
}
// A section's switch arrives through a portal after its settings. Reserve the same row while either is loading
const switched = new Set<SectionId>([
    "rights",
    "antinuke",
    "jail",
    "logs",
    "cleanup",
    "verification",
    "autorole",
    "reaction",
    "rolepicker",
    "onboarding",
    "schedules",
    "custom",
    "auto",
    "links",
    "tickets",
    "suggestions",
    "leveling",
    "events",
    "giveaways",
    "lfg",
    "profile",
    "milestones",
    "boards",
    "showcase",
    "counters",
    "reminders",
    "analytics",
])

/** The head of a feature: Its picture, name, on and off switch, and tabs when it has several parts */
export function FeatureHead({
    section,
    server,
    drafts,
    go,
    powerRef,
}: {
    section: Exclude<SectionId, "overview">
    server: string | undefined
    drafts: ReadonlySet<string>
    go: Go
    powerRef: (element: HTMLElement | null) => void
}) {
    const { area, feature } = placeOf(section)!
    const single = feature.tabs.length === 1
    useEffect(lightArrival, [])
    return (
        <header className="feature-head" data-parts={single ? undefined : "true"}>
            {/* Where the features next to this one have no list, the way back to them stands here */}
            <a
                className="feature-back"
                aria-label={`Back to ${area.name}`}
                {...placeLink({ server, area: area.id }, go)}
            >
                <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M15 5l-7 7 7 7" />
                </svg>
            </a>
            <FeatureArt name={feature.name} size={72} />
            <h1>{feature.name}</h1>
            {/* The switch belongs to the open part, so it says which one when there are several */}
            <div
                className="feature-power"
                ref={powerRef}
                data-part={single ? undefined : "true"}
                style={
                    single
                        ? undefined
                        : ({
                              "--part": JSON.stringify(feature.tabs.find(([id]) => id === section)![1]),
                          } as CSSProperties)
                }
            >
                {switched.has(section) && (
                    <span className="power power-size" aria-hidden="true">
                        <span>Turning off…</span>
                        <i />
                    </span>
                )}
            </div>
            {!single && (
                <TabStrip label={`${feature.name} pages`} open={section}>
                    {feature.tabs.map(([id, name]) => (
                        <a
                            key={id}
                            aria-current={id === section ? "page" : undefined}
                            title={sectionNames[id]}
                            {...placeLink({ server, section: id }, go, id)}
                        >
                            {name}
                            {drafts.has(id) && (
                                <>
                                    <i className="draft-dot" aria-hidden="true" />
                                    <span className="visually-hidden">, unsaved changes</span>
                                </>
                            )}
                        </a>
                    ))}
                </TabStrip>
            )}
        </header>
    )
}
