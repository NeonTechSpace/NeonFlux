import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"
import type { ReactNode } from "react"
import type { ConvexReactClient } from "convex/react"
import type { EditingPresenceEntry } from "@neonflux/backend/dashboard-contracts"
import { dashboardApi, sessionIdentity } from "./dashboard-api"
import { useLiveQuery } from "./live-query"
import { useAnimatedMount } from "./neonflux-art"

export const PRESENCE_HEARTBEAT_MS = 25_000
export const PRESENCE_SWEEP_MS = 15_000
const PRESENCE_FOCUS_DEBOUNCE_MS = 200

/** Read-only or non-form dashboard sections that do not open an editing presence subscription */
export const READONLY_PRESENCE_SECTIONS = new Set([
    "overview",
    "audit",
    "private",
    "recovery",
    "export",
    "backup",
    "mcp",
])

let cachedTabId: string | undefined
export function currentTabId(): string {
    if (!cachedTabId) {
        cachedTabId =
            typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
                ? crypto.randomUUID()
                : "00000000-0000-4000-8000-000000000001"
    }
    return cachedTabId
}

export interface FormActivityReport {
    dirty: boolean
    focused: boolean
    scopeKey?: string
}

type ActivityReporter = (formKey: string, activity: FormActivityReport | null) => void

const PresenceReporterContext = createContext<ActivityReporter | null>(null)

export function useEditingPresenceReporter(): ActivityReporter | null {
    return useContext(PresenceReporterContext)
}

export interface EditingPresenceProviderProps {
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    section: string
    currentUserId: string
    connected: boolean
    /** Optional deterministic tab UUID for tests */
    tabId?: string
    children?: ReactNode
}

export function EditingPresenceProvider({
    client,
    sessionToken,
    serverId,
    section,
    currentUserId,
    connected,
    tabId: propTabId,
    children,
}: EditingPresenceProviderProps) {
    const tabId = propTabId ?? currentTabId()
    const enabled = !READONLY_PRESENCE_SECTIONS.has(section)
    const formsRef = useRef(new Map<string, FormActivityReport>())
    const currentScope = `${serverId}:${section}`
    const scopeRef = useRef(currentScope)
    scopeRef.current = currentScope
    const [summary, setSummary] = useState<{ scope: string; active: boolean; dirty: boolean; scopeKey?: string }>({
        scope: currentScope,
        active: false,
        dirty: false,
    })
    const [visible, setVisible] = useState(
        typeof document === "undefined" ? true : document.visibilityState !== "hidden",
    )
    const publishedRef = useRef(false)
    const lastDirtyRef = useRef(false)
    const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const sessionScope = sessionIdentity(sessionToken)
    const lastClearedRef = useRef({ sessionToken, serverId, tabId })
    lastClearedRef.current = { sessionToken, serverId, tabId }

    const recompute = useCallback(() => {
        let active = false
        let dirty = false
        let scopeKey: string | undefined
        for (const entry of formsRef.current.values()) {
            if (entry.dirty) {
                active = true
                dirty = true
                scopeKey = entry.scopeKey ?? scopeKey
            } else if (entry.focused) {
                active = true
                if (!dirty && !scopeKey) scopeKey = entry.scopeKey
            }
        }
        const scope = scopeRef.current
        setSummary((prev) =>
            prev.scope === scope && prev.active === active && prev.dirty === dirty && prev.scopeKey === scopeKey
                ? prev
                : { scope, active, dirty, ...(scopeKey ? { scopeKey } : {}) },
        )
    }, [])

    const report = useCallback<ActivityReporter>(
        (formKey, activity) => {
            if (!activity || (!activity.dirty && !activity.focused)) {
                if (!formsRef.current.delete(formKey)) return
            } else {
                const prior = formsRef.current.get(formKey)
                if (
                    prior &&
                    prior.dirty === activity.dirty &&
                    prior.focused === activity.focused &&
                    prior.scopeKey === activity.scopeKey
                )
                    return
                formsRef.current.set(formKey, activity)
            }
            recompute()
        },
        [recompute],
    )

    useEffect(() => {
        if (typeof document === "undefined") return
        const onVisibility = () => setVisible(document.visibilityState !== "hidden")
        document.addEventListener("visibilitychange", onVisibility)
        return () => document.removeEventListener("visibilitychange", onVisibility)
    }, [])

    const cancelPendingClear = useCallback(() => {
        if (clearTimerRef.current !== null) {
            clearTimeout(clearTimerRef.current)
            clearTimerRef.current = null
        }
    }, [])

    const sendClear = useCallback(
        (target = lastClearedRef.current) => {
            cancelPendingClear()
            if (!publishedRef.current) return
            publishedRef.current = false
            lastDirtyRef.current = false
            void client
                .mutation(dashboardApi.presenceClear, {
                    sessionToken: target.sessionToken,
                    serverId: target.serverId,
                    tabId: target.tabId,
                })
                .catch(() => {})
        },
        [client, cancelPendingClear],
    )

    // Best-effort clear when leaving the page
    useEffect(() => {
        if (typeof window === "undefined") return
        const onHide = () => sendClear()
        window.addEventListener("pagehide", onHide)
        return () => window.removeEventListener("pagehide", onHide)
    }, [sendClear])

    // Reset form map and clear presence whenever server or section switches, using the latest rotated sessionToken
    useEffect(() => {
        const prevServerId = serverId
        const prevTabId = tabId
        formsRef.current.clear()
        setSummary({ scope: `${serverId}:${section}`, active: false, dirty: false })
        return () => {
            sendClear({
                sessionToken: lastClearedRef.current.sessionToken,
                serverId: prevServerId,
                tabId: prevTabId,
            })
        }
    }, [serverId, section, tabId, sendClear])

    // Heartbeat strictly while active (dirty or focused) and visible; zero idle writes, debounced focus transitions, no extra beat on token rotation
    const shouldHeartbeat = enabled && connected && visible && summary.active && summary.scope === currentScope
    useEffect(() => {
        if (!shouldHeartbeat) {
            if (!summary.active || (!visible && !summary.dirty)) {
                if (lastDirtyRef.current || !visible) {
                    sendClear()
                } else if (publishedRef.current) {
                    cancelPendingClear()
                    clearTimerRef.current = setTimeout(() => {
                        clearTimerRef.current = null
                        sendClear()
                    }, PRESENCE_FOCUS_DEBOUNCE_MS)
                }
            }
            return
        }
        cancelPendingClear()
        const beat = () => {
            publishedRef.current = true
            lastDirtyRef.current = summary.dirty
            void client
                .mutation(dashboardApi.presenceHeartbeat, {
                    sessionToken: lastClearedRef.current.sessionToken,
                    serverId,
                    section,
                    tabId,
                    dirty: summary.dirty,
                    ...(summary.scopeKey ? { scopeKey: summary.scopeKey } : {}),
                })
                .catch(() => {})
        }
        const immediate = summary.dirty || lastDirtyRef.current !== summary.dirty
        let debounceTimer: ReturnType<typeof setTimeout> | null = null
        let intervalTimer: ReturnType<typeof setInterval> | null = null
        if (immediate) {
            beat()
            intervalTimer = setInterval(beat, PRESENCE_HEARTBEAT_MS)
        } else {
            debounceTimer = setTimeout(() => {
                debounceTimer = null
                beat()
                intervalTimer = setInterval(beat, PRESENCE_HEARTBEAT_MS)
            }, PRESENCE_FOCUS_DEBOUNCE_MS)
        }
        return () => {
            if (debounceTimer !== null) clearTimeout(debounceTimer)
            if (intervalTimer !== null) clearInterval(intervalTimer)
        }
    }, [
        shouldHeartbeat,
        client,
        sessionScope,
        serverId,
        section,
        tabId,
        summary.dirty,
        summary.scopeKey,
        summary.active,
        visible,
        sendClear,
        cancelPendingClear,
    ])

    return (
        <PresenceReporterContext.Provider value={enabled ? report : null}>
            {enabled && (
                <SectionPresenceBar
                    client={client}
                    sessionToken={sessionToken}
                    serverId={serverId}
                    section={section}
                    currentUserId={currentUserId}
                    ownTabId={tabId}
                />
            )}
            {children}
        </PresenceReporterContext.Provider>
    )
}

