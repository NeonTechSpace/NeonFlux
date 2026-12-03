import {
    createFileCacheSnapshotStore,
    type CacheSnapshot,
    type CacheSnapshotEntries,
    type CacheSnapshotScope,
    type CacheSnapshotStore,
    type CacheSnapshotSyncOptions,
    type Client,
    type Message,
    type MessageCore,
} from "@neontechspace/fluxerly/effect"
import { Cause, Effect } from "effect"
import { warnFailure } from "./contained.ts"

/** Snapshots older than one hour are ignored so stale guild structure never outlives long downtime */
export const CACHE_SNAPSHOT_MAX_AGE_MS = 3_600_000

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
}

function snapshotScopeOf(snapshot: CacheSnapshot<MessageCore>): CacheSnapshotScope | undefined {
    if (
        snapshot.totalShards === null ||
        !Number.isSafeInteger(snapshot.totalShards) ||
        snapshot.totalShards < 1 ||
        snapshot.shardIds.length === 0
    )
        return undefined
    return {
        totalShards: snapshot.totalShards,
        shardIds: snapshot.shardIds,
        ...(snapshot.clientFingerprint === undefined ? {} : { clientFingerprint: snapshot.clientFingerprint }),
    }
}

/**
 * Keep only structural community metadata (guilds, channels and roles) plus envelope metadata.
 * Member lists, user profiles, messages, direct messages, expressions and voice states are stripped so no personal data
 * is persisted to or hydrated from disk
 */
export function structuralCacheSnapshot<M extends MessageCore = Message>(
    snapshot: CacheSnapshot<MessageCore>,
): CacheSnapshot<M> {
    const entries: CacheSnapshotEntries<M> = {
        ...(snapshot.entries.guilds === undefined ? {} : { guilds: snapshot.entries.guilds }),
        ...(snapshot.entries.channels === undefined ? {} : { channels: snapshot.entries.channels }),
        ...(snapshot.entries.roles === undefined ? {} : { roles: snapshot.entries.roles }),
    }
    return {
        version: snapshot.version,
        exportedAt: snapshot.exportedAt,
        totalShards: snapshot.totalShards,
        shardIds: snapshot.shardIds,
        messageFields: snapshot.messageFields,
        ...(snapshot.clientFingerprint === undefined ? {} : { clientFingerprint: snapshot.clientFingerprint }),
        ...(snapshot.shardSessions === undefined ? {} : { shardSessions: snapshot.shardSessions }),
        completeRoleGuildIds: snapshot.completeRoleGuildIds,
        ...(snapshot.completeChannelGuildIds === undefined
            ? {}
            : { completeChannelGuildIds: snapshot.completeChannelGuildIds }),
        entries,
    }
}

/** File-backed snapshot store that persists and hydrates only structural guild, channel and role entries */
export function createStructuralCacheSnapshotStore(directory: string): CacheSnapshotStore {
    const store = createFileCacheSnapshotStore(directory)
    return Object.freeze({
        async load(scope: CacheSnapshotScope): Promise<CacheSnapshot<MessageCore> | undefined> {
            let loaded: CacheSnapshot<MessageCore> | undefined
            try {
                loaded = await store.load(scope)
            } catch {
                throw new Error("The warm cache snapshot could not be read")
            }
            if (loaded === undefined) return undefined
            if (!isRecord(loaded) || !isRecord(loaded.entries)) return loaded
            return structuralCacheSnapshot<MessageCore>(loaded)
        },
        async save(scope: CacheSnapshotScope, snapshot: CacheSnapshot<MessageCore>): Promise<void> {
            try {
                await store.save(scope, structuralCacheSnapshot<MessageCore>(snapshot))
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
        hydrateOnConnect: true,
        persistOnShutdown: true,
        maxSnapshotAgeMs,
    }
}

function containSnapshotWork(effect: Effect.Effect<void, unknown>, warning: string): Effect.Effect<void> {
    return effect.pipe(
        Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
                ? Effect.failCause(Cause.fromReasons(cause.reasons.filter((reason) => reason._tag !== "Fail")))
                : warnFailure(warning, cause),
        ),
    )
}

/** Hydrate structural guild, channel and role entries from disk into a client, logging a warning instead of failing */
export function restoreCacheSnapshot(
    client: Client,
    directory: string | undefined,
    maxAgeMs: number = CACHE_SNAPSHOT_MAX_AGE_MS,
): Effect.Effect<void> {
    if (!directory) return Effect.void
    return containSnapshotWork(
        Effect.gen(function* () {
            if (client.state === "Closing" || client.state === "Closed") {
                yield* Effect.logWarning("Warm cache snapshot skipped because the client is closed")
                return
            }
            const scope = snapshotScopeOf(client.cache.exportSnapshot())
            if (!scope) {
                yield* Effect.logWarning("Warm cache snapshot skipped before shard plan is assigned")
                return
            }
            const store = createStructuralCacheSnapshotStore(directory)
            const loaded = yield* Effect.tryPromise(() => store.load(scope))
            if (loaded === undefined) {
                yield* Effect.logWarning("Warm cache snapshot not found, continuing with empty caches")
                return
            }
            if (!isRecord(loaded) || !isRecord(loaded.entries)) {
                yield* Effect.logWarning("Warm cache snapshot skipped: Invalid cache snapshot entries")
                return
            }
            const report = client.cache.importSnapshot(structuralCacheSnapshot<Message>(loaded), { maxAgeMs })
            if (report.rejected) {
                yield* Effect.logWarning(
                    report.reason ? `Warm cache snapshot skipped: ${report.reason}` : "Warm cache snapshot skipped",
                )
            }
        }),
        "Warm cache snapshot could not be loaded",
    )
}

/** Persist structural guild, channel and role entries from a client to disk, logging a warning instead of failing */
export function persistCacheSnapshot(client: Client, directory: string | undefined): Effect.Effect<void> {
    if (!directory) return Effect.void
    return containSnapshotWork(
        Effect.gen(function* () {
            if (client.state === "Closing" || client.state === "Closed") {
                yield* Effect.logWarning("Warm cache snapshot skipped because the client is closed")
                return
            }
            const snapshot = structuralCacheSnapshot<MessageCore>(client.cache.exportSnapshot())
            const scope = snapshotScopeOf(snapshot)
            if (!scope) {
                yield* Effect.logWarning("Warm cache snapshot skipped before shard plan is assigned")
                return
            }
            const store = createStructuralCacheSnapshotStore(directory)
            yield* Effect.tryPromise(() => store.save(scope, snapshot))
        }),
        "Warm cache snapshot could not be saved",
    )
}
