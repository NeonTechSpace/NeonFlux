import { Data, Effect, Schema } from "effect"
import {
    ServiceInstallation,
    ServiceInstallationPage,
    ServiceStartup,
    parseServerScope,
    type ServiceInstallationRequest,
    type ServiceInstallationsListRequest,
} from "@neonflux/contracts/service"
import type { BackendConfig, BotConfig, BotRootConfig } from "./config.ts"
import type { DeploymentScope } from "./server-scope.ts"
import { createBackendRequest, NOT_DEPLOYED, type BackendRequestError } from "./backend-http.ts"
import { createAfkStore } from "./afk-store.ts"
import { createResponseStore } from "./responses-store.ts"
import { createModerationStore } from "./moderation-store.ts"
import { createPublishingStore } from "./publishing-store.ts"
import { createRolesStore } from "./roles-store.ts"
import { createGreetingsStore } from "./welcome-store.ts"
import { createTicketStore } from "./ticket-store.ts"
import { createLevelingStore } from "./level-store.ts"
import { createEventsStore } from "./event-store.ts"
import { createSchedulesStore } from "./schedule-store.ts"
import { createMilestonesStore } from "./milestone-store.ts"
import { createSuggestionsStore } from "./suggestion-store.ts"
import { createCleanupStore } from "./cleanup-store.ts"
import { createMetadataLogsStore } from "./metadata-log-store.ts"
import { createBackupStore } from "./backup-store.ts"
import { createServerExportStore } from "./server-export-store.ts"
import { createGeneralSettingsStore } from "./general-settings.ts"
import { createAnalyticsStore } from "./analytics-store.ts"
import { createVoiceStore } from "./voice-store.ts"
import { createRolePickerStore } from "./rolepicker-store.ts"
import { createSetupStore } from "./setup-check.ts"
import { createStickyStore } from "./sticky-store.ts"
import { createSidebarStore } from "./sidebar-store.ts"
import { createMemberListStore } from "./memberlist-store.ts"
import { createPrivateDataStore } from "./private-data.ts"
import { createTemporaryRoleStore } from "./temprole-store.ts"
import { createAlertsStore } from "./alerts-store.ts"
import { createAntiNukeStore } from "./antinuke-store.ts"
import { createLockdownStore } from "./lockdown-store.ts"
import { createJailStore } from "./jail-store.ts"
import { createRightsStore } from "./rights-store.ts"
import { createHelpDeskStore } from "./helpdesk-store.ts"
import { createOnboardingStore } from "./onboarding-store.ts"
import { createPresetStore } from "./preset-store.ts"
import { createLfgStore } from "./lfg-store.ts"
import { createYoutubeStore } from "./youtube-store.ts"
import { createTwitchStore } from "./twitch-store.ts"
import { createFeedStore } from "./feed-store.ts"
import { createCounterStore } from "./counter-store.ts"
import { createBoardStore } from "./board-store.ts"
import { createLinkPreviewStore } from "./links-store.ts"
import { createReminderStore } from "./remind-store.ts"
import { createReportStore } from "./report-store.ts"
import { createGiveawayStore } from "./giveaway-store.ts"
import { createShowcaseStore } from "./showcase-store.ts"
import { createProfileStore } from "./profile-store.ts"
import { createCommandRulesStore } from "./command-rules-store.ts"
import { createStructureStore } from "./structure-store.ts"
import { createDashboardMcpStore } from "./dashboard-mcp-store.ts"
import { createDashboardCatalogStore } from "./dashboard-catalog-store.ts"
import { createMemberSearchStore } from "./member-search.ts"
import { createVerificationDeskStore } from "./verification-desk.ts"