export function SectionPresenceBar({
    client,
    sessionToken,
    serverId,
    section,
    currentUserId,
    ownTabId,
}: {
    client: ConvexReactClient
    sessionToken: string
    serverId: string
    section: string
    currentUserId: string
    ownTabId: string
}) {
    const { data: rows } = useLiveQuery(client, dashboardApi.presenceList, { sessionToken, serverId, section })
    const [now, setNow] = useState(() => Date.now())

    useEffect(() => {
        if (!rows?.length) return
        setNow(Date.now())
        const timer = setInterval(() => setNow(Date.now()), PRESENCE_SWEEP_MS)
        return () => clearInterval(timer)
    }, [rows])

    const others = useMemo(() => {
        if (!rows?.length) return [] as EditingPresenceEntry[]
        const active = rows.filter((entry) => entry.tabId !== ownTabId && entry.expiresAt > now)
        // Deduplicate by actor (or own other tab), keeping dirty status if any tab is dirty
        const byKey = new Map<string, EditingPresenceEntry>()
        for (const entry of active) {
            const key = entry.userId === currentUserId ? "__self_other_tab__" : entry.userId
            const existing = byKey.get(key)
            if (!existing || (entry.dirty && !existing.dirty) || entry.updatedAt > existing.updatedAt) {
                byKey.set(key, entry)
            }
        }
        return [...byKey.values()]
    }, [rows, ownTabId, now, currentUserId])

    const presenceMount = useAnimatedMount(others.length > 0, 220)
    const lastOthersRef = useRef<EditingPresenceEntry[]>([])
    if (others.length > 0) lastOthersRef.current = others
    const shownOthers = others.length > 0 ? others : lastOthersRef.current

    if (!presenceMount.mounted) return null

    return (
        <div
            className="presence-collapse"
            data-state={presenceMount.state}
            aria-hidden={presenceMount.isClosing || undefined}
            inert={presenceMount.isClosing ? true : undefined}
            onTransitionEnd={presenceMount.onTransitionEnd}
        >
            <div className="presence-collapse-inner">
                <div className="presence-bar" role="status" aria-live="polite" aria-label="Active editors">
                    {shownOthers.map((entry) => {
                        const ownOtherTab = entry.userId === currentUserId
                        const who = ownOtherTab ? "Another tab of yours" : `@${entry.userName}`
                        const detail = entry.dirty
                            ? entry.scopeKey
                                ? `has unsaved changes in ${entry.scopeKey}`
                                : "has unsaved changes"
                            : "is editing this section"
                        return (
                            <span
                                key={entry.tabId}
                                className={`presence-tag${entry.dirty ? " dirty" : ""}`}
                                title={entry.scopeKey ? `${who}: ${entry.scopeKey}` : who}
                            >
                                <span className="presence-mark" aria-hidden="true" />
                                <span>
                                    {who} {detail}
                                </span>
                            </span>
                        )
                    })}
                </div>
            </div>
        </div>
    )
}
