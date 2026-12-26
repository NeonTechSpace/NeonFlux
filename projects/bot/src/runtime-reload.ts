import type { BackupConfigFamily } from "@neonflux/contracts/backup"
import type { DashboardConfigurationFamily } from "@neonflux/contracts/dashboard"
import { RuntimeReloadAckResult, RuntimeReloadPendingResult } from "@neonflux/contracts/service"
import type { Client } from "@neontechspace/fluxerly/effect"
import { Effect, Schema } from "effect"
import { createBackendRequest } from "./backend-http.ts"
import type { BotConfig } from "./config.ts"
import { alertRuntimes } from "./alerts-worker.ts"
import { analyticsRuntimes } from "./analytics-worker.ts"
import { antiNukeRuntimes } from "./antinuke-worker.ts"
import { lockdownRuntimes } from "./lockdown-worker.ts"
import { jailRuntimes } from "./jail-worker.ts"
import { rightsRuntimes } from "./rights-memory.ts"
import { boardRuntimes } from "./board-worker.ts"
import { counterRuntimes } from "./counter-worker.ts"
import { refreshPrefix } from "./general-settings.ts"
import { helpDeskRuntimes } from "./helpdesk-worker.ts"
import { levelingRechecks } from "./leveling.ts"
import { linkPreviewRuntimes } from "./links-worker.ts"
import { metadataRechecks } from "./metadata-log-events.ts"
import { onboardingRuntimes } from "./onboarding.ts"
import { moderationRechecks } from "./protections.ts"
import { reportRuntimes } from "./reports.ts"
import { responsesRechecks } from "./responses.ts"
import { stickyRuntimes } from "./sticky-worker.ts"
import { temporaryRoleRechecks } from "./temprole-worker.ts"
import { greetingRechecks } from "./welcome-events.ts"
import { forgetEventCards } from "./event-reactions.ts"
import { forgetSuggestionCards } from "./suggestion-reactions.ts"
import { voiceRuntimes } from "./voice-worker.ts"

/**
 * Brings what a server's running features keep in memory up to date after the backend changed the settings of one family
 * outside their own chat handlers, as an applied dashboard change or a restored backup item does. Families whose settings the
 * bot reads fresh each time need nothing
 */
