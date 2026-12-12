import type { ConvexReactClient } from "convex/react"
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react"
import type { DashboardCatalog, DashboardCatalogView } from "@neonflux/backend/dashboard-contracts"
import { dashboardApi, sessionIdentity } from "./dashboard-api"

// Each catalog refresh reads the server from Fluxer through the bot, so refreshes wait at least this long after the previous call
export const CATALOG_REFRESH_MS = 10000
// Fresh cached catalogs satisfy section/server switches with zero Convex calls; older ones serve stale-while-revalidate
export const CATALOG_FRESH_MS = 2 * 60 * 1000
export const CATALOG_CACHE_TTL_MS = 30 * 60 * 1000
export const CATALOG_WAIT_MS = 30 * 1000
export const CATALOG_CACHE_PREFIX = "neonflux.catalog.v2:"
const LEGACY_CATALOG_CACHE_PREFIX = "neonflux.catalog.v1:"
const isCatalogStorageKey = (key: string | null) =>
    Boolean(key && (key.startsWith(CATALOG_CACHE_PREFIX) || key.startsWith(LEGACY_CATALOG_CACHE_PREFIX)))
const MAX_CACHED_CATALOGS = 10
const MAX_CATALOG_BYTES = 200_000

interface CatalogRefresh {
    refresh: () => void
    busy: boolean
    refreshing: boolean
}
interface CatalogState extends CatalogRefresh {
    catalog?: DashboardCatalog | undefined
    loading: boolean
    error: boolean
    refreshed: boolean
}
export interface CatalogClock {
    now: () => number
    setTimeout: (run: () => void, ms: number) => unknown
    clearTimeout: (timer: unknown) => void
}
const systemClock: CatalogClock = {
    now: () => Date.now(),
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
}

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect

interface CatalogRequestHandle {
    promise: Promise<DashboardCatalog>
    cancel: (reason?: unknown) => void
}

interface InFlightCatalogEntry {
    promise: Promise<DashboardCatalog>
    consumers: number
    cancel: (reason?: unknown) => void
}

// Deduplicates simultaneous catalog reads for the same client, session and server
const inFlightCatalogs = new WeakMap<ConvexReactClient, Map<string, InFlightCatalogEntry>>()

