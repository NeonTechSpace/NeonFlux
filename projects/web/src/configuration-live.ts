import { useEffect, useRef, useState } from "react"
import type { ConvexReactClient } from "convex/react"
import type {
    DashboardConfigurationCollection,
    DashboardConfigurationCursors,
    DashboardConfigurationFamily,
    DashboardConfigurationSnapshot,
} from "@neonflux/backend/dashboard-contracts"
import { dashboardApi, sessionIdentity } from "./dashboard-api"
import { registerLiveCacheCleaner, useRetries } from "./live-query"

const CONFIG_CACHE_TTL_MS = 2 * 60 * 1000
const MAX_CACHED_CONFIGS_PER_CLIENT = 64

type ConfigCache = Map<string, { data: DashboardConfigurationSnapshot; at: number }>
const configCaches = new WeakMap<ConvexReactClient, ConfigCache>()

function readCachedConfig(client: ConvexReactClient, cacheKey: string): DashboardConfigurationSnapshot | undefined {
    const cache = configCaches.get(client)
    const entry = cache?.get(cacheKey)
    if (!entry) return undefined
    if (Date.now() - entry.at > CONFIG_CACHE_TTL_MS) {
        cache?.delete(cacheKey)
        return undefined
    }
    return entry.data
}

function writeCachedConfig(client: ConvexReactClient, cacheKey: string, data: DashboardConfigurationSnapshot): void {
    let cache = configCaches.get(client)
    if (!cache) {
        cache = new Map()
        configCaches.set(client, cache)
    }
    cache.delete(cacheKey)
    cache.set(cacheKey, { data, at: Date.now() })
    while (cache.size > MAX_CACHED_CONFIGS_PER_CLIENT) {
        const oldest = cache.keys().next().value
        if (oldest === undefined) break
        cache.delete(oldest)
    }
}

function dropCachedConfig(client: ConvexReactClient, cacheKey: string): void {
    configCaches.get(client)?.delete(cacheKey)
}

/** Drops all cached configuration snapshots for a client, called on sign-out or session change */
export function clearConfigurationCache(client: ConvexReactClient): void {
    configCaches.delete(client)
}

registerLiveCacheCleaner(clearConfigurationCache)

function unique<T>(rows: T[], key: (row: T) => string): T[] {
    return [...new Map(rows.map((row) => [key(row), row])).values()]
}
type FamilyData<F extends DashboardConfigurationFamily> = Extract<DashboardConfigurationSnapshot, { family: F }>["data"]
type RowIdentities = {
    [F in DashboardConfigurationFamily]?: {
        [K in keyof FamilyData<F> & DashboardConfigurationCollection]?: (
            row: NonNullable<FamilyData<F>[K]> extends readonly (infer Row)[] ? Row : never,
        ) => string
    }
}
/** The collections each family pages, with what identifies a row in each. Page merging and removed-row retention read it */
const rowIdentities = {
    responses: { definitions: (row) => `${row.kind}:${row.name}` },
    moderation: { rules: (row) => `rule:${row.name}`, watchlist: (row) => `watchlist:${row.userId}` },
    publishing: { drafts: (row) => `${row.kind}:${row.name}`, posts: (row) => `post:${row.postNo}` },
    tickets: { categories: (row) => row.name },
    milestones: { routes: (row) => row.kind },
    suggestions: { suggestions: (row) => `suggestion:${row.suggestionNo}` },
    cleanup: { policies: (row) => row.channelId },
    events: { events: (row) => String(row.eventNo) },
    schedules: { schedules: (row) => String(row.scheduleNo) },
    giveaways: { giveaways: (row) => `giveaway:${row.giveawayNo}` },
} satisfies RowIdentities
/** The identities of a family's paged collections, by collection name */
export const identitiesOf = (family: DashboardConfigurationFamily) =>
    // oxlint-disable-next-line typescript/no-explicit-any -- Each family's rows have their own type, and only any lets a parameter accept all of them
    (rowIdentities as Partial<Record<string, Record<string, (row: any) => string>>>)[family]
/** A snapshot's data by collection name */
const collectionsOf = (snapshot: DashboardConfigurationSnapshot) =>
    snapshot.data as Record<string, unknown[] | undefined>
