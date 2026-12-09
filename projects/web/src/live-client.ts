import { ConvexReactClient } from "convex/react"
import { useEffect, useRef, useState } from "react"
import { clearLiveQueryCache } from "./live-query"

export type ConnectionStatus = "live" | "connecting" | "reconnecting" | "offline" | "readonly"

export const INITIAL_CONNECT_GRACE_MS = 3000
export const RECONNECT_GRACE_MS = 2000

interface LiveClientEntry {
    url: string
    client: ConvexReactClient
    closed: boolean
}

interface RawConnectionSnapshot {
    isWebSocketConnected: boolean
    hasEverConnected?: boolean | undefined
    connectionRetries?: number | undefined
}

const createClient = (url: string) => new ConvexReactClient(url)

function normalizeConnectionSnapshot(raw: unknown): RawConnectionSnapshot {
    const state = raw && typeof raw === "object" ? (raw as Partial<RawConnectionSnapshot>) : undefined
    return {
        isWebSocketConnected: Boolean(state?.isWebSocketConnected),
        hasEverConnected: typeof state?.hasEverConnected === "boolean" ? state.hasEverConnected : undefined,
        connectionRetries: typeof state?.connectionRetries === "number" ? state.connectionRetries : undefined,
    }
}

function readConnectionSnapshot(client: ConvexReactClient): RawConnectionSnapshot {
    return normalizeConnectionSnapshot(client.connectionState())
}

function readBrowserOnline(): boolean {
    return typeof navigator === "undefined" ? true : navigator.onLine !== false
}

/** Creates and retains one live ConvexReactClient per URL inside an effect so SSR and initial client hydration
 *  both render with undefined, preventing hydration mismatches, render-time WebSocket leaks, and StrictMode closed clients */
export function useLiveClient(
    url: string | undefined,
    factory: (url: string) => ConvexReactClient = createClient,
): ConvexReactClient | undefined {
    const factoryRef = useRef(factory)
    factoryRef.current = factory
    const [active, setActive] = useState<LiveClientEntry | null>(null)

    useEffect(() => {
        if (!url || typeof window === "undefined") {
            setActive(null)
            return
        }
        const entry: LiveClientEntry = { url, client: factoryRef.current(url), closed: false }
        setActive(entry)
        return () => {
            if (!entry.closed) {
                entry.closed = true
                clearLiveQueryCache(entry.client)
                void entry.client.close()
            }
            setActive((current) => (current === entry ? null : current))
        }
    }, [url])

    return url && active && active.url === url && !active.closed ? active.client : undefined
}

/** Tracks the 5-state live connection machine with initial connect and mid-session drop grace timers,
 *  browser online/offline listeners, and missed-edge resync on effect mount */
export function useConnectionStatus(client: ConvexReactClient | undefined, accessAvailable: boolean): ConnectionStatus {
    const [tracked, setTracked] = useState<{
        client: ConvexReactClient | undefined
        snapshot: RawConnectionSnapshot | undefined
        graceExpired: boolean
    }>(() => ({
        client,
        snapshot: client ? readConnectionSnapshot(client) : undefined,
        graceExpired: false,
    }))
    const [browserOnline, setBrowserOnline] = useState(true)

    useEffect(() => {
        if (typeof window === "undefined") return
        setBrowserOnline(readBrowserOnline())
        const onOnline = () => setBrowserOnline(true)
        const onOffline = () => setBrowserOnline(false)
        window.addEventListener("online", onOnline)
        window.addEventListener("offline", onOffline)
        return () => {
            window.removeEventListener("online", onOnline)
            window.removeEventListener("offline", onOffline)
        }
    }, [])

    useEffect(() => {
        if (!client) {
            setTracked((current) =>
                current.client === undefined && current.snapshot === undefined && !current.graceExpired
                    ? current
                    : { client: undefined, snapshot: undefined, graceExpired: false },
            )
            return
        }
        const apply = (raw: unknown) => {
            const next = normalizeConnectionSnapshot(raw)
            setTracked((current) => {
                const sameClient = current.client === client
                const prev = sameClient ? current.snapshot : undefined
                const nextGraceExpired = next.isWebSocketConnected ? false : sameClient ? current.graceExpired : false
                if (
                    sameClient &&
                    prev?.isWebSocketConnected === next.isWebSocketConnected &&
                    prev?.hasEverConnected === next.hasEverConnected &&
                    prev?.connectionRetries === next.connectionRetries &&
                    current.graceExpired === nextGraceExpired
                ) {
                    return current
                }
                return { client, snapshot: next, graceExpired: nextGraceExpired }
            })
        }
        apply(client.connectionState())
        return client.subscribeToConnectionState((state) => apply(state))
    }, [client])

    const snapshot = tracked.client === client ? tracked.snapshot : client ? readConnectionSnapshot(client) : undefined
    const graceExpired = tracked.client === client ? tracked.graceExpired : false

    const graceWindowMs =
        !client || !snapshot || snapshot.isWebSocketConnected || !browserOnline || graceExpired
            ? null
            : snapshot.hasEverConnected === false
              ? (snapshot.connectionRetries ?? 0) >= 1
                  ? null
                  : INITIAL_CONNECT_GRACE_MS
              : snapshot.hasEverConnected === true
                ? (snapshot.connectionRetries ?? 0) >= 2
                    ? null
                    : RECONNECT_GRACE_MS
                : null

    useEffect(() => {
        if (!client || graceWindowMs === null) return
        const timer = setTimeout(() => {
            setTracked((current) => {
                const currentSnapshot = current.client === client ? current.snapshot : readConnectionSnapshot(client)
                if (currentSnapshot?.isWebSocketConnected) return current
                return { client, snapshot: currentSnapshot, graceExpired: true }
            })
        }, graceWindowMs)
        return () => clearTimeout(timer)
    }, [client, graceWindowMs])

    if (!client || !snapshot) return "connecting"
    if (!browserOnline) return "offline"
    if (snapshot.isWebSocketConnected) return accessAvailable ? "live" : "readonly"
    if (snapshot.hasEverConnected === undefined) return "offline"
    if (snapshot.hasEverConnected === false) {
        return (snapshot.connectionRetries ?? 0) >= 1 || graceExpired ? "offline" : "connecting"
    }
    return (snapshot.connectionRetries ?? 0) >= 2 || graceExpired ? "offline" : "reconnecting"
}