function fetchCatalogFromBot(
    client: ConvexReactClient,
    sessionToken: string,
    serverId: string,
    force: boolean,
    clock: CatalogClock,
): CatalogRequestHandle {
    if (typeof client.watchQuery !== "function" || typeof client.mutation !== "function") {
        return {
            promise: client.action(dashboardApi.catalog, { sessionToken, serverId }),
            cancel: () => {},
        }
    }
    let cancel: (reason?: unknown) => void = () => {}
    const promise = new Promise<DashboardCatalog>((resolve, reject) => {
        let settled = false
        let requested = false
        let freshAccepted = false
        let targetRequestedAt: number | undefined
        let waitTimer: unknown
        let unsubscribe: (() => void) | undefined

        const teardown = () => {
            clock.clearTimeout(waitTimer)
            waitTimer = undefined
            const stop = unsubscribe
            unsubscribe = undefined
            stop?.()
        }

        const finish = (outcome: { ok: true; catalog: DashboardCatalog } | { ok: false; error: unknown }) => {
            if (settled) return
            settled = true
            teardown()
            if (outcome.ok) resolve(outcome.catalog)
            else reject(outcome.error)
        }

        cancel = (reason?: unknown) => {
            if (settled) return
            settled = true
            teardown()
            if (reason !== undefined) reject(reason)
        }

        const armTimeout = (ms: number, limit = CATALOG_WAIT_MS) => {
            clock.clearTimeout(waitTimer)
            waitTimer = clock.setTimeout(
                () => finish({ ok: false, error: new Error("Bot did not answer catalog request in time") }),
                Math.max(1000, Math.min(limit, ms)),
            )
        }

        const watch = client.watchQuery(dashboardApi.catalogView, { sessionToken, serverId })
        const inspect = () => {
            if (settled) return
            let view: DashboardCatalogView | null | undefined
            try {
                view = watch.localQueryResult()
            } catch (error) {
                finish({ ok: false, error })
                return
            }
            if (view === undefined) return
            if (!requested) {
                if (
                    !force &&
                    view?.state === "done" &&
                    view.catalog &&
                    view.checkedAt !== undefined &&
                    clock.now() - view.checkedAt < CATALOG_FRESH_MS
                ) {
                    finish({ ok: true, catalog: view.catalog })
                    return
                }
                requested = true
                void client
                    .mutation(dashboardApi.requestCatalog, {
                        sessionToken,
                        serverId,
                        ...(force ? { force: true } : {}),
                    })
                    .then(
                        (result) => {
                            if (settled) return
                            if (!result) {
                                armTimeout(CATALOG_WAIT_MS)
                                return
                            }
                            if (result.status === "fresh") {
                                freshAccepted = true
                                armTimeout(5000)
                                inspect()
                                return
                            }
                            if (result.status === "cooldown") {
                                let current: DashboardCatalogView | null | undefined
                                try {
                                    current = watch.localQueryResult()
                                } catch {
                                    current = undefined
                                }
                                if (current?.catalog) finish({ ok: true, catalog: current.catalog })
                                else finish({ ok: false, error: new Error("Catalog refresh cooling down") })
                                return
                            }
                            targetRequestedAt = result.requestedAt
                            // The short offline timeout covers connecting. Once queued, watch until the bot's deadline
                            armTimeout(result.expiresAt - clock.now(), result.expiresAt - result.requestedAt)
                            inspect()
                        },
                        (error) => finish({ ok: false, error }),
                    )
                return
            }
            if (freshAccepted && view?.catalog) {
                finish({ ok: true, catalog: view.catalog })
                return
            }
            if (targetRequestedAt !== undefined && view) {
                if (view.state === "done" && view.catalog && (view.checkedAt ?? 0) >= targetRequestedAt) {
                    finish({ ok: true, catalog: view.catalog })
                    return
                }
                if (view.state === "failed" && view.requestedAt >= targetRequestedAt) {
                    finish({ ok: false, error: new Error("Bot could not read server catalog") })
                }
            }
        }

        unsubscribe = watch.onUpdate(inspect)
        if (!settled) armTimeout(CATALOG_WAIT_MS)
        inspect()
    })
    return { promise, cancel }
}

function fetchCatalogDeduped(
    client: ConvexReactClient,
    sessionToken: string,
    serverId: string,
    bypassInFlight: boolean,
    clock: CatalogClock,
): CatalogRequestHandle {
    const key = `${catalogCacheGeneration}:${sessionFingerprint(sessionToken)}:${serverId}`
    let map = inFlightCatalogs.get(client)
    if (!map) {
        map = new Map()
        inFlightCatalogs.set(client, map)
    }
    const existing = map.get(key)
    let entry: InFlightCatalogEntry
    if (existing && !bypassInFlight) {
        existing.consumers += 1
        entry = existing
    } else {
        if (existing && bypassInFlight) {
            map.delete(key)
            existing.cancel(new Error("Catalog request superseded"))
        }
        const raw = fetchCatalogFromBot(client, sessionToken, serverId, bypassInFlight, clock)
        entry = {
            promise: raw.promise,
            consumers: 1,
            cancel: raw.cancel,
        }
        const clearFromMap = () => {
            if (map?.get(key) === entry) map.delete(key)
        }
        void raw.promise.then(clearFromMap, clearFromMap)
        map.set(key, entry)
    }
    let released = false
    return {
        promise: entry.promise,
        cancel: (reason?: unknown) => {
            if (released) return
            released = true
            entry.consumers -= 1
            if (entry.consumers <= 0) {
                if (map?.get(key) === entry) map.delete(key)
                entry.cancel(reason)
            }
        },
    }
}

