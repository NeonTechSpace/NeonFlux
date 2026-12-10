import { parseOrigin, parseServerScope } from "@neonflux/contracts/service"
import { type DeploymentScope } from "./server-scope.ts"
import { Data, Effect, Redacted } from "effect"
import { parseBackupKey, type BackupKey } from "./backup-crypto.ts"

/**
 * Process configuration. Single mode names its server here, while multi mode has no server until the bot joins one. With a
 * backend, the scope and the website origin are the backend's, adopted at startup. Only without one does the scope come from
 * this environment
 */
export interface BotRootConfig {
    readonly token: Redacted.Redacted<string>
    readonly serverId?: string
    readonly scope?: DeploymentScope
    readonly backend?: BackendConfig
    readonly customStatus?: string
    readonly backupKey?: BackupKey
    readonly websiteUrl?: string
    readonly cacheSnapshotDir?: string
    readonly healthPort?: number
}

/** Configuration of one server runtime */
export interface BotConfig extends BotRootConfig {
    readonly serverId: string
}

export interface BackendConfig {
    /** The Convex deployment URL, normally https://<deployment>.convex.cloud */
    readonly url: string
    readonly serverId?: string
    readonly onScopeDenied?: () => void
    readonly isActive?: () => boolean
    readonly secret: Redacted.Redacted<string>
    /** Replaces the Convex client. Tests pass an in-memory backend */
    readonly client?: BackendClient
    /** Receives the time, on this process's clock, at which work a mutation created becomes due */
    readonly onWorkDue?: (at: number) => void
}

/** Calls the backend's public functions by name. Rejections that carry `data` with a status are backend answers */
export interface BackendClient {
    query(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>
    mutation(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>
    /** Calls onValue with each new result of a query until the returned function stops the subscription */
    subscribe(
        name: string,
        args: Record<string, unknown>,
        onValue: (value: unknown) => void,
        onError: (error: unknown) => void,
        onConnectionChange?: (connected: boolean) => void,
    ): () => void
}

class BotConfigError extends Data.TaggedError("BotConfigError")<{
    readonly message: string
}> {}

// CONVEX_URL names the deployment. Its HTTP Actions URL under .convex.site serves no functions, so it is refused
function deploymentUrl(convexUrl: string): string | undefined {
    const url = parseOrigin(convexUrl)
    return url && !url.hostname.endsWith(".convex.site") ? url.origin : undefined
}

export function readConfig(environment: Readonly<NodeJS.ProcessEnv>) {
    return Effect.gen(function* () {
        const token = environment.FLUXER_BOT_TOKEN?.trim()
        if (!token) {
            return yield* Effect.fail(
                new BotConfigError({
                    message: "Set FLUXER_BOT_TOKEN to the bot token before starting NeonFlux",
                }),
            )
        }

        const convexUrl = environment.CONVEX_URL?.trim()
        const customStatus = environment.NEONFLUX_CUSTOM_STATUS?.trim()
        if (customStatus && (customStatus.length > 128 || /[\u000c\u202e]/.test(customStatus))) {
            return yield* Effect.fail(
                new BotConfigError({
                    message: "Set NEONFLUX_CUSTOM_STATUS to at most 128 characters of normal status text",
                }),
            )
        }
        // The backend derives the key from the secret as written, so surrounding space would make the two keys differ
        const backendSecret = environment.NEONFLUX_BOT_API_SECRET
        let backend: BackendConfig | undefined
        if (convexUrl || backendSecret?.trim()) {
            const url = convexUrl ? deploymentUrl(convexUrl) : undefined
            if (!url) {
                return yield* Effect.fail(
                    new BotConfigError({
                        message: "Set CONVEX_URL to the Convex deployment URL, using HTTPS or local HTTP",
                    }),
                )
            }
            if (!backendSecret || backendSecret.length < 32 || backendSecret !== backendSecret.trim()) {
                return yield* Effect.fail(
                    new BotConfigError({
                        message:
                            "Set NEONFLUX_BOT_API_SECRET to a dedicated backend credential of at least 32 characters, without surrounding spaces",
                    }),
                )
            }
            backend = { url, secret: Redacted.make(backendSecret) }
        }

        // The backend owns the scope, so with one the scope variables are refused unread. Without one they name the one server, and a
        // blank line counts as unset
        const scopeNames = ["NEONFLUX_SERVER_MODE", "NEONFLUX_SERVER_ID"] as const
        const scopeSet = scopeNames.filter((name) => environment[name]?.trim())
        if (backend && scopeSet.length > 0) {
            return yield* Effect.fail(
                new BotConfigError({
                    message: `Remove ${scopeSet.join(" and ")} from the bot environment. With a backend, the server mode and server ID are set only in the Convex deployment`,
                }),
            )
        }
        const scope =
            scopeSet.length === 0
                ? undefined
                : yield* Effect.try({
                      try: () =>
                          parseServerScope(Object.fromEntries(scopeSet.map((name) => [name, environment[name]]))),
                      catch: (error) =>
                          new BotConfigError({
                              message: error instanceof Error ? error.message : "Check server scope configuration",
                          }),
                  })

        if (!backend && scope?.mode !== "single") {
            return yield* Effect.fail(
                new BotConfigError({
                    message: scope
                        ? "Set CONVEX_URL and NEONFLUX_BOT_API_SECRET. Multi mode registers servers through the backend"
                        : "Set CONVEX_URL and NEONFLUX_BOT_API_SECRET, so NeonFlux adopts the backend's server scope. Without a backend, set NEONFLUX_SERVER_ID to the one server",
                }),
            )
        }

        const backupKey = yield* Effect.try({
            try: () => parseBackupKey(environment),
            catch: () =>
                new BotConfigError({
                    message: "Set NEONFLUX_BACKUP_KEY to an independent canonical base64 32-byte recovery key",
                }),
        })
        const rawCacheSnapshotDir = environment.NEONFLUX_CACHE_SNAPSHOT_DIR
        if (
            rawCacheSnapshotDir !== undefined &&
            /[\u0000-\u001f\u007f\u0085\u2028\u2029\u202e]/.test(rawCacheSnapshotDir)
        ) {
            return yield* Effect.fail(
                new BotConfigError({
                    message: "Set NEONFLUX_CACHE_SNAPSHOT_DIR to a directory path without control characters",
                }),
            )
        }
        const cacheSnapshotDir = rawCacheSnapshotDir?.trim()
        const rawHealthPort = environment.NEONFLUX_HEALTH_PORT?.trim()
        let healthPort: number | undefined
        if (rawHealthPort) {
            const parsed = /^\d{1,5}$/.test(rawHealthPort) ? Number(rawHealthPort) : Number.NaN
            if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 65535) {
                return yield* Effect.fail(
                    new BotConfigError({
                        message: "Set NEONFLUX_HEALTH_PORT to a TCP port number from 0 through 65535",
                    }),
                )
            }
            healthPort = parsed
        }
        return {
            token: Redacted.make(token),
            ...(scope?.mode === "single" ? { serverId: scope.serverIds[0]! } : {}),
            ...(scope ? { scope } : {}),
            ...(backend ? { backend } : {}),
            ...(customStatus ? { customStatus } : {}),
            ...(backupKey ? { backupKey } : {}),
            ...(cacheSnapshotDir ? { cacheSnapshotDir } : {}),
            ...(healthPort !== undefined ? { healthPort } : {}),
        } satisfies BotRootConfig
    })
}
