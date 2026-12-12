import { useEffect, useId, useRef, useState } from "react"
import type { CSSProperties } from "react"
import type { DashboardSession } from "@neonflux/backend/dashboard-contracts"
import { dashboardHref, searchServers, sectionNames, type SectionId } from "./dashboard-location"
import { useAnimatedMount } from "./neonflux-art"

type Server = DashboardSession["servers"][number]
type MemberServer = NonNullable<DashboardSession["memberServers"]>[number]
const memberFeatureLabels = {
    rolepicker: "role picker",
    showcase: "showcases",
    profile: "profile",
    voice: "voice room",
    private: "private cases",
} as const
// A server named with an emoji or a flag starts with that whole symbol, not half of it
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })
const tileColors = ["#3b56c8", "#6d44c9", "#2c6bb5", "#b03578", "#25788a", "#5343b8", "#943c9c"]
// This many servers or more, managed and joined together, offer a search field
export const SERVER_SEARCH_FROM = 7

function safeServerIconUrl(raw: string | null | undefined): string | undefined {
    const trimmed = raw?.trim()
    if (!trimmed) return undefined
    if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.startsWith("/\\")) return trimmed
    try {
        const parsed = new URL(trimmed)
        if (parsed.protocol !== "https:" || parsed.username || parsed.password) return undefined
        return parsed.href
    } catch {
        return undefined
    }
}

export function ServerIcon({
    server,
    large = false,
    compact = false,
    className: extraClassName,
}: {
    server: Server
    large?: boolean
    compact?: boolean
    className?: string | undefined
}) {
    const [failedUrl, setFailedUrl] = useState<string | undefined>(undefined)
    const className = ["server-icon", large ? "large" : compact ? "compact" : "", extraClassName ?? ""]
        .filter(Boolean)
        .join(" ")
    const iconUrl = safeServerIconUrl(server.icon)
    const failed = Boolean(iconUrl && failedUrl === iconUrl)
    const compactStyle: CSSProperties | undefined = compact
        ? { width: 20, height: 20, borderRadius: 6, fontSize: 10 }
        : undefined
    if (iconUrl && !failed) {
        const size = large ? 54 : compact ? 20 : 36
        return (
            <img
                className={className}
                src={iconUrl}
                width={size}
                height={size}
                style={compactStyle}
                decoding="async"
                alt=""
                referrerPolicy="no-referrer"
                onError={() => setFailedUrl(iconUrl)}
            />
        )
    }
    const initials =
        server.name
            .trim()
            .split(/\s+/)
            .slice(0, 2)
            .map((word) => graphemes.segment(word)[Symbol.iterator]().next().value?.segment ?? "")
            .join("")
            .toUpperCase() || "?"
    const color =
        tileColors[
            Array.from(server.id, (digit) => digit.charCodeAt(0)).reduce((sum, code) => sum + code, 0) %
                tileColors.length
        ]
    return (
        <span
            className={`${className} initials`}
            style={compactStyle ? { ...compactStyle, background: color } : { background: color }}
            aria-hidden="true"
        >
            {initials}
        </span>
    )
}

