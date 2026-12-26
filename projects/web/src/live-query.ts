import type { ConvexReactClient } from "convex/react"
import { getFunctionName, type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server"
import { useEffect, useState } from "react"
import { sessionIdentity } from "./dashboard-api"

const LIVE_CACHE_TTL_MS = 2 * 60 * 1000
const MAX_CACHED_QUERIES_PER_CLIENT = 64

type QueryCache = Map<string, { data: unknown; at: number }>
const liveCaches = new WeakMap<ConvexReactClient, QueryCache>()
type LiveCacheCleaner = (client: ConvexReactClient) => void
const cacheCleaners = new Set<LiveCacheCleaner>()

function queryCacheKey(query: FunctionReference<"query">, argsKey: string): string | undefined {
    try {
        return `${getFunctionName(query)}:${argsKey}`
    } catch {
        return undefined
    }
}
function readCachedQuery<T>(client: ConvexReactClient, cacheKey: string | undefined): T | undefined {
    if (!cacheKey) return undefined
    const cache = liveCaches.get(client)
    const entry = cache?.get(cacheKey)
    if (!entry) return undefined
    if (Date.now() - entry.at > LIVE_CACHE_TTL_MS) {
        cache?.delete(cacheKey)
        return undefined
    }
    return entry.data as T
}
function writeCachedQuery(client: ConvexReactClient, cacheKey: string | undefined, data: unknown): void {
    if (!cacheKey) return
    let cache = liveCaches.get(client)
    if (!cache) {
        cache = new Map()
        liveCaches.set(client, cache)
    }
    cache.delete(cacheKey)
    cache.set(cacheKey, { data, at: Date.now() })
    while (cache.size > MAX_CACHED_QUERIES_PER_CLIENT) {
        const oldest = cache.keys().next().value
        if (oldest === undefined) break
        cache.delete(oldest)
    }
}
function dropCachedQuery(client: ConvexReactClient, cacheKey: string | undefined): void {
    if (!cacheKey) return
    liveCaches.get(client)?.delete(cacheKey)
}
/** Registers a client-scoped cache cleaner called whenever clearLiveQueryCache runs */
export function registerLiveCacheCleaner(cleaner: LiveCacheCleaner): () => void {
    cacheCleaners.add(cleaner)
    return () => {
        cacheCleaners.delete(cleaner)
    }
}
/** Drops all cached live-query snapshots for a client, called on sign-out or session change */
export function clearLiveQueryCache(client: ConvexReactClient): void {
    liveCaches.delete(client)
    for (const cleaner of [...cacheCleaners]) cleaner(client)
}

function sessionScopeOf(args: unknown): string {
    if (!args || typeof args !== "object") return ""
    const token = (args as { sessionToken?: unknown }).sessionToken
    return typeof token === "string" ? sessionIdentity(token) : ""
}

function cacheArgsKey(args: unknown): string {
    if (!args || typeof args !== "object") return JSON.stringify(args)
    const record = args as Record<string, unknown>
    if (typeof record.sessionToken !== "string") return JSON.stringify(args)
    return JSON.stringify({ ...record, sessionToken: sessionIdentity(record.sessionToken) })
}

const failedQueries = new Set<() => void>()
/** Runs every live query again that failed. One that works starts again by itself */
export function retryFailedQueries(): void {
    for (const again of [...failedQueries]) again()
}
/** Counts the retries of a live query. Its subscription starts anew with each */
export function useRetries(failed: boolean): number {
    const [retries, setRetries] = useState(0)
    useEffect(() => {
        if (!failed) return
        const again = () => setRetries((current) => current + 1)
        failedQueries.add(again)
        return () => {
            failedQueries.delete(again)
        }
    }, [failed])
    return retries
}

/** One live Convex subscription for as long as the component is mounted and args is set. Passing undefined subscribes to nothing.
 *  Recently received snapshots stay warm in a client-scoped SWR cache so switching sections paints immediately without waiting.
 *  Rotating session capability windows for the same query and session preserve fresh state while re-subscribing in the background.
 *  When args change within the same signed-in session, the previous result stays until the new one arrives, and current reports whether data matches args.
 *  Changing or clearing session identity drops previous data immediately so another account's rows are never shown */
export function useLiveQuery<Query extends FunctionReference<"query">>(
    client: ConvexReactClient,
    query: Query,
    args: FunctionArgs<Query> | undefined,
) {
    const key = args === undefined ? "" : JSON.stringify(args)
    const sessionScope = args === undefined ? "" : sessionScopeOf(args)
    const normalizedArgsKey = args === undefined ? "" : cacheArgsKey(args)
    const cacheKey = args === undefined ? undefined : queryCacheKey(query, normalizedArgsKey)
    const [state, setState] = useState<{
        client: ConvexReactClient
        key: string
        cacheKey: string | undefined
        normalizedArgsKey: string
        query: Query
        sessionScope: string
        data?: FunctionReturnType<Query>
        fresh: boolean
        error: boolean
    }>(() => {
        const cached = readCachedQuery<FunctionReturnType<Query>>(client, cacheKey)
        return cached !== undefined
            ? {
                  client,
                  key,
                  cacheKey,
                  normalizedArgsKey,
                  query,
                  sessionScope,
                  data: cached,
                  fresh: false,
                  error: false,
              }
            : {
                  client,
                  key: "",
                  cacheKey: undefined,
                  normalizedArgsKey: "",
                  query,
                  sessionScope,
                  fresh: false,
                  error: false,
              }
    })
    const retries = useRetries(state.error)
    useEffect(() => {
        if (args === undefined) {
            setState((current) =>
                current.client === client && current.data === undefined && !current.error && current.key === ""
                    ? current
                    : {
                          client,
                          key: "",
                          cacheKey: undefined,
                          normalizedArgsKey: "",
                          query,
                          sessionScope: "",
                          fresh: false,
                          error: false,
                      },
            )
            return
        }
        const isTokenRotation = (current: typeof state) =>
            current.client === client &&
            current.sessionScope === sessionScope &&
            current.data !== undefined &&
            (cacheKey !== undefined
                ? current.cacheKey === cacheKey
                : current.query === query && current.normalizedArgsKey === normalizedArgsKey)
        const cached = readCachedQuery<FunctionReturnType<Query>>(client, cacheKey)
        if (cached !== undefined) {
            setState((current) => {
                if (
                    current.client === client &&
                    current.key === key &&
                    current.sessionScope === sessionScope &&
                    current.data === cached
                ) {
                    return current
                }
                return {
                    client,
                    key,
                    cacheKey,
                    normalizedArgsKey,
                    query,
                    sessionScope,
                    data: cached,
                    fresh: isTokenRotation(current) ? current.fresh : false,
                    error: false,
                }
            })
        } else {
            setState((current) => {
                if (current.sessionScope !== sessionScope || current.client !== client) {
                    return {
                        client,
                        key: "",
                        cacheKey: undefined,
                        normalizedArgsKey: "",
                        query,
                        sessionScope,
                        fresh: false,
                        error: false,
                    }
                }
                if (isTokenRotation(current)) {
                    return current.key === key ? current : { ...current, key, error: false }
                }
                return current
            })
        }
        const watch = client.watchQuery(query, args)
        const update = () => {
            try {
                const result = watch.localQueryResult()
                if (result !== undefined) {
                    writeCachedQuery(client, cacheKey, result)
                    setState({
                        client,
                        key,
                        cacheKey,
                        normalizedArgsKey,
                        query,
                        sessionScope,
                        data: result,
                        fresh: true,
                        error: false,
                    })
                }
            } catch {
                dropCachedQuery(client, cacheKey)
                setState((current) => ({ ...current, client, sessionScope, fresh: false, error: true }))
            }
        }
        const unsubscribe = watch.onUpdate(update)
        update()
        return unsubscribe
    }, [client, key, sessionScope, cacheKey, normalizedArgsKey, retries])
    const sameSession = args !== undefined && state.client === client && state.sessionScope === sessionScope
    const sameQueryScope =
        sameSession &&
        (state.key === key ||
            (cacheKey !== undefined
                ? state.cacheKey === cacheKey
                : state.query === query && state.normalizedArgsKey === normalizedArgsKey))
    if (sameQueryScope) {
        return {
            data: state.data,
            error: state.error,
            current: state.data !== undefined,
            fresh: state.fresh && state.data !== undefined,
        }
    }
    const cached = args !== undefined ? readCachedQuery<FunctionReturnType<Query>>(client, cacheKey) : undefined
    if (cached !== undefined) {
        return {
            data: cached,
            error: false,
            current: true,
            fresh: false,
        }
    }
    return {
        data: sameSession ? state.data : undefined,
        error: sameSession ? state.error : false,
        current: false,
        fresh: false,
    }
}