export function reloadServerRuntime(
    client: Client,
    serverId: string,
    family: DashboardConfigurationFamily | BackupConfigFamily,
) {
    switch (family) {
        // Sticky messages run from memory, so a reload posts or removes copies at once
        case "sticky":
            return stickyRuntimes.get(serverId)?.reload() ?? Effect.void
        // Security alerts and their actions check in-memory settings
        case "alerts":
            return alertRuntimes.get(serverId)?.reload() ?? Effect.void
        // A website lockdown waits for this server's worker, and anti-nuke checks in-memory settings
        case "lockdown":
            return lockdownRuntimes.get(serverId)?.notify() ?? Effect.void
        case "antinuke":
            return antiNukeRuntimes.get(serverId)?.reload() ?? Effect.void
        // Jail and bot-only rights keep their settings in memory
        case "jail":
            return jailRuntimes.get(serverId)?.reload() ?? Effect.void
        // Link previews read their settings again at the next link
        case "links":
            return linkPreviewRuntimes.get(serverId)?.reload() ?? Effect.void
        // Moderation staff may read the jail channel, cached message protection hints recheck on the next message, and member reports
        // may have another staff channel
        case "moderation":
            return Effect.sync(() => moderationRechecks.get(serverId)?.()).pipe(
                Effect.andThen(reportRuntimes.get(serverId)?.reload() ?? Effect.void),
                Effect.andThen(jailRuntimes.get(serverId)?.staffChanged() ?? Effect.void),
            )
        // Autoresponder hints clear whenever response rules or settings change, and the prefix read names the moderation words that the
        // server's custom commands answer to
        case "responses":
            return Effect.sync(() => {
                responsesRechecks.get(serverId)?.()
                refreshPrefix(serverId)
            })
        case "rights":
            return rightsRuntimes.get(serverId)?.reload() ?? Effect.void
        case "helpdesk":
        case "helpdeskAnswer":
            return helpDeskRuntimes.get(serverId)?.reload() ?? Effect.void
        // The dashboard's voice jobs reload generators through their own native step
        case "voiceGenerator":
            return voiceRuntimes.get(serverId)?.reload() ?? Effect.void
        // Vote reactions count only on the cards the bot learned, which it learns again after a suggestions change, so turning
        // suggestions on makes the next reaction count
        case "suggestions":
            return Effect.sync(() => forgetSuggestionCards(client, serverId))
        case "events":
            return Effect.sync(() => forgetEventCards(client, serverId))
        // Leveling stops sending candidates while it is off and remembers each member's cooldown, so a change rechecks both
        case "leveling":
            return levelingRechecks.get(serverId)?.() ?? Effect.void
        case "presets":
            return Effect.sync(() => {
                moderationRechecks.get(serverId)?.()
                responsesRechecks.get(serverId)?.()
                forgetEventCards(client, serverId)
            }).pipe(
                Effect.andThen(levelingRechecks.get(serverId)?.() ?? Effect.void),
                Effect.andThen(analyticsRuntimes.get(serverId)?.reload() ?? Effect.void),
                Effect.andThen(helpDeskRuntimes.get(serverId)?.reload() ?? Effect.void),
            )
        // The newcomer checklist is kept in memory too, so it is read again
        case "onboarding":
            return (onboardingRuntimes.get(serverId)?.reload() ?? Effect.void).pipe(Effect.catch(() => Effect.void))
        // Logging pauses after a disabled answer and message text is kept only while message events are logged
        case "metadata":
            return metadataRechecks.get(serverId)?.() ?? Effect.void
        // Counters run from memory and only rename, so a change is read again and checked at once
        case "counters":
        case "counter":
            return counterRuntimes.get(serverId)?.reload(client) ?? Effect.void
        // Boards run from memory, so a change is read again
        case "boards":
        case "board":
            return boardRuntimes.get(serverId)?.reload ?? Effect.void
        // Counting stops while analytics is off, so the recorder reads the switch again and counts at once when it turned on
        case "analytics":
            return analyticsRuntimes.get(serverId)?.reload() ?? Effect.void
        // Member events cost nothing while no greeting is on, which the next one learns again
        case "greetings":
            return Effect.sync(() => greetingRechecks.get(serverId)?.())
        // A role given on the website is given back at a rejoin too
        case "temproles":
            return Effect.sync(() => temporaryRoleRechecks.get(serverId)?.())
        // The prefix, reply style and command rules are read again by the next command
        case "general":
        case "commandrules":
        case "commandRule":
            return Effect.sync(() => refreshPrefix(serverId))
        default:
            return Effect.void
    }
}

/**
 * The dashboard worker's unified runtime reload pass: reads pending families invalidated by direct Convex writes,
 * reloads each in-memory bot cache, then acknowledges the sequence token so concurrent writes are never lost
 */
export function processRuntimeReloadPass(config: BotConfig, client: Client) {
    return Effect.gen(function* () {
        if (!config.backend) return
        const request = createBackendRequest(config.backend),
            serverId = config.serverId
        const pending = yield* request("/runtime-reload/pending", { serverId }).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(RuntimeReloadPendingResult, { onExcessProperty: "error" })),
        )
        if (!pending.families.length) return
        for (const family of pending.families) {
            yield* reloadServerRuntime(client, serverId, family as DashboardConfigurationFamily | BackupConfigFamily)
        }
        yield* request("/runtime-reload/ack", { serverId, seq: pending.seq }).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(RuntimeReloadAckResult, { onExcessProperty: "error" })),
        )
    })
}