interface ServerPickerProps {
    servers: Server[]
    memberServers?: MemberServer[]
    section?: SectionId | undefined
    target?: string | undefined
    inviteUrl?: string | undefined
    onSelect: (serverId: string) => void
    onInvite?: () => void
    /** After the invitation was opened in this tab, offers to look for the new server again. checking is true while that runs */
    onCheckServers?: (() => void) | undefined
    checking?: boolean
}
export function ServerPicker({
    servers,
    memberServers = [],
    section,
    target,
    inviteUrl,
    onSelect,
    onInvite,
    onCheckServers,
    checking = false,
}: ServerPickerProps) {
    const id = useId(),
        [query, setQuery] = useState(""),
        [invited, setInvited] = useState(false)
    const checkingRef = useRef(false)
    const checkingPropRef = useRef(checking)
    checkingPropRef.current = checking
    const checkFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    useEffect(() => {
        if (checkFallbackTimerRef.current !== null) {
            clearTimeout(checkFallbackTimerRef.current)
            checkFallbackTimerRef.current = null
        }
        if (!checking) checkingRef.current = false
    }, [checking])
    useEffect(
        () => () => {
            if (checkFallbackTimerRef.current !== null) clearTimeout(checkFallbackTimerRef.current)
        },
        [],
    )
    const handleCheckServers = () => {
        if (checkingRef.current || checking || !onCheckServers) return
        checkingRef.current = true
        if (checkFallbackTimerRef.current !== null) clearTimeout(checkFallbackTimerRef.current)
        checkFallbackTimerRef.current = setTimeout(() => {
            checkFallbackTimerRef.current = null
            if (!checkingPropRef.current) checkingRef.current = false
        }, 250)
        onCheckServers()
    }
    const noticePresence = useAnimatedMount(Boolean(invited && onCheckServers), 220)
    const searchable = servers.length + memberServers.length >= SERVER_SEARCH_FROM
    const filter = <T extends Server>(list: T[]) => (searchable && query.trim() ? searchServers(list, query) : list)
    const managed = filter(servers),
        joined = filter(memberServers),
        none = searchable && query.trim() && !managed.length && !joined.length
    const invite = () => {
        setInvited(true)
        onInvite?.()
    }
    const handleCardClick = (
        event: {
            defaultPrevented: boolean
            button: number
            metaKey: boolean
            ctrlKey: boolean
            shiftKey: boolean
            altKey: boolean
            preventDefault: () => void
        },
        serverId: string,
    ) => {
        if (
            event.defaultPrevented ||
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
        )
            return
        event.preventDefault()
        onSelect(serverId)
    }
    const search = searchable && (
        <div className="server-search">
            <label htmlFor={`${id}-search`}>Search servers</label>
            <input
                id={`${id}-search`}
                type="search"
                autoComplete="off"
                value={query}
                placeholder="Type a server name…"
                onKeyDown={(event) => {
                    const first = managed[0] ?? joined[0]
                    if (event.key === "Enter" && first && !event.nativeEvent.isComposing) onSelect(first.id)
                }}
                onChange={(event) => setQuery(event.target.value)}
            />
            <p className="visually-hidden" role="status">
                {query.trim() ? `${managed.length + joined.length} servers match` : ""}
            </p>
        </div>
    )
    const members = joined.length > 0 && (
        <section className="server-select" aria-labelledby="member-select-title">
            <h2 id="member-select-title">Your member features</h2>
            <p className="muted">Available member features depend on each server</p>
            <ul className="server-grid">
                {joined.map((server, index) => {
                    const unavailable = section && !server.features.some((id) => id === section)
                    const roles = server.features.includes("rolepicker"),
                        cases = server.features.includes("private"),
                        names = server.features.map((feature) => memberFeatureLabels[feature])
                    return (
                        <li key={server.id} style={{ "--i": index } as CSSProperties}>
                            <a
                                className="server-card"
                                href={dashboardHref({ server: server.id, section, target })}
                                aria-label={
                                    unavailable
                                        ? sectionNames[section] +
                                          " is unavailable in " +
                                          server.name +
                                          ". View member features"
                                        : roles && names.length === 1
                                          ? `Choose roles in ${server.name}`
                                          : cases && names.length === 1
                                            ? `View private cases in ${server.name}`
                                            : `Open member features in ${server.name}`
                                }
                                onClick={(event) => handleCardClick(event, server.id)}
                            >
                                <ServerIcon server={server} large />
                                <span className="server-card-name">{server.name}</span>
                                <span className="server-card-action">
                                    {unavailable
                                        ? sectionNames[section] + " unavailable · View alternatives"
                                        : roles && cases && names.length === 2
                                          ? "Open roles and private cases"
                                          : `Open ${names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`}`}
                                </span>
                            </a>
                        </li>
                    )
                })}
            </ul>
        </section>
    )
    if (!servers.length && !inviteUrl)
        return (
            <>
                {search}
                {none && <p className="muted server-none">No servers match “{query.trim()}”</p>}
                {members || null}
            </>
        )
    return (
        <>
            <section className="server-select" aria-labelledby="server-select-title">
                <h2 id="server-select-title">Choose a server</h2>
                {search}
                {noticePresence.mounted && (
                    <div
                        className="notice-collapse"
                        data-state={noticePresence.state}
                        aria-hidden={noticePresence.isClosing || undefined}
                        inert={noticePresence.isClosing ? true : undefined}
                        onTransitionEnd={noticePresence.onTransitionEnd}
                    >
                        <div className="notice-collapse-inner">
                            <p className="notice" role="status">
                                A server you just added appears once NeonFlux has joined it. This list was refreshed
                                when you came back{" "}
                                <button
                                    type="button"
                                    className="secondary"
                                    data-refreshing={checking ? "true" : undefined}
                                    disabled={checking}
                                    onClick={handleCheckServers}
                                >
                                    <svg
                                        className="picker-refresh-icon"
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
                                    {checking ? "Checking…" : "Check again"}
                                </button>
                            </p>
                        </div>
                    </div>
                )}
                {none && <p className="muted server-none">No servers match “{query.trim()}”</p>}
                <ul className="server-grid">
                    {managed.map((server, index) => (
                        <li key={server.id} style={{ "--i": index } as CSSProperties}>
                            <a
                                className="server-card"
                                href={dashboardHref({ server: server.id, section, target })}
                                aria-label={`Configure ${server.name}`}
                                onClick={(event) => handleCardClick(event, server.id)}
                            >
                                <ServerIcon server={server} large />
                                <span className="server-card-name">{server.name}</span>
                                <span className="server-card-action">
                                    {section ? "Open " + sectionNames[section] : "Open settings"}
                                </span>
                            </a>
                        </li>
                    ))}
                    {inviteUrl && (
                        <li style={{ "--i": managed.length } as CSSProperties}>
                            <a
                                className="server-card add"
                                href={inviteUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={invite}
                            >
                                <span className="server-icon large add-icon" aria-hidden="true">
                                    <svg viewBox="0 0 24 24">
                                        <path d="M12 5v14M5 12h14" />
                                    </svg>
                                </span>
                                <span className="server-card-name">Add NeonFlux to a server</span>
                                <span className="server-card-action">Opens Fluxer</span>
                            </a>
                        </li>
                    )}
                </ul>
            </section>
            {members}
        </>
    )
}