/** Ensures a recent bot-supplied catalog exists in Convex when the bot is online, without failing offline callers */
export async function ensureFreshCatalog(
    client: ConvexReactClient,
    sessionToken: string,
    serverId: string,
    clock: CatalogClock = systemClock,
    signal?: AbortSignal,
): Promise<void> {
    if (!sessionToken || !serverId || signal?.aborted) return
    if (typeof client.watchQuery !== "function" || typeof client.mutation !== "function") return
    const cached = readCachedCatalog(sessionToken, serverId, clock.now())
    if (cached?.fresh) return
    const clearGeneration = catalogCacheGeneration
    const handle = fetchCatalogDeduped(client, sessionToken, serverId, false, clock)
    let onAbort: (() => void) | undefined
    const pending = signal
        ? Promise.race([
              handle.promise,
              new Promise<never>((_, reject) => {
                  onAbort = () => {
                      handle.cancel()
                      reject(new Error("Catalog request aborted"))
                  }
                  if (signal.aborted) onAbort()
                  else signal.addEventListener("abort", onAbort, { once: true })
              }),
          ])
        : handle.promise
    try {
        const result = await pending
        if (!signal?.aborted && catalogCacheGeneration === clearGeneration) {
            writeCachedCatalog(sessionToken, serverId, result, clock.now())
        }
    } catch {
        // Offline bots fall back cleanly to the backend's Fluxer OAuth lookup
    } finally {
        if (onAbort) signal?.removeEventListener("abort", onAbort)
        handle.cancel()
    }
}

function catalogStorage(): Storage | undefined {
    try {
        return typeof window === "undefined" ? undefined : window.sessionStorage
    } catch {
        return undefined
    }
}
// Synchronous FNV-1a 64-bit fingerprint on the stable session identity so rotating capability windows keep the cache
// warm while isolating distinct sessions without writing raw tokens into sessionStorage keys
function sessionFingerprint(sessionToken: string): string {
    const identity = sessionIdentity(sessionToken)
    let hash = 0xcbf29ce484222325n
    const prime = 0x100000001b3n
    const mask = 0xffffffffffffffffn
    for (let index = 0; index < identity.length; index++) {
        hash ^= BigInt(identity.charCodeAt(index))
        hash = (hash * prime) & mask
    }
    return hash.toString(16).padStart(16, "0")
}
const cacheKey = (sessionToken: string, serverId: string) =>
    `${CATALOG_CACHE_PREFIX}${sessionFingerprint(sessionToken)}:${serverId}`

function validCatalog(value: unknown, serverId: string): value is DashboardCatalog {
    if (!value || typeof value !== "object") return false
    const record = value as Partial<DashboardCatalog>
    return record.serverId === serverId && Array.isArray(record.channels) && Array.isArray(record.roles)
}
interface CachedCatalogEntry {
    catalog: DashboardCatalog
    at: number
    fresh: boolean
}
function readCachedCatalog(sessionToken: string, serverId: string, now: number): CachedCatalogEntry | undefined {
    const store = catalogStorage()
    if (!store || !sessionToken || !serverId) return undefined
    const key = cacheKey(sessionToken, serverId)
    try {
        const raw = store.getItem(key)
        if (!raw) return undefined
        const parsed = JSON.parse(raw) as { at?: unknown; catalog?: unknown }
        if (typeof parsed.at !== "number" || !Number.isFinite(parsed.at) || now - parsed.at > CATALOG_CACHE_TTL_MS) {
            store.removeItem(key)
            return undefined
        }
        if (!validCatalog(parsed.catalog, serverId)) {
            store.removeItem(key)
            return undefined
        }
        return {
            catalog: parsed.catalog,
            at: parsed.at,
            fresh: now - parsed.at < CATALOG_FRESH_MS,
        }
    } catch {
        try {
            store.removeItem(key)
        } catch {}
        return undefined
    }
}
function writeCachedCatalog(sessionToken: string, serverId: string, catalog: DashboardCatalog, now: number): void {
    const store = catalogStorage()
    if (!store || !sessionToken || !serverId) return
    const key = cacheKey(sessionToken, serverId)
    const raw = JSON.stringify({ at: now, catalog })
    if (raw.length > MAX_CATALOG_BYTES) {
        try {
            store.removeItem(key)
        } catch {}
        return
    }
    try {
        store.setItem(key, raw)
        const stored: Array<{ key: string; at: number }> = []
        for (let index = 0; index < store.length; index++) {
            const candidate = store.key(index)
            if (!candidate?.startsWith(CATALOG_CACHE_PREFIX)) continue
            let at = 0
            try {
                const parsed = JSON.parse(store.getItem(candidate) ?? "{}") as { at?: unknown }
                if (typeof parsed.at === "number" && Number.isFinite(parsed.at)) at = parsed.at
            } catch {}
            stored.push({ key: candidate, at })
        }
        stored.sort((a, b) => b.at - a.at)
        for (const stale of stored.slice(MAX_CACHED_CATALOGS)) store.removeItem(stale.key)
    } catch {
        try {
            store.removeItem(key)
        } catch {}
    }
}
// Incremented on clearCatalogCache() so late in-flight responses from a previous session never repopulate cleared storage
let catalogCacheGeneration = 0