function mergePages(
    first: DashboardConfigurationSnapshot,
    all: DashboardConfigurationSnapshot[],
): DashboardConfigurationSnapshot {
    const identities = identitiesOf(first.family)
    if (!identities) return first
    const data = { ...first.data } as Record<string, unknown[]>
    for (const [collection, identity] of Object.entries(identities)) {
        const merged = unique(
            all.flatMap((page) => (page.family === first.family ? (collectionsOf(page)[collection] ?? []) : [])),
            identity,
        )
        if (merged.length || collectionsOf(first)[collection] !== undefined) data[collection] = merged
    }
    return { ...first, data } as DashboardConfigurationSnapshot
}
/** The most later pages of one collection that stay loaded and live beside the first page. Loading another drops the earliest of them */
export const PAGE_WINDOW = 4
// A collection's loaded later pages: from is the cursor of the earliest one, or undefined when they follow the first page
type PageWindow = { from?: string | undefined; pages: number }
export function useConfigurationState(
    client: ConvexReactClient,
    sessionToken: string,
    serverId: string,
    family: DashboardConfigurationFamily,
) {
    const sessionScope = sessionIdentity(sessionToken)
    const scopeKey = `${sessionScope}:${serverId}:${family}`
    const [state, setState] = useState<{
        client: ConvexReactClient
        scopeKey: string
        remote?: DashboardConfigurationSnapshot | undefined
        fresh: boolean
        error: boolean
    }>(() => {
        const cached = readCachedConfig(client, scopeKey)
        return cached
            ? { client, scopeKey, remote: cached, fresh: false, error: false }
            : { client, scopeKey, fresh: false, error: false }
    })
    const [paging, setPaging] = useState<{
        client: ConvexReactClient
        scopeKey: string
        windows: Partial<Record<DashboardConfigurationCollection, PageWindow>>
    }>({ client, scopeKey, windows: {} })
    const [loadingPage, setLoadingPage] = useState(false)
    const loadingPageRef = useRef(false)
    // Tracks the last fully settled (client, scopeKey, paging window) so 3m capability token rotation resubscribes silently
    const settledScopeRef = useRef<{ client: ConvexReactClient; scopeKey: string; key: string } | undefined>(undefined)
    // The cursor of each loaded later page, so the window can move one page on
    const chains = useRef<Partial<Record<DashboardConfigurationCollection, string[]>>>({})
    const windows = paging.client === client && paging.scopeKey === scopeKey ? paging.windows : {}
    const key = JSON.stringify(windows),
        retries = useRetries(state.error)
    useEffect(() => {
        chains.current = {}
        loadingPageRef.current = false
        settledScopeRef.current = undefined
        setPaging((current) =>
            current.client === client && current.scopeKey === scopeKey ? current : { client, scopeKey, windows: {} },
        )
        setLoadingPage(false)
        const cached = readCachedConfig(client, scopeKey)
        if (cached) {
            setState((current) =>
                current.client === client && current.scopeKey === scopeKey && current.remote !== undefined
                    ? current
                    : { client, scopeKey, remote: cached, fresh: false, error: false },
            )
        } else {
            setState((current) =>
                current.client === client && current.scopeKey === scopeKey
                    ? current
                    : { client, scopeKey, fresh: false, error: false },
            )
        }
    }, [client, scopeKey])
    useEffect(() => {
        let disposed = false,
            pending = false,
            silentResubscribe =
                settledScopeRef.current !== undefined &&
                settledScopeRef.current.client === client &&
                settledScopeRef.current.scopeKey === scopeKey &&
                settledScopeRef.current.key === key
        const subscriptions = new Map<
            string,
            { watch: ReturnType<ConvexReactClient["watchQuery"]>; unsubscribe?: () => void }
        >()
        function schedule() {
            if (!disposed && !pending) {
                pending = true
                queueMicrotask(() => {
                    pending = false
                    if (!disposed) update()
                })
            }
        }
        function read(cursors: DashboardConfigurationCursors, used: Set<string>) {
            const id = JSON.stringify(cursors)
            used.add(id)
            let subscription = subscriptions.get(id)
            if (!subscription) {
                const watch = client.watchQuery(dashboardApi.configurationSnapshot, {
                    sessionToken,
                    serverId,
                    family,
                    ...(Object.keys(cursors).length ? { cursors } : {}),
                })
                subscription = { watch }
                subscriptions.set(id, subscription)
                subscription.unsubscribe = watch.onUpdate(schedule)
            }
            const result = subscription.watch.localQueryResult() as DashboardConfigurationSnapshot | undefined
            if (result && (result.family !== family || result.serverId !== serverId))
                throw new Error("Configuration scope changed")
            return result
        }
        function update() {
            try {
                const used = new Set<string>(),
                    first = read({}, used)
                if (!first) return
                writeCachedConfig(client, scopeKey, first)
                const all = [first],
                    nextCursors: DashboardConfigurationCursors = { ...first.nextCursors },
                    cursors: typeof chains.current = {}
                for (const collection of Object.keys(windows) as DashboardConfigurationCollection[]) {
                    const window = windows[collection]!,
                        chain: string[] = (cursors[collection] = [])
                    let cursor = window.from ?? first.nextCursors?.[collection]
                    for (let depth = 0; depth < window.pages; depth++) {
                        if (!cursor) {
                            delete nextCursors[collection]
                            break
                        }
                        const result = read({ [collection]: cursor }, used)
                        if (!result || result.configRevision !== first.configRevision) {
                            if (!silentResubscribe) {
                                loadingPageRef.current = true
                                setLoadingPage(true)
                            }
                            return
                        }
                        all.push(result)
                        chain.push(cursor)
                        cursor = result.nextCursors?.[collection]
                        if (cursor) nextCursors[collection] = cursor
                        else delete nextCursors[collection]
                    }
                }
                chains.current = cursors
                for (const [id, subscription] of subscriptions)
                    if (!used.has(id)) {
                        subscription.unsubscribe?.()
                        subscriptions.delete(id)
                    }
                silentResubscribe = false
                settledScopeRef.current = { client, scopeKey, key }
                setState({
                    client,
                    scopeKey,
                    remote: { ...mergePages(first, all), nextCursors },
                    fresh: true,
                    error: false,
                })
                loadingPageRef.current = false
                setLoadingPage(false)
            } catch {
                silentResubscribe = false
                dropCachedConfig(client, scopeKey)
                setState((current) =>
                    current.client === client && current.scopeKey === scopeKey
                        ? { ...current, fresh: false, error: true }
                        : { client, scopeKey, fresh: false, error: true },
                )
                loadingPageRef.current = false
                setLoadingPage(false)
            }
        }
        update()
        return () => {
            disposed = true
            subscriptions.forEach((subscription) => subscription.unsubscribe?.())
        }
    }, [client, sessionToken, serverId, family, scopeKey, key, retries])
    const sameScope = state.client === client && state.scopeKey === scopeKey
    const remote = sameScope ? state.remote : readCachedConfig(client, scopeKey)
    const fresh = sameScope ? state.fresh : false
    const error = sameScope ? state.error : false
    function loadPage(collection: DashboardConfigurationCollection, cursor?: string) {
        if (!cursor || loadingPageRef.current || loadingPage || cursor !== remote?.nextCursors?.[collection]) return
        loadingPageRef.current = true
        setLoadingPage(true)
        setPaging((current) => {
            const activeWindows = current.client === client && current.scopeKey === scopeKey ? current.windows : {}
            const window = activeWindows[collection] ?? { pages: 0 }
            // A full window moves on by one page, so loaded pages, and their live queries, stay bounded
            return {
                client,
                scopeKey,
                windows: {
                    ...activeWindows,
                    [collection]:
                        window.pages < PAGE_WINDOW
                            ? { ...window, pages: window.pages + 1 }
                            : { from: chains.current[collection]?.[1] ?? cursor, pages: window.pages },
                },
            }
        })
    }
    /** Shows a collection from its first page again */
    function firstPages(collection: DashboardConfigurationCollection) {
        setPaging((current) => {
            if (current.client !== client || current.scopeKey !== scopeKey) return { client, scopeKey, windows: {} }
            const { [collection]: _, ...rest } = current.windows
            return { client, scopeKey, windows: rest }
        })
    }
    // Collections whose earlier later pages were dropped from the window
    const skipped = (Object.keys(windows) as DashboardConfigurationCollection[]).filter(
        (collection) => windows[collection]?.from !== undefined,
    )
    // start changes only when a window moves or returns to the first page, which removes rows on purpose
    return {
        remote,
        fresh,
        error,
        loadingPage,
        loadPage,
        skipped,
        firstPages,
        start: JSON.stringify(skipped.map((collection) => [collection, windows[collection]!.from])),
    }
}
