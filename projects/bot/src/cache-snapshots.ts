import {
    createFileCacheSnapshotStore,
    type CacheKind,
    type CacheSnapshot,
    type CacheSnapshotScope,
    type CacheSnapshotStore,
    type CacheSnapshotSyncOptions,
    type MessageCore,
} from "@neontechspace/fluxerly/effect"

/** Snapshots older than one hour are ignored so stale guild structure never outlives long downtime */
export const CACHE_SNAPSHOT_MAX_AGE_MS = 3_600_000

/** Structural community cache categories allowed on disk so personal data never leaves memory */
export const STRUCTURAL_CACHE_KINDS = ["guilds", "channels", "roles"] as const satisfies readonly CacheKind[]

/** File-backed snapshot store that persists and hydrates only structural guild, channel and role entries */
export function createStructuralCacheSnapshotStore(directory: string): CacheSnapshotStore {
    const store = createFileCacheSnapshotStore(directory, { kinds: STRUCTURAL_CACHE_KINDS })
    return Object.freeze({
        async load(scope: CacheSnapshotScope): Promise<CacheSnapshot<MessageCore> | undefined> {
            try {
                return await store.load(scope)
            } catch {
                throw new Error("The warm cache snapshot could not be read")
            }
        },
        async save(scope: CacheSnapshotScope, snapshot: CacheSnapshot<MessageCore>): Promise<void> {
            try {
                await store.save(scope, snapshot)
            } catch {
                throw new Error("The warm cache snapshot could not be written")
            }
        },
    })
}

/**
 * SDK cache.snapshotStore sync configuration when a snapshot directory is set, or undefined when disabled.
 * Fluxerly hydrates before connect (after automatic sharding picks a plan) and persists during shutdown before caches close
 */
export function createCacheSnapshotSync(
    directory: string | undefined,
    maxSnapshotAgeMs: number = CACHE_SNAPSHOT_MAX_AGE_MS,
): CacheSnapshotSyncOptions | undefined {
    if (!directory) return undefined
    return {
        store: createStructuralCacheSnapshotStore(directory),
        kinds: STRUCTURAL_CACHE_KINDS,
        hydrateOnConnect: true,
        persistOnShutdown: true,
        maxSnapshotAgeMs,
    }
}