/** Removes all cached channel and role catalogs from this tab's sessionStorage, called at sign-out */
export function clearCatalogCache(): void {
    catalogCacheGeneration += 1
    const store = catalogStorage()
    if (!store) return
    const keys: string[] = []
    for (let index = 0; index < store.length; index++) {
        const key = store.key(index)
        if (isCatalogStorageKey(key)) keys.push(key!)
    }
    for (const key of keys) store.removeItem(key)
}

/** Removes cached catalogs belonging to any other session from this tab's sessionStorage */
export function clearOtherCatalogCaches(sessionToken: string): void {
    const store = catalogStorage()
    if (!store || !sessionToken) return
    const keepPrefix = `${CATALOG_CACHE_PREFIX}${sessionFingerprint(sessionToken)}:`
    const keys: string[] = []
    for (let index = 0; index < store.length; index++) {
        const key = store.key(index)
        if (isCatalogStorageKey(key) && !key!.startsWith(keepPrefix)) keys.push(key!)
    }
    for (const key of keys) store.removeItem(key)
}

/** The server's channels and roles, served from sessionStorage with a fresh short-TTL hit (zero backend call) and
 *  stale-while-revalidate when older. They never poll. Manual refresh bypasses the cache and makes one call on request,
 *  waiting if called again within CATALOG_REFRESH_MS */
