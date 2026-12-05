import {
    DashboardCatalogAnswerResult,
    DashboardCatalogReadyResult,
    type DashboardCatalogFailure,
    type DashboardCatalogSnapshot,
} from "@neonflux/contracts/dashboard"
import { Effect, Schema } from "effect"
import { createBackendRequest } from "./backend-http.ts"
import type { BackendConfig } from "./config.ts"

export type DashboardCatalogAnswer =
    { ok: true; snapshot: DashboardCatalogSnapshot } | { ok: false; failure: DashboardCatalogFailure }

/** Backend client for on-demand dashboard channel and role catalog reads */
export function createDashboardCatalogStore(backend: BackendConfig) {
    const request = createBackendRequest(backend)
    return {
        ready: (serverId: string) =>
            request("/dashboard-catalog/ready", { serverId }).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(DashboardCatalogReadyResult)),
            ),
        answer: (serverId: string, userId: string, requestedAt: number, answer: DashboardCatalogAnswer) =>
            request("/dashboard-catalog/answer", {
                originServerId: serverId,
                serverId,
                userId,
                requestedAt,
                ...answer,
            }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(DashboardCatalogAnswerResult))),
    }
}

export type DashboardCatalogStore = ReturnType<typeof createDashboardCatalogStore>