export class ServerScopeError extends Data.TaggedError("ServerScopeError")<{ readonly message: string }> {}
export function configScope(config: BotRootConfig): DeploymentScope {
    return config.scope ?? parseServerScope({ NEONFLUX_SERVER_ID: config.serverId })
}
const unavailable = (error: BackendRequestError) =>
    new ServerScopeError({
        message:
            error.code === NOT_DEPLOYED
                ? "The database answers, but NeonFlux is not in it yet. Run `pnpm run deploy:prod` in NeonFlux/projects, then restart the bot"
                : error.status === 401
                  ? "The backend refused the bot's key. Set the same NEONFLUX_BOT_API_SECRET in the bot and the Convex deployment, then restart"
                  : error.status === 503
                    ? "The backend is not configured. The Convex deployment's logs name the variable to fix"
                    : error.status === null
                      ? "The backend could not be reached. Check CONVEX_URL and the connection, then restart"
                      : "The backend refused the startup request. Deploy the backend and the bot from the same version",
    })
// The pauses between the tries of a startup request that never reached the backend, about a minute together, so a backend that starts
// with the bot or is slow for a moment does not end it
const startupPausesMs = [2000, 4000, 8000, 16000, 30000]
const untilReached = <A>(
    request: Effect.Effect<A, BackendRequestError>,
    tries = 0,
): Effect.Effect<A, BackendRequestError> =>
    request.pipe(
        Effect.catch((error) => {
            const pause = startupPausesMs[tries]
            if (error.status !== null || error.code === NOT_DEPLOYED || pause === undefined) return Effect.fail(error)
            return Effect.logWarning(
                `The backend could not be reached. The bot tries again in ${pause / 1000} seconds`,
            ).pipe(
                Effect.andThen(Effect.sleep(pause)),
                Effect.andThen(Effect.suspend(() => untilReached(request, tries + 1))),
            )
        }),
    )
// The backend owns the server scope and the website origin, and the bot adopts both before it builds any runtime, discarding any
// scope its configuration carried. Without a backend, the bot serves the one server its environment names
export function adoptBackendScope(config: BotRootConfig): Effect.Effect<BotRootConfig, ServerScopeError> {
    const { backend, serverId: _serverId, scope: _scope, websiteUrl: _websiteUrl, ...root } = config
    if (!backend) return Effect.succeed(config)
    return untilReached(createBackendRequest(backend)("/service/scope", {})).pipe(
        Effect.mapError(unavailable),
        // An answer with any other key is not one this bot understands
        Effect.flatMap((value) =>
            Schema.decodeUnknownEffect(ServiceStartup, { onExcessProperty: "error" })(value).pipe(
                Effect.mapError(
                    () =>
                        new ServerScopeError({
                            message:
                                "The backend's startup answer is not one this bot understands. Deploy the backend and the bot from the same version",
                        }),
                ),
            ),
        ),
        Effect.map(({ scope, websiteUrl }) => ({
            ...root,
            backend,
            scope,
            ...(scope.mode === "single" ? { serverId: scope.serverIds[0]! } : {}),
            ...(websiteUrl ? { websiteUrl } : {}),
        })),
    )
}
// The runtime's frozen backend already binds its server, so every store shares one transport
function createServerAdapters(config: BotConfig) {
    const backend = config.backend
    if (!backend) return undefined
    return {
        afk: createAfkStore(backend, config.serverId),
        responses: createResponseStore(backend),
        moderation: createModerationStore(backend),
        publishing: createPublishingStore(backend),
        roles: createRolesStore(backend),
        greetings: createGreetingsStore(backend),
        tickets: createTicketStore(backend),
        leveling: createLevelingStore(backend),
        events: createEventsStore(backend),
        schedules: createSchedulesStore(backend),
        milestones: createMilestonesStore(backend),
        suggestions: createSuggestionsStore(backend),
        cleanup: createCleanupStore(backend),
        metadata: createMetadataLogsStore(backend),
        backup: createBackupStore(backend),
        serverExport: createServerExportStore(backend),
        general: createGeneralSettingsStore(backend, config.serverId),
        analytics: createAnalyticsStore(backend),
        voice: createVoiceStore(backend),
        rolePicker: createRolePickerStore(backend),
        temporaryRoles: createTemporaryRoleStore(backend),
        onboarding: createOnboardingStore(backend),
        presets: createPresetStore(backend),
        lfg: createLfgStore(backend),
        showcases: createShowcaseStore(backend),
        profiles: createProfileStore(backend),
        commandRules: createCommandRulesStore(backend),
        setup: createSetupStore(backend),
        privateData: createPrivateDataStore(backend),
        sticky: createStickyStore(backend),
        sidebar: createSidebarStore(backend),
        memberList: createMemberListStore(backend),
        alerts: createAlertsStore(backend),
        lockdown: createLockdownStore(backend),
        antiNuke: createAntiNukeStore(backend),
        jail: createJailStore(backend),
        rights: createRightsStore(backend),
        helpDesk: createHelpDeskStore(backend),
        structure: createStructureStore(backend),
        mcp: createDashboardMcpStore(backend),
        catalog: createDashboardCatalogStore(backend),
        memberSearch: createMemberSearchStore(backend),
        verificationDesk: createVerificationDeskStore(backend),
        youtube: createYoutubeStore(backend),
        twitch: createTwitchStore(backend),
        feed: createFeedStore(backend),
        counters: createCounterStore(backend),
        boards: createBoardStore(backend),
        links: createLinkPreviewStore(backend),
        reminders: createReminderStore(backend),
        reports: createReportStore(backend),
        giveaways: createGiveawayStore(backend),
    }
}