export function useCatalog(
    client: ConvexReactClient | undefined,
    sessionToken: string,
    serverId: string,
    accessAvailable: boolean,
    clock: CatalogClock = systemClock,
): CatalogState {
    const sessionKey = sessionIdentity(sessionToken)
    const [state, setState] = useState<{
        serverId: string
        sessionKey: string
        catalog?: DashboardCatalog | undefined
        loading: boolean
        refreshing: boolean
        error: boolean
        refreshed: boolean
        waiting: boolean
    }>({
        serverId: "",
        sessionKey: "",
        loading: false,
        refreshing: false,
        error: false,
        refreshed: false,
        waiting: false,
    })
    const call = useRef<{
        client: ConvexReactClient | undefined
        serverId: string
        sessionKey: string
        id: number
        startedAt: number
        inFlight: boolean
        cancel: (() => void) | undefined
    }>({
        client: undefined,
        serverId: "",
        sessionKey: "",
        id: 0,
        startedAt: -Infinity,
        inFlight: false,
        cancel: undefined,
    })
    const timer = useRef<unknown>(undefined)
    const scope = useRef({ client, sessionToken, sessionKey, serverId, accessAvailable })
    scope.current = { client, sessionToken, sessionKey, serverId, accessAvailable }

    // Hydrate warm sessionStorage catalogs before paint so SSR and initial client hydration never diverge
    useIsomorphicLayoutEffect(() => {
        if (!serverId || !accessAvailable) return
        const cached = readCachedCatalog(sessionKey, serverId, clock.now())
        if (!cached) return
        setState((current) => {
            if (
                current.serverId === serverId &&
                current.sessionKey === sessionKey &&
                current.catalog &&
                !current.loading &&
                !current.refreshing &&
                !current.waiting &&
                !current.error
            ) {
                return current
            }
            return {
                serverId,
                sessionKey,
                catalog: cached.catalog,
                loading: false,
                refreshing: false,
                error: false,
                refreshed: false,
                waiting: false,
            }
        })
    }, [sessionKey, serverId, accessAvailable, clock])

    const load = useCallback(
        (refresh: boolean) => {
            const { client, sessionToken, sessionKey, serverId } = scope.current
            if (!client) return
            const previousCancel = call.current.cancel
            call.current.cancel = undefined
            previousCancel?.()
            const id = call.current.id + 1
            const clearGeneration = catalogCacheGeneration
            const request = fetchCatalogDeduped(client, sessionToken, serverId, refresh, clock)
            call.current = {
                client,
                serverId,
                sessionKey,
                id,
                startedAt: clock.now(),
                inFlight: true,
                cancel: request.cancel,
            }
            setState((current) =>
                current.serverId === serverId && current.sessionKey === sessionKey
                    ? { ...current, loading: !current.catalog, refreshing: refresh, refreshed: false, waiting: false }
                    : {
                          serverId,
                          sessionKey,
                          loading: true,
                          refreshing: false,
                          error: false,
                          refreshed: false,
                          waiting: false,
                      },
            )
            void request.promise.then(
                (result) => {
                    if (call.current.id !== id) return
                    call.current.inFlight = false
                    call.current.cancel = undefined
                    if (catalogCacheGeneration !== clearGeneration) {
                        setState((current) =>
                            current.serverId === serverId && current.sessionKey === sessionKey
                                ? { ...current, loading: false, refreshing: false, waiting: false }
                                : current,
                        )
                        return
                    }
                    writeCachedCatalog(sessionToken, serverId, result, clock.now())
                    setState({
                        serverId,
                        sessionKey,
                        catalog: result,
                        loading: false,
                        refreshing: false,
                        error: false,
                        refreshed: refresh,
                        waiting: false,
                    })
                },
                () => {
                    if (call.current.id !== id) return
                    call.current.inFlight = false
                    call.current.cancel = undefined
                    if (catalogCacheGeneration !== clearGeneration) {
                        setState((current) =>
                            current.serverId === serverId && current.sessionKey === sessionKey
                                ? { ...current, loading: false, refreshing: false, waiting: false }
                                : current,
                        )
                        return
                    }
                    setState((current) => ({
                        ...current,
                        loading: false,
                        refreshing: false,
                        waiting: false,
                        error: true,
                        refreshed: false,
                    }))
                },
            )
        },
        [clock],
    )
    useEffect(() => {
        clock.clearTimeout(timer.current)
        timer.current = undefined
        let freshHit = false
        const scopeChanged = call.current.serverId !== serverId || call.current.sessionKey !== sessionKey
        const clientChanged = call.current.client !== client
        // A new server, session, or client checks sessionStorage first: fresh hits skip Convex, stale hits revalidate once
        if (scopeChanged || clientChanged) {
            const previousCancel = call.current.cancel
            call.current.cancel = undefined
            previousCancel?.()
            const cached =
                serverId && accessAvailable ? readCachedCatalog(sessionKey, serverId, clock.now()) : undefined
            freshHit = Boolean(cached?.fresh)
            call.current = {
                client,
                serverId,
                sessionKey,
                id: call.current.id + 1,
                startedAt: freshHit && cached ? cached.at : -Infinity,
                inFlight: false,
                cancel: undefined,
            }
            setState((current) => {
                const sameScope = current.serverId === serverId && current.sessionKey === sessionKey
                const preservedCatalog = sameScope && current.catalog ? current.catalog : cached?.catalog
                if (
                    sameScope &&
                    preservedCatalog &&
                    current.catalog === preservedCatalog &&
                    !current.loading &&
                    !current.refreshing &&
                    !current.error &&
                    !current.waiting
                ) {
                    return current
                }
                return {
                    serverId,
                    sessionKey,
                    catalog: preservedCatalog,
                    loading: Boolean(serverId && accessAvailable && !preservedCatalog),
                    refreshing: false,
                    error: false,
                    refreshed: false,
                    waiting: false,
                }
            })
        } else if (!accessAvailable) {
            setState((current) =>
                current.loading || current.refreshing || current.waiting
                    ? { ...current, loading: false, refreshing: false, waiting: false }
                    : current,
            )
        } else if (serverId && accessAvailable && call.current.startedAt === -Infinity && !call.current.inFlight) {
            const cached = readCachedCatalog(sessionKey, serverId, clock.now())
            if (cached) {
                freshHit = cached.fresh
                if (cached.fresh) call.current.startedAt = cached.at
                setState((current) =>
                    current.serverId === serverId &&
                    current.sessionKey === sessionKey &&
                    current.catalog &&
                    !current.loading &&
                    !current.refreshing &&
                    !current.waiting &&
                    !current.error
                        ? current
                        : {
                              ...current,
                              serverId,
                              sessionKey,
                              catalog: cached.catalog,
                              loading: false,
                              refreshing: false,
                              waiting: false,
                              error: false,
                          },
                )
            } else {
                setState((current) =>
                    current.refreshing || current.waiting ? { ...current, refreshing: false, waiting: false } : current,
                )
            }
        } else if (!call.current.inFlight) {
            setState((current) =>
                current.refreshing || current.waiting ? { ...current, refreshing: false, waiting: false } : current,
            )
        }
        if (client && serverId && accessAvailable && !freshHit && call.current.startedAt === -Infinity) {
            load(false)
        }
        return () => {
            clock.clearTimeout(timer.current)
            timer.current = undefined
            const activeCancel = call.current.cancel
            call.current.cancel = undefined
            if (activeCancel || call.current.inFlight) {
                call.current.id += 1
                if (call.current.inFlight) {
                    call.current.inFlight = false
                    call.current.startedAt = -Infinity
                }
                activeCancel?.()
            }
        }
    }, [client, sessionKey, serverId, accessAvailable, load, clock])
    const refresh = useCallback(() => {
        const { client, sessionKey, serverId, accessAvailable } = scope.current
        if (
            !client ||
            !serverId ||
            !accessAvailable ||
            call.current.client !== client ||
            call.current.serverId !== serverId ||
            call.current.sessionKey !== sessionKey ||
            call.current.inFlight ||
            timer.current !== undefined
        )
            return
        const wait = call.current.startedAt + CATALOG_REFRESH_MS - clock.now()
        if (wait <= 0) {
            load(true)
            return
        }
        setState((current) => ({ ...current, waiting: true }))
        timer.current = clock.setTimeout(() => {
            timer.current = undefined
            if (
                scope.current.client &&
                scope.current.serverId === serverId &&
                scope.current.sessionKey === sessionKey &&
                scope.current.accessAvailable
            )
                load(true)
            else setState((current) => ({ ...current, waiting: false }))
        }, wait)
    }, [load, clock])
    const current = state.serverId === serverId && state.sessionKey === sessionKey ? state : undefined
    const catalog = current?.catalog
    const loading = catalog ? false : (current?.loading ?? Boolean(serverId && accessAvailable))
    return {
        catalog,
        loading,
        error: current?.error ?? false,
        refreshing: Boolean(current?.refreshing || current?.waiting),
        refreshed: current?.refreshed ?? false,
        busy: Boolean(loading || current?.refreshing || current?.waiting),
        refresh,
    }
}

const CatalogRefreshContext = createContext<CatalogRefresh | undefined>(undefined)
export const CatalogRefreshProvider = CatalogRefreshContext.Provider
export const useCatalogRefresh = () => useContext(CatalogRefreshContext)

/** Calls back once when the person comes back to this tab after opening the bot invitation in another tab */
export function useInviteReturn(onReturn: () => void) {
    const pending = useRef(false),
        callback = useRef(onReturn)
    callback.current = onReturn
    useEffect(() => {
        const back = () => {
            if (pending.current && document.visibilityState !== "hidden") {
                pending.current = false
                callback.current()
            }
        }
        document.addEventListener("visibilitychange", back)
        window.addEventListener("focus", back)
        return () => {
            document.removeEventListener("visibilitychange", back)
            window.removeEventListener("focus", back)
        }
    }, [])
    return useCallback(() => {
        pending.current = true
    }, [])
}