export interface ServerRuntime {
    readonly config: BotConfig
    readonly adapters: ReturnType<typeof createServerAdapters>
    active(): boolean
    /** Stop this runtime's backend requests. Returns false when it had already stopped */
    deactivate(): boolean
}
// One server's immutable configuration and backend adapters. A backend scope denial stops only this runtime
export function createServerRuntime(root: BotRootConfig, serverId: string, onScopeDenied: () => void): ServerRuntime {
    const scope = configScope(root)
    let active = true
    const deactivate = () => {
        if (!active) return false
        active = false
        return true
    }
    const config: BotConfig = Object.freeze({
        ...root,
        serverId,
        scope,
        ...(root.backend
            ? {
                  backend: Object.freeze({
                      ...root.backend,
                      serverId,
                      isActive: () => active,
                      onScopeDenied: () => {
                          if (deactivate()) onScopeDenied()
                      },
                  }),
              }
            : {}),
    })
    return { config, adapters: createServerAdapters(config), active: () => active, deactivate }
}

class InstallationError extends Data.TaggedError("InstallationError")<{
    readonly operation: "list" | "join" | "leave"
}> {}
// Server installation registrations. Single mode calls only join, while multi mode also lists and removes. These bind no server, so the root backend configuration sends no server
export function createInstallationClient(backend: BackendConfig) {
    const post = createBackendRequest(backend)
    // Succeeds with true when this join started the installation, so the bot posts its note once per install
    const change = (operation: "join" | "leave", serverId: string) =>
        post(`/service/installations/${operation}`, { serverId } satisfies ServiceInstallationRequest).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(ServiceInstallation)),
            Effect.flatMap((value) =>
                value.serverId === serverId && value.active === (operation === "join")
                    ? Effect.succeed(value.welcome === true)
                    : Effect.fail(new InstallationError({ operation })),
            ),
            Effect.mapError(() => new InstallationError({ operation })),
        )
    return {
        list: Effect.gen(function* () {
            const serverIds = new Set<string>()
            let cursor: string | null = null
            for (let page = 0; page < 10000; page++) {
                const value: ServiceInstallationPage = yield* post("/service/installations/list", {
                    cursor,
                } satisfies ServiceInstallationsListRequest).pipe(
                    Effect.flatMap(Schema.decodeUnknownEffect(ServiceInstallationPage)),
                    Effect.mapError(() => new InstallationError({ operation: "list" })),
                )
                for (const serverId of value.serverIds) serverIds.add(serverId)
                if (value.nextCursor === null) return serverIds
                cursor = value.nextCursor
            }
            return yield* Effect.fail(new InstallationError({ operation: "list" }))
        }),
        join: (serverId: string) => change("join", serverId),
        leave: (serverId: string) => change("leave", serverId),
    }
}
