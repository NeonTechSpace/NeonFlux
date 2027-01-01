import { defineSchema, defineTable } from "convex/server"
import { configurationFamilyValidator } from "./configurationRevision.ts"
import {
    backupCategory,
    backupChange,
    backupDisposition,
    backupHeader,
    backupItemState,
    backupObject,
    backupOriginState,
    backupPreviewFailure,
    backupResolution,
    backupStructureObject,
} from "./backupValidators.ts"
import { v } from "convex/values"
import { antiNukeLimit } from "./antiNukeValidators.ts"
import {
    lockdownChannelFields,
    lockdownCounts,
    lockdownFeatureToggle,
    lockdownOrigin,
    lockdownState,
} from "./lockdownValidators.ts"
import {
    metadataCategoryCounts,
    metadataDeliveryValidator,
    metadataEventValidator,
    metadataRouteValidator,
    metadataEventRouteValidator,
    metadataPresentationValidator,
} from "./metadataLogsValidators.ts"
import {
    eventsAllocation,
    eventsCalendar,
    eventsChoice,
    eventsDate,
    eventsDeliveryState,
    eventsCardWork,
    eventsNotice,
    eventsState,
    eventsTemplate,
} from "./eventsValidators.ts"
import { publishingConsumer, publishingProvenance, publishingSource } from "./publishingConsumers.ts"
import {
    civilSkipped,
    scheduleCalendar,
    scheduleDeliveryReason,
    scheduleDeliveryState,
    scheduleSource,
} from "./schedulesValidators.ts"
import {
    milestoneBindingFields,
    milestoneFold,
    milestoneKind,
    milestoneReason,
    milestoneState,
    milestoneTemplate,
} from "./milestonesValidators.ts"
import { levelingSettings } from "./levelingValidators.ts"
import {
    greetingsSettings,
    greetingsRoute,
    greetingsState,
    greetingsReason,
    greetingsGrant,
} from "./greetingsValidators.ts"
import {
    ticketSettings,
    ticketCategory,
    ticketCanned,
    ticketIntakeCategory,
    ticketState,
    ticketGrant,
    ticketChannel,
    ticketOverwrite,
} from "./ticketValidators.ts"
import { responseKind, responseReply, responseTrigger } from "./responseValidators.ts"
import { publishingContent, publishingKind, publishingObservation, publishingOutcome } from "./publishingValidators.ts"
import {
    rolesAction,
    rolesKind,
    rolesMapping,
    rolesOutcome,
    rolesOwnershipStatus,
    rolesPanelSnapshot,
    rolesSettings,
    rolesWithdrawalStatus,
} from "./rolesValidators.ts"
import {
    moderationSettings,
    automodRule,
    permissionOverwrite,
    providerObservation,
    moderationAction,
    moderationOrigin,
    moderationCaseOutcome,
    moderationDeliveryOutcome,
    securityRecoveryType,
    securityRecoveryStatus,
    securityIncidentKind,
    moderationAppealStatus,
    moderationCorrectionType,
    moderationWindowKind,
    moderationGrant,
    botRight,
    rightsLimit,
} from "./moderationValidators.ts"

import { suggestionState, suggestionChoice, suggestionCardState } from "./suggestionsValidators.ts"
import { botReport, setupProblem } from "./setupCheckValidators.ts"
import {
    cleanupBindingFields,
    cleanupTargetBindingFields,
    cleanupCounts,
    cleanupMessage,
    cleanupGrant,
    cleanupObservation,
    cleanupTargetState,
    cleanupPageItem,
} from "./cleanupValidators.ts"
import { memberAccessFields, rolePickerMenu, rolePickerRoleDisplay } from "./rolePickerValidators.ts"
import { temporaryRoleDefault, temporaryRoleProblem } from "./temporaryRolesValidators.ts"
import { onboardingStep } from "./onboardingValidators.ts"
import { structureFailure, structureRead, structureResult, structureWork } from "./structureValidators.ts"
import { youtubeDeliveryState, youtubeMode, youtubePreview, youtubeProblem } from "./youtubeValidators.ts"
import { twitchDeliveryState, twitchMode, twitchProblem } from "./twitchValidators.ts"
import { feedDeliveryState, feedProblem, feedProvider, gameOptions, gameOffer } from "./feedValidators.ts"
import { boardEntryState, boardProblem } from "./boardsValidators.ts"
import { counterCountProblem, counterKind, counterProblem } from "./countersValidators.ts"
import { reminderState } from "./remindersValidators.ts"
import { giveawayDm, giveawayPhase, giveawayProblem, giveawayState } from "./giveawaysValidators.ts"

export default defineSchema({
    // The single retention chain row. It holds the scheduled run's generation and lease, the last finished run and the passes isolated after failing
    retentionState: defineTable({
        generation: v.number(),
        leaseUntil: v.number(),
        finishedAt: v.number(),
        isolated: v.array(v.string()),
    }),
    // Multi mode serves only active installations. Removed servers keep their data and removedAt until the purge, which holds purgeLeaseUntil while it runs
    serverInstallations: defineTable({
        serverId: v.string(),
        status: v.union(v.literal("active"), v.literal("removed")),
        joinedAt: v.number(),
        removedAt: v.optional(v.number()),
        purgeLeaseUntil: v.optional(v.number()),
    })
        .index("by_server", ["serverId"])
        .index("by_status_removed", ["status", "removedAt"]),
    // One row the bot subscribes to. Writers outside the bot raise version when they create work for it, see workSignal.ts
    workSignal: defineTable({ version: v.number() }),
    // The bot's billed function calls per UTC month, from its own reports, and whether the month's warning was sent, see usage.ts
    usageMonths: defineTable({ month: v.string(), calls: v.number(), warned: v.boolean() }).index("by_month", [
        "month",
    ]),
    serverConfigurationRevisions: defineTable({
        serverId: v.string(),
        family: configurationFamilyValidator,
        revision: v.number(),
        // Deprecated: kept optional for schema compatibility, never read or written
        lastDashboardAt: v.optional(v.number()),
    }).index("by_family", ["serverId", "family"]),
    // Per-scope monotonic field revisions and actor/source attribution (1 row per serverId+family+scopeKey, capped at 128 fields)
    configurationScopeRevisions: defineTable({
        serverId: v.string(),
        family: v.string(),
        scopeKey: v.string(),
        revision: v.number(),
        fields: v.record(
            v.string(),
            v.object({
                rev: v.number(),
                actorId: v.string(),
                actorName: v.optional(v.string()),
                source: v.union(
                    v.literal("dashboard"),
                    v.literal("chat"),
                    v.literal("mcp"),
                    v.literal("preset"),
                    v.literal("backup"),
                    v.literal("system"),
                ),
                at: v.number(),
            }),
        ),
    }).index("by_scope", ["serverId", "family", "scopeKey"]),
    // Ephemeral active-editor presence per dashboard section (TTL 120s, written only while dirty or focused)
    editingPresence: defineTable({
        serverId: v.string(),
        section: v.string(),
        scopeKey: v.optional(v.string()),
        sessionId: v.id("dashboardSessions"),
        tabId: v.string(),
        userId: v.string(),
        userName: v.string(),
        dirty: v.boolean(),
        updatedAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_server_section", ["serverId", "section", "expiresAt"])
        .index("by_session_tab", ["sessionId", "serverId", "tabId"])
        .index("by_expiry", ["expiresAt"]),
    // Unified bot runtime cache invalidation signal, see configurationReload.ts
    serverRuntimeReloads: defineTable({
        serverId: v.string(),
        families: v.array(v.string()),
        seq: v.number(),
        due: v.optional(v.literal(true)),
    })
        .index("by_server", ["serverId"])
        .index("by_due", ["due"]),
    // The website audit log, newest first by creation time. Summaries name settings and short values, and auditLogChanges holds
    // the full values, see auditLog.ts
    auditLogEntries: defineTable({
        serverId: v.string(),
        kind: v.union(
            v.literal("setting"),
            v.literal("member-data-deleted"),
            v.literal("private-data-viewed"),
            v.literal("server-exported"),
        ),
        source: v.union(
            v.literal("dashboard"),
            v.literal("chat"),
            v.literal("mcp"),
            v.literal("preset"),
            v.literal("backup"),
            v.literal("system"),
            v.literal("website"),
            v.literal("command"),
        ),
        actorId: v.string(),
        actorName: v.optional(v.string()),
        feature: v.string(),
        setting: v.string(),
        summary: v.string(),
        // The entry has before and after values in auditLogChanges
        detail: v.optional(v.literal(true)),
        createdAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_server", ["serverId"])
        .index("by_server_kind_created", ["serverId", "kind", "createdAt"])
        .index("by_server_created", ["serverId", "createdAt"])
        .index("by_server_feature", ["serverId", "feature"])
        .index("by_server_feature_created", ["serverId", "feature", "createdAt"])
        .index("by_expiry", ["expiresAt"]),
    // An audit entry's changed values, kept apart so the live log page reads only the short entries. A value over 8,000 code
    // units keeps its start and its full length in cut, and more counts the changes past 512 KiB that were not stored
    auditLogChanges: defineTable({
        serverId: v.string(),
        entryId: v.id("auditLogEntries"),
        changes: v.array(
            v.object({
                path: v.string(),
                before: v.optional(v.any()),
                after: v.optional(v.any()),
                cut: v.optional(v.number()),
            }),
        ),
        more: v.optional(v.number()),
        expiresAt: v.number(),
    })
        .index("by_entry", ["entryId"])
        .index("by_server", ["serverId"])
        .index("by_expiry", ["expiresAt"]),
    // The member families hold website requests of the role picker, showcases, profiles and voice rooms beside configuration jobs, with the same expiry and one-day retention. attemptId is the publishing attempt of a showcase request
    dashboardConfigurationJobs: defineTable({
        serverId: v.string(),
        family: v.union(
            configurationFamilyValidator,
            v.literal("member"),
            v.literal("member-showcase"),
            v.literal("member-profile"),
            v.literal("member-voice"),
            v.literal("private-action"),
        ),
        actorId: v.string(),
        sessionId: v.optional(v.id("dashboardSessions")),
        mcpTokenId: v.optional(v.id("dashboardMcpTokens")),
        requestId: v.string(),
        expectedConfigRevision: v.number(),
        operation: v.any(),
        scopeKeys: v.optional(v.array(v.string())),
        expectedBase: v.optional(v.any()),
        expectedFieldRevs: v.optional(v.record(v.string(), v.number())),
        state: v.union(v.literal("queued"), v.literal("applied"), v.literal("failed"), v.literal("conflict")),
        createdAt: v.number(),
        expiresAt: v.number(),
        cleanupAt: v.number(),
        error: v.optional(v.string()),
        conflictKeys: v.optional(v.array(v.string())),
        attemptId: v.optional(v.id("publishingAttempts")),
        // When the bot claimed a configuration or voice room request before acting on it, so a failed report never repeats the change
        claimedAt: v.optional(v.number()),
        leaseExpiresAt: v.optional(v.number()),
        claimToken: v.optional(v.string()),
        // Counts a section's requests, see numberRequest
        requestNo: v.optional(v.number()),
    })
        .index("by_lease", ["state", "leaseExpiresAt"])
        .index("by_request", ["sessionId", "serverId", "requestId"])
        .index("by_mcp_request", ["mcpTokenId", "serverId", "requestId"])
        .index("by_work", ["serverId", "state", "createdAt"])
        .index("by_family", ["serverId", "family", "createdAt"])
        .index("by_state", ["state", "createdAt"])
        .index("by_family_work", ["serverId", "family", "state", "createdAt"])
        .index("by_family_actor", ["serverId", "family", "actorId", "createdAt"]),
    verificationLinks: defineTable({
        serverId: v.string(),
        userId: v.string(),
        joinedAt: v.string(),
        panelName: v.string(),
        rulesRevision: v.number(),
        publishedMessageId: v.string(),
        linkHash: v.string(),
        createdAt: v.number(),
        expiresAt: v.number(),
        linkExpiresAt: v.number(),
        status: v.union(
            v.literal("issued"),
            v.literal("started"),
            v.literal("solved"),
            v.literal("failed"),
            v.literal("expired"),
            v.literal("redeemed"),
        ),
        startedAt: v.optional(v.number()),
        solveExpiresAt: v.optional(v.number()),
        motionSeed: v.optional(v.string()),
        /** Which field of the seed was drawn, chosen with the seed */
        motionDraw: v.optional(v.number()),
        attempts: v.number(),
        solvedAt: v.optional(v.number()),
        redeemedAt: v.optional(v.number()),
        sourceId: v.string(),
        reviewedBy: v.optional(v.string()),
        reviewedAt: v.optional(v.number()),
        sessionId: v.optional(v.string()),
        deliveryClaimedAt: v.optional(v.number()),
        deliveryOutcome: v.optional(v.union(v.literal("succeeded"), v.literal("failed"))),
    })
        .index("by_hash", ["linkHash"])
        .index("by_member", ["serverId", "userId"])
        .index("by_ready", ["serverId", "status", "deliveryOutcome", "createdAt"])
        .index("by_server", ["serverId", "createdAt"])
        .index("by_global_ready", ["status", "deliveryOutcome", "createdAt"]),
    dashboardSessions: defineTable({
        tokenHash: v.string(),
        // Legacy sessions created before secret isolation may still carry accessToken until read and migrated
        accessToken: v.optional(v.string()),
        userId: v.string(),
        userName: v.string(),
        userAvatar: v.optional(v.union(v.string(), v.null())),
        servers: v.array(
            v.object({ id: v.string(), name: v.string(), icon: v.optional(v.union(v.string(), v.null())) }),
        ),
        memberServers: v.array(
            v.object({ id: v.string(), name: v.string(), icon: v.optional(v.union(v.string(), v.null())) }),
        ),
        expiresAt: v.number(),
        idleAt: v.optional(v.number()),
        lifetimeAt: v.number(),
    })
        .index("by_token", ["tokenHash"])
        .index("by_user", ["userId"])
        .index("by_idle", ["idleAt"]),
    // Encrypted Fluxer access tokens, verification rate-limit counters and the ride of the visual check stay off dashboardSessions so token
    // rotations and verification checks never invalidate live dashboard queries or leak secrets into session reads
    dashboardSessionSecrets: defineTable({
        sessionId: v.id("dashboardSessions"),
        accessToken: v.string(),
        verificationWindowStart: v.optional(v.number()),
        verificationCount: v.optional(v.number()),
        // Its checks write here several times a second, which must not disturb readers of the verification links
        verificationRide: v.optional(
            v.object({
                challengeId: v.id("verificationLinks"),
                attempt: v.number(),
                from: v.number(),
                field: v.number(),
                way: v.number(),
                startedAt: v.number(),
                t: v.number(),
                x: v.number(),
                y: v.number(),
                light: v.number(),
            }),
        ),
    }).index("by_session", ["sessionId"]),
    // Scoped, revocable per-server bearer tokens for MCP clients. Only the SHA-256 hash and display prefix are stored
    dashboardMcpTokens: defineTable({
        serverId: v.string(),
        name: v.string(),
        tokenHash: v.string(),
        tokenPrefix: v.string(),
        scope: v.union(v.literal("read"), v.literal("read-write")),
        readMessages: v.optional(v.boolean()),
        channelFilterMode: v.optional(v.union(v.literal("allowlist"), v.literal("denylist"))),
        channelIds: v.optional(v.array(v.string())),
        createdByUserId: v.string(),
        createdByUserName: v.string(),
        createdAt: v.number(),
        expiresAt: v.number(),
        lastUsedAt: v.optional(v.number()),
        revokedAt: v.optional(v.number()),
        // Whether the creator still managed the server at the bot's last answer, and when that was asked or answered last. A key that was
        // never checked counts from its creation, which needs that right
        creatorManages: v.optional(v.boolean()),
        creatorCheckAt: v.optional(v.number()),
    })
        .index("by_token", ["tokenHash"])
        .index("by_server", ["serverId", "createdAt"])
        .index("by_server_active", ["serverId", "revokedAt", "expiresAt"])
        .index("by_expiry", ["expiresAt"])
        .index("by_revoked", ["revokedAt"]),
    // Short-lived MCP reads and manager checks executed by the running bot
    dashboardMcpReadJobs: defineTable({
        serverId: v.string(),
        mcpTokenId: v.id("dashboardMcpTokens"),
        actorId: v.string(),
        work: v.any(),
        filterMode: v.union(v.literal("allowlist"), v.literal("denylist")),
        channelIds: v.array(v.string()),
        state: v.union(v.literal("queued"), v.literal("done"), v.literal("failed")),
        createdAt: v.number(),
        expiresAt: v.number(),
        cleanupAt: v.number(),
        result: v.optional(v.any()),
        error: v.optional(v.string()),
    })
        .index("by_server", ["serverId", "createdAt"])
        .index("by_state", ["state", "createdAt"])
        .index("by_work", ["serverId", "state", "createdAt"])
        .index("by_cleanup", ["cleanupAt"]),
    // On-demand channel and role catalog read by the running bot per manager and server
    dashboardCatalogJobs: defineTable({
        serverId: v.string(),
        userId: v.string(),
        state: v.union(v.literal("queued"), v.literal("done"), v.literal("failed")),
        createdAt: v.number(),
        expiresAt: v.number(),
        cleanupAt: v.number(),
        checkedAt: v.optional(v.number()),
        failure: v.optional(v.union(v.literal("unanswered"), v.literal("access"), v.literal("error"))),
        snapshot: v.optional(
            v.object({
                serverId: v.string(),
                voiceRegions: v.optional(v.array(v.object({ id: v.string(), name: v.string() }))),
                higherRoleIds: v.optional(v.array(v.string())),
                serverName: v.optional(v.string()),
                ownerId: v.optional(v.string()),
                channels: v.array(
                    v.object({
                        id: v.string(),
                        name: v.string(),
                        type: v.number(),
                        parentId: v.optional(v.string()),
                    }),
                ),
                roles: v.array(
                    v.object({
                        id: v.string(),
                        name: v.string(),
                        position: v.number(),
                        hoist: v.boolean(),
                        hoistPosition: v.union(v.number(), v.null()),
                        permissions: v.string(),
                        managed: v.optional(v.boolean()),
                    }),
                ),
            }),
        ),
    })
        .index("by_live_state", ["state", "expiresAt"])
        .index("by_live_work", ["serverId", "state", "expiresAt"])
        .index("by_member", ["serverId", "userId"])
        .index("by_cleanup", ["cleanupAt"]),
    dashboardMessageJobs: defineTable({
        serverId: v.string(),
        actorId: v.string(),
        sessionId: v.optional(v.id("dashboardSessions")),
        mcpTokenId: v.optional(v.id("dashboardMcpTokens")),
        requestId: v.string(),
        channelId: v.string(),
        content: publishingContent,
        state: v.union(
            v.literal("queued"),
            v.literal("reserved"),
            v.literal("sent"),
            v.literal("failed"),
            v.literal("uncertain"),
        ),
        createdAt: v.number(),
        expiresAt: v.number(),
        cleanupAt: v.number(),
        error: v.optional(v.string()),
        messageId: v.optional(v.string()),
        attemptId: v.optional(v.id("publishingAttempts")),
    })
        .index("by_request", ["sessionId", "serverId", "requestId"])
        .index("by_mcp_request", ["mcpTokenId", "serverId", "requestId"])
        .index("by_work", ["serverId", "state", "createdAt"])
        .index("by_server", ["serverId", "createdAt"])
        .index("by_state", ["state", "createdAt"]),
    dashboardRoleJobs: defineTable({
        serverId: v.string(),
        actorId: v.string(),
        sessionId: v.optional(v.id("dashboardSessions")),
        mcpTokenId: v.optional(v.id("dashboardMcpTokens")),
        requestId: v.optional(v.string()),
        section: v.union(v.literal("reaction"), v.literal("autorole"), v.literal("verification")),
        expectedRevision: v.number(),
        operation: v.any(),
        scopeKeys: v.optional(v.array(v.string())),
        expectedBase: v.optional(v.any()),
        expectedFieldRevs: v.optional(v.record(v.string(), v.number())),
        state: v.union(
            v.literal("queued"),
            v.literal("configured"),
            v.literal("applied"),
            v.literal("failed"),
            v.literal("conflict"),
        ),
        createdAt: v.number(),
        expiresAt: v.number(),
        cleanupAt: v.number(),
        error: v.optional(v.string()),
        conflictKeys: v.optional(v.array(v.string())),
        result: v.optional(v.any()),
        attemptId: v.optional(v.id("publishingAttempts")),
        postNo: v.optional(v.number()),
        panelRevision: v.optional(v.number()),
        // Roles a running removal took care of so far
        done: v.optional(v.number()),
        publication: v.optional(
            v.object({ channelId: v.string(), content: publishingContent, edit: v.optional(v.literal(true)) }),
        ),
    })
        .index("by_request", ["sessionId", "serverId", "requestId"])
        .index("by_mcp_request", ["mcpTokenId", "serverId", "requestId"])
        .index("by_work", ["serverId", "state", "createdAt"])
        .index("by_server", ["serverId", "createdAt"])
        .index("by_state", ["state", "createdAt"]),
    generalSettings: defineTable({
        serverId: v.string(),
        prefix: v.string(),
        replyStyle: v.optional(v.union(v.literal("embed"), v.literal("text"))),
        revision: v.number(),
        updatedAt: v.number(),
        updatedBy: v.string(),
        nickname: v.optional(v.string()),
        nicknameResult: v.optional(
            v.object({
                state: v.union(v.literal("pending"), v.literal("applied"), v.literal("failed")),
                nickname: v.union(v.string(), v.null()),
                revision: v.number(),
                at: v.number(),
                actorId: v.string(),
                error: v.optional(v.string()),
            }),
        ),
    }).index("by_server", ["serverId"]),
    analyticsSettings: defineTable({
        serverId: v.string(),
        enabled: v.boolean(),
        revision: v.number(),
        updatedAt: v.number(),
        updatedBy: v.string(),
    }).index("by_server", ["serverId"]),
    // Member access lists by feature name
    memberAccessLists: defineTable({ serverId: v.string(), feature: v.string(), ...memberAccessFields }).index(
        "by_feature",
        ["serverId", "feature"],
    ),
    rolePickerSettings: defineTable({
        serverId: v.string(),
        enabled: v.boolean(),
        menus: v.array(rolePickerMenu),
    }).index("by_server", ["serverId"]),
    // A member's current role IDs and the names and colors of the server's menu roles from the last lookup, deleted ten minutes after the bot read them
    rolePickerSnapshots: defineTable({
        serverId: v.string(),
        userId: v.string(),
        roleIds: v.array(v.string()),
        roles: v.optional(v.array(rolePickerRoleDisplay)),
        // Menu roles the bot did not find in the server, so the page leaves them out
        missingRoleIds: v.optional(v.array(v.string())),
        observedAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_member", ["serverId", "userId"])
        .index("by_member_data", ["userId", "serverId"]),
    // One channel's messages on one UTC day, where hours[h] counts UTC hour h
    analyticsChannelDays: defineTable({
        serverId: v.string(),
        channelId: v.string(),
        day: v.number(),
        count: v.number(),
        hours: v.array(v.number()),
    })
        .index("by_channel", ["serverId", "channelId", "day"])
        .index("by_day", ["day"]),
    // A server's messages on one UTC day in total, by UTC hour and by channel, so a dashboard range reads one row per day
    analyticsMessageDays: defineTable({
        serverId: v.string(),
        day: v.number(),
        count: v.number(),
        hours: v.array(v.number()),
        channels: v.array(v.object({ channelId: v.string(), count: v.number() })),
    })
        .index("by_server", ["serverId", "day"])
        .index("by_day", ["day"]),
    analyticsDays: defineTable({
        serverId: v.string(),
        day: v.number(),
        joins: v.number(),
        leaves: v.number(),
        onboarded: v.optional(v.number()),
    })
        .index("by_bucket", ["serverId", "day"])
        .index("by_day", ["day"]),
    // The highest applied batch of each bot worker run, so a resent batch is applied once
    analyticsFlushes: defineTable({
        serverId: v.string(),
        session: v.string(),
        sequence: v.number(),
        updatedAt: v.number(),
    })
        .index("by_session", ["serverId", "session"])
        .index("by_updated", ["updatedAt"]),
    dashboardMetadataJobs: defineTable({
        serverId: v.string(),
        actorId: v.string(),
        sessionId: v.optional(v.id("dashboardSessions")),
        mcpTokenId: v.optional(v.id("dashboardMcpTokens")),
        requestId: v.string(),
        expectedConfigRevision: v.number(),
        operation: v.any(),
        scopeKeys: v.optional(v.array(v.string())),
        expectedBase: v.optional(v.any()),
        expectedFieldRevs: v.optional(v.record(v.string(), v.number())),
        state: v.union(v.literal("queued"), v.literal("applied"), v.literal("failed"), v.literal("conflict")),
        createdAt: v.number(),
        expiresAt: v.number(),
        cleanupAt: v.number(),
        error: v.optional(v.string()),
        conflictKeys: v.optional(v.array(v.string())),
        requestNo: v.optional(v.number()),
    })
        .index("by_request", ["sessionId", "serverId", "requestId"])
        .index("by_mcp_request", ["mcpTokenId", "serverId", "requestId"])
        .index("by_work", ["serverId", "state", "createdAt"])
        .index("by_server", ["serverId", "createdAt"])
        .index("by_state", ["state", "createdAt"]),
    // One permission check per server that the website asks the bot to run. The bot answers with what it lacks, never with member data
    // The last member someone looked for on the website and who Fluxer found, one row per person and server, for a few minutes. NeonFlux
    // keeps no list of members of its own, see memberSearch.ts
    dashboardMemberJobs: defineTable({
        serverId: v.string(),
        userId: v.string(),
        state: v.union(v.literal("queued"), v.literal("done"), v.literal("failed")),
        text: v.string(),
        createdAt: v.number(),
        expiresAt: v.number(),
        cleanupAt: v.number(),
        // Searches since windowAt, which limits how fast one person can ask
        windowAt: v.number(),
        searches: v.number(),
        failure: v.optional(v.union(v.literal("access"), v.literal("indexing"), v.literal("error"))),
        members: v.array(
            v.object({ id: v.string(), name: v.string(), username: v.string(), bot: v.optional(v.literal(true)) }),
        ),
    })
        .index("by_member", ["serverId", "userId"])
        .index("by_live_work", ["serverId", "state", "expiresAt"])
        .index("by_state", ["state", "createdAt"])
        .index("by_cleanup", ["cleanupAt"]),
    // What people who manage a server ask for on the verification page: A page of its members, and to mark one as verified or take that back.
    // Each person keeps one list per server
    dashboardVerifyJobs: defineTable({
        serverId: v.string(),
        actorId: v.string(),
        actorName: v.string(),
        kind: v.union(v.literal("list"), v.literal("grant"), v.literal("revoke"), v.literal("staff")),
        state: v.union(v.literal("queued"), v.literal("done"), v.literal("failed")),
        filter: v.optional(v.union(v.literal("waiting"), v.literal("verified"), v.literal("all"))),
        text: v.optional(v.string()),
        offset: v.optional(v.number()),
        roleId: v.optional(v.string()),
        memberId: v.optional(v.string()),
        members: v.optional(
            v.array(
                v.object({
                    id: v.string(),
                    name: v.string(),
                    username: v.string(),
                    role: v.boolean(),
                    staff: v.optional(v.literal(true)),
                }),
            ),
        ),
        next: v.optional(v.number()),
        failure: v.optional(v.union(v.literal("access"), v.literal("indexing"), v.literal("error"))),
        error: v.optional(v.string()),
        createdAt: v.number(),
        expiresAt: v.number(),
        cleanupAt: v.number(),
    })
        .index("by_viewer", ["serverId", "actorId", "kind", "createdAt"])
        .index("by_kind", ["serverId", "kind", "createdAt"])
        .index("by_live_work", ["serverId", "state", "expiresAt"])
        .index("by_state", ["state", "createdAt"])
        .index("by_cleanup", ["cleanupAt"]),
    // Who never has to accept the rules, as the bot last told it
    serverStaff: defineTable({
        serverId: v.string(),
        ownerId: v.string(),
        adminRoleIds: v.array(v.string()),
    }).index("by_server", ["serverId"]),
    dashboardSetupJobs: defineTable({
        serverId: v.string(),
        state: v.union(v.literal("queued"), v.literal("done"), v.literal("failed")),
        createdAt: v.number(),
        expiresAt: v.number(),
        checkedAt: v.optional(v.number()),
        problems: v.array(setupProblem),
        // What the bot said about itself with its latest answer
        report: v.optional(botReport),
    })
        .index("by_server", ["serverId"])
        .index("by_state", ["state", "createdAt"]),
    // One live access check per website viewer and server for private cases. The bot answers whether the viewer owns the server or holds
    // the private data role, and the row is deleted a few minutes later, see privateData.ts
    dashboardPrivateAccessJobs: defineTable({
        serverId: v.string(),
        userId: v.string(),
        state: v.union(v.literal("queued"), v.literal("passed"), v.literal("refused"), v.literal("failed")),
        createdAt: v.number(),
        expiresAt: v.number(),
        cleanupAt: v.number(),
        checkedAt: v.optional(v.number()),
        owner: v.optional(v.boolean()),
        privateDataRoleId: v.optional(v.union(v.string(), v.null())),
        unmaskUsed: v.optional(v.boolean()),
    })
        .index("by_member", ["serverId", "userId"])
        .index("by_work", ["serverId", "state", "createdAt"])
        .index("by_state", ["state", "createdAt"]),
    // The latest restore plan of each server, made in the owner's DM or refreshed from the website, the archive message it reads, whether it
    // plans deletions and the restore plan it made. createdAt is when the latest request was made. A queued row waits for the bot to read the
    // archive and the server again, a running row for the bot to run the next items of the confirmed plan, and a waiting row for the claims
    // the bot left open to age. See backup.ts
    backupPreviewJobs: defineTable({
        serverId: v.string(),
        ownerId: v.string(),
        state: v.union(
            v.literal("queued"),
            v.literal("running"),
            v.literal("waiting"),
            v.literal("done"),
            v.literal("failed"),
        ),
        createdAt: v.number(),
        // The end of the answer window while queued, and the end of the plan while running or waiting
        expiresAt: v.number(),
        channelId: v.string(),
        messageId: v.string(),
        failure: v.optional(backupPreviewFailure),
        planId: v.optional(v.id("backupPlans")),
        // Whether the next refresh also plans the deletion of channels the archive does not hold
        match: v.boolean(),
        // Reconciles unconfirmed channels of planId without rebuilding the check or running new items
        reconcile: v.optional(v.literal(true)),
        // A run started from chat, whose outcome the bot posts in the DM when it ends
        notify: v.optional(v.literal(true)),
        // Such a run ended for lack of progress and the bot has not taken its outcome to post yet
        outcomeDue: v.optional(v.literal(true)),
    })
        .index("by_server", ["serverId"])
        .index("by_state", ["state", "createdAt"])
        .index("by_outcome", ["outcomeDue", "createdAt"]),
    // One structure editor per manager and server: the latest read for that manager and the latest save.
    // A queued row waits for the bot, and an applying row holds a save the bot claimed. The row is deleted a day after its last request, see structure.ts
    dashboardStructureJobs: defineTable({
        mcpTokenId: v.optional(v.id("dashboardMcpTokens")),
        serverId: v.string(),
        userId: v.string(),
        userName: v.string(),
        source: v.optional(v.union(v.literal("dashboard"), v.literal("mcp"))),
        state: v.union(v.literal("queued"), v.literal("applying"), v.literal("done"), v.literal("failed")),
        work: structureWork,
        createdAt: v.number(),
        expiresAt: v.number(),
        cleanupAt: v.number(),
        failure: v.optional(structureFailure),
        read: v.optional(structureRead),
        changedAt: v.optional(v.number()),
        // Only in rows from before the closed thread list was removed, which are gone a day after that update
        archived: v.optional(v.any()),
        save: v.optional(
            v.object({ requestedAt: v.number(), results: v.array(structureResult), pending: v.array(v.number()) }),
        ),
    })
        .index("by_live_work", ["serverId", "state", "expiresAt"])
        .index("by_member", ["serverId", "userId"])
        .index("by_state", ["state", "createdAt"]),
    backupPlans: defineTable({
        serverId: v.string(),
        ownerId: v.string(),
        provider: v.string(),
        backupId: v.string(),
        archiveDigest: v.string(),
        manifestDigest: v.string(),
        planHash: v.string(),
        revision: v.literal(1),
        createdAt: v.number(),
        expiresAt: v.number(),
        cleanupAt: v.optional(v.number()),
        confirmedAt: v.optional(v.number()),
        itemCount: v.number(),
        counts: v.object({
            create: v.number(),
            update: v.number(),
            delete: v.number(),
            skip: v.number(),
            blocked: v.number(),
        }),
        gain: v.object({ items: v.number(), bits: v.string(), switches: v.number() }),
        match: v.boolean(),
        forgotten: v.boolean(),
        // A check is building while its segments come in, then ready. A plan without state was made whole and is ready
        state: v.optional(v.union(v.literal("building"), v.literal("ready"))),
        segmentDigests: v.optional(v.array(v.string())),
        // How many segments came in, the digest of each one's items for the plan hash, the archive's header and the places the plan's
        // settings take by family, and by kind for role panels, since a family's capacity counts its creates and the finished schedules it
        // restarts in every segment
        built: v.optional(v.number()),
        segmentItems: v.optional(v.array(v.string())),
        header: v.optional(backupHeader),
        familyCreates: v.optional(v.record(v.string(), v.number())),
        // The automod patterns that the settings of earlier segments add to the server's rules, less those they replace
        automodPatterns: v.optional(v.number()),
        // The last member of the XP pages so far, so the pages come in order
        xpAfter: v.optional(v.string()),
        // How many items are in each state, the items with a warning other than a channel delete and the items that turn a setting on
        stateCounts: v.optional(v.record(v.string(), v.number())),
        warned: v.optional(v.number()),
        turnsOn: v.optional(
            v.array(
                v.object({
                    category: backupCategory,
                    family: v.string(),
                    sourceId: v.string(),
                    name: v.optional(v.string()),
                }),
            ),
        ),
        // When a confirmed run ended with every item settled. Only plans without it count toward the server's ten
        settledAt: v.optional(v.number()),
        // The kind of the last segment, so segments come in the plan's order, the objects that came in of each category, and the plan
        // this check replaces once it is ready, unless the two are the same plan
        phase: v.optional(v.number()),
        received: v.optional(v.object({ config: v.number(), xp: v.number(), structure: v.number() })),
        replaces: v.optional(v.id("backupPlans")),
        // When the last segment of a check that is still being built came in. Without one since its start it is the start
        progressAt: v.optional(v.number()),
    })
        .index("by_server", ["serverId"])
        .index("by_server_live", ["serverId", "settledAt"])
        .index("by_cleanup", ["cleanupAt"]),
    backupItems: defineTable({
        serverId: v.string(),
        planId: v.id("backupPlans"),
        itemNo: v.number(),
        generation: v.literal(1),
        category: backupCategory,
        family: v.string(),
        sourceId: v.string(),
        disposition: backupDisposition,
        reason: v.union(v.string(), v.null()),
        state: backupItemState,
        expectedHash: v.string(),
        desiredHash: v.string(),
        dependencyItemNo: v.union(v.number(), v.null()),
        mappedId: v.union(v.string(), v.null()),
        // Where the item sorts on the restore page: blocked first, then deletes, gains and settings turning on, updates, creates and identical ones
        rank: v.number(),
        name: v.optional(v.string()),
        // A channel on the server that the archive does not hold, which a match restore deletes or leaves
        extra: v.optional(v.literal(true)),
        changed: v.optional(v.array(v.string())),
        gain: v.optional(v.literal(true)),
        on: v.optional(v.literal(true)),
        warning: v.optional(v.string()),
        // The one item that puts the channels in the archive's order, and the moves its claim granted
        order: v.optional(v.literal(true)),
        orderMoves: v.optional(
            v.array(
                v.object({
                    id: v.string(),
                    parentId: v.union(v.string(), v.null()),
                    precedingSiblingId: v.union(v.string(), v.null()),
                }),
            ),
        ),
        object: v.optional(backupObject),
        configMappings: v.optional(
            v.array(
                v.object({
                    sourceId: v.string(),
                    targetId: v.union(v.string(), v.null()),
                    targetItemNo: v.union(v.number(), v.null()),
                }),
            ),
        ),
        desiredChannel: v.optional(backupStructureObject),
        // An update or delete: the channel as it was when the claim decided, which the bot must find again before it writes
        fromChannel: v.optional(backupStructureObject),
        // An update: the channel as a category's permission change leaves it, which is also a state the update accepts
        cascadeHash: v.optional(v.string()),
        // A category update: the channels on the server its permission change reaches, which the channels' own updates accept
        cascaded: v.optional(v.array(v.string())),
        returnedChannel: v.optional(backupStructureObject),
        originId: v.optional(v.id("backupOrigins")),
        dispatchExpiresAt: v.optional(v.number()),
        claimedAt: v.optional(v.number()),
        claimToken: v.optional(v.string()),
        botId: v.optional(v.string()),
        finishedAt: v.optional(v.number()),
        noDispatch: v.optional(v.literal(true)),
        historicalOutcome: v.optional(v.union(v.literal("created"), v.literal("failed"), v.literal("uncertain"))),
        resolution: v.optional(backupResolution),
    })
        .index("by_plan", ["planId", "itemNo"])
        .index("by_plan_source", ["planId", "category", "sourceId"])
        .index("by_plan_state", ["planId", "state", "itemNo"])
        // A plan has an item for each channel, which a server's channel count bounds, so its channels in one state are a short read however many XP items fail
        .index("by_plan_category_state", ["planId", "category", "state", "itemNo"])
        .index("by_plan_rank", ["planId", "rank", "itemNo"])
        .index("by_number", ["serverId", "planId", "itemNo"])
        .index("by_deadline", ["state", "dispatchExpiresAt"])
        .index("by_plan_unresolved", ["planId", "state", "resolution", "noDispatch"]),
    // What each item of a plan changes, complete and one row per item, written with the plan and deleted with it
    backupChanges: defineTable({
        serverId: v.string(),
        planId: v.id("backupPlans"),
        itemNo: v.number(),
        changes: v.array(backupChange),
    })
        .index("by_number", ["serverId", "planId", "itemNo"])
        .index("by_plan", ["planId"]),
    backupOrigins: defineTable({
        provider: v.string(),
        serverId: v.string(),
        category: backupCategory,
        family: v.string(),
        sourceId: v.string(),
        state: backupOriginState,
        planId: v.id("backupPlans"),
        itemNo: v.number(),
        generation: v.literal(1),
        mappedId: v.union(v.string(), v.null()),
        desiredHash: v.string(),
        noDispatch: v.optional(v.literal(true)),
        resolved: v.optional(backupResolution),
        // When the creation ended without a known channel. A check a day later looks for the channel and settles it
        openedAt: v.optional(v.number()),
    }).index("by_origin", ["serverId", "provider", "category", "family", "sourceId"]),
    metadataLogSettings: defineTable({
        serverId: v.string(),
        enabled: v.boolean(),
        revision: v.number(),
        configRevision: v.number(),
        routes: v.array(metadataRouteValidator),
        eventRoutes: v.array(metadataEventRouteValidator),
        // Message events from every channel except the excluded ones. A row without it lists its channels, as rows did
        // before this choice existed
        allChannels: v.optional(v.boolean()),
        // What webhooks post is logged too. Off until a server turns it on, and a row without it is off
        webhookPosts: v.optional(v.boolean()),
        // Who the post about a new member notifies, and when a post may notify them again
        joinPings: v.optional(v.object({ userIds: v.array(v.string()), roleIds: v.array(v.string()) })),
        joinPingAt: v.optional(v.number()),
        messageChannelIds: v.array(v.string()),
        excludedChannelIds: v.array(v.string()),
        retained: v.number(),
        nextRecordNo: v.number(),
        categories: metadataCategoryCounts,
        queued: v.number(),
        reserved: v.number(),
        failed: v.number(),
        uncertain: v.number(),
        suppressed: v.number(),
        operationNextAt: v.number(),
        receipts: v.number(),
        acceptedCreatedAt: v.optional(v.number()),
        acceptedMessageId: v.optional(v.string()),
        // Log channels where nothing could be posted at the last check. The post recordNo names stands for its channel and is
        // tried again at nextAt, while the others wait until the channel works again
        blockedChannels: v.optional(
            v.array(
                v.object({
                    channelId: v.string(),
                    reason: v.union(v.literal("permission"), v.literal("unavailable")),
                    since: v.number(),
                    tries: v.number(),
                    nextAt: v.number(),
                    recordNo: v.number(),
                }),
            ),
        ),
    }).index("by_server", ["serverId"]),
    metadataLogRecords: defineTable({
        serverId: v.string(),
        recordNo: v.number(),
        sourceKey: v.string(),
        event: metadataEventValidator,
        // The member a record is about, the author of a message record that keeps details or the member of a membership
        // record, so a member's own data request finds it
        authorId: v.optional(v.string()),
        admittedAt: v.number(),
        expiresAt: v.number(),
        presentation: metadataPresentationValidator,
        cleanupAt: v.optional(v.number()),
        delivery: v.union(metadataDeliveryValidator, v.null()),
        claimToken: v.optional(v.string()),
        actionable: v.boolean(),
        nextCheckAt: v.number(),
        // The member, role, channel, thread, stage or server a change is about, on records another record may show better, and the
        // record this one stands for. Together they keep one change from posting twice
        aboutId: v.optional(v.string()),
        covers: v.optional(v.number()),
        // An audit entry about something NeonFlux itself did
        own: v.optional(v.boolean()),
    })
        .index("by_number", ["serverId", "recordNo"])
        .index("by_about", ["serverId", "aboutId", "admittedAt"])
        .index("by_source", ["serverId", "sourceKey"])
        .index("by_work", ["serverId", "actionable", "nextCheckAt", "recordNo"])
        .index("by_cleanup", ["cleanupAt"])
        .index("by_deadline", ["delivery.state", "delivery.grant.dispatchExpiresAt"])
        .index("by_destination", ["serverId", "delivery.channelId"])
        .index("by_active_expiry", ["actionable", "expiresAt"])
        .index("by_global_work", ["actionable", "nextCheckAt"])
        .index("by_member_data", ["authorId", "serverId"]),
    // Each author a bulk deletion record counts, so a member's own data request finds the records that name them
    metadataLogAuthors: defineTable({
        serverId: v.string(),
        recordNo: v.number(),
        userId: v.string(),
        count: v.number(),
    })
        .index("by_record", ["serverId", "recordNo"])
        .index("by_member_data", ["userId", "serverId"]),
    metadataLogAttempts: defineTable({
        serverId: v.string(),
        recordNo: v.number(),
        generation: v.number(),
        delivery: metadataDeliveryValidator,
        claimToken: v.optional(v.string()),
    }).index("by_binding", ["serverId", "recordNo", "generation"]),
    metadataLogReceipts: defineTable({
        serverId: v.string(),
        messageId: v.string(),
        actorId: v.string(),
        operationKey: v.string(),
        expiresAt: v.number(),
    })
        .index("by_source", ["serverId", "messageId"])
        .index("by_expiry", ["expiresAt"]),
    metadataLogCoreFences: defineTable({
        serverId: v.string(),
        scope: v.literal("moderation"),
        createdAt: v.number(),
        messageId: v.string(),
        actorId: v.string(),
        operationKey: v.string(),
    }).index("by_scope", ["serverId", "scope"]),
    voiceGenerators: defineTable({
        serverId: v.string(),
        channelId: v.string(),
        categoryId: v.union(v.string(), v.null()),
        template: v.string(),
        userLimit: v.union(v.number(), v.null()),
        region: v.union(v.string(), v.null()),
        // False stops the room controls card. Left out means on
        panel: v.optional(v.boolean()),
        revision: v.number(),
        createdAt: v.number(),
        updatedAt: v.number(),
    }).index("by_channel", ["serverId", "channelId"]),
    // At most five sticky messages per server. messageId is the copy the bot posted last
    stickyMessages: defineTable({
        serverId: v.string(),
        channelId: v.string(),
        content: v.string(),
        intervalSeconds: v.number(),
        messageId: v.union(v.string(), v.null()),
        revision: v.number(),
        updatedAt: v.number(),
        updatedBy: v.string(),
        // Why it stopped, until it is saved again, and since when
        problem: v.optional(v.union(v.literal("channel"), v.literal("permission"))),
        problemAt: v.optional(v.number()),
    }).index("by_channel", ["serverId", "channelId"]),
    // The one dashboard link channel per server, created by the bot
    sidebarLinks: defineTable({
        serverId: v.string(),
        channelId: v.string(),
        revision: v.number(),
        updatedAt: v.number(),
        updatedBy: v.string(),
    }).index("by_server", ["serverId"]),
    // Security alert switches, the action switches, which read as off while absent, the bots and webhooks staff expect,
    // and the invite list the bot last read for the dashboard with each invite's code
    alertSettings: defineTable({
        serverId: v.string(),
        invites: v.boolean(),
        bots: v.boolean(),
        webhooks: v.boolean(),
        privileges: v.boolean(),
        impersonation: v.boolean(),
        kickBots: v.optional(v.boolean()),
        deleteWebhooks: v.optional(v.boolean()),
        removePermissions: v.optional(v.boolean()),
        expectedBotIds: v.array(v.string()),
        expectedWebhookIds: v.array(v.string()),
        updatedAt: v.number(),
        updatedBy: v.string(),
        inviteList: v.optional(
            v.object({
                readAt: v.number(),
                offset: v.optional(v.number()),
                more: v.boolean(),
                invites: v.array(
                    v.object({
                        ref: v.string(),
                        code: v.optional(v.string()),
                        channelId: v.string(),
                        inviterId: v.union(v.string(), v.null()),
                        uses: v.number(),
                        maxUses: v.number(),
                        expiresAt: v.union(v.string(), v.null()),
                        createdAt: v.string(),
                        temporary: v.boolean(),
                    }),
                ),
            }),
        ),
        inviteListExpiresAt: v.optional(v.number()),
    })
        .index("by_server", ["serverId"])
        .index("by_invite_expiry", ["inviteListExpiresAt"]),
    // Native actions the bot claimed on an alert. key is the alert's cause, so a redelivered event claims nothing. A row
    // starts pending and takes its outcome once. Rows expire after 24 hours, since the posted record keeps the result
    alertActions: defineTable({
        serverId: v.string(),
        key: v.string(),
        action: v.union(v.literal("kickBots"), v.literal("deleteWebhooks"), v.literal("removePermissions")),
        targetId: v.string(),
        targetName: v.optional(v.string()),
        permissions: v.optional(v.array(v.string())),
        outcome: v.union(v.literal("pending"), v.literal("succeeded"), v.literal("failed"), v.literal("uncertain")),
        createdAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_server_key", ["serverId", "key"])
        .index("by_server_outcome", ["serverId", "outcome"])
        .index("by_expiry", ["expiresAt"]),
    // The channels a server-wide lockdown leaves alone, whether it ends live stages and which guild features it pauses
    lockdownSettings: defineTable({
        serverId: v.string(),
        exemptChannelIds: v.array(v.string()),
        endLiveStages: v.optional(v.boolean()),
        pauseInvites: v.optional(v.boolean()),
        pauseMemberDms: v.optional(v.boolean()),
        updatedAt: v.number(),
        updatedBy: v.string(),
    }).index("by_server", ["serverId"]),
    // A server's latest lockdown. A new one replaces it, and counts are kept per channel state so a status reads one row
    lockdowns: defineTable({
        serverId: v.string(),
        state: lockdownState,
        origin: lockdownOrigin,
        reason: v.string(),
        startedBy: v.optional(v.string()),
        startedAt: v.number(),
        endedBy: v.optional(v.string()),
        endReason: v.optional(v.string()),
        endedAt: v.optional(v.number()),
        counts: lockdownCounts,
        notesDue: v.optional(v.array(v.union(v.literal("started"), v.literal("ended")))),
        pausedToggles: v.optional(v.array(lockdownFeatureToggle)),
        failedToggles: v.optional(v.array(lockdownFeatureToggle)),
        togglePhase: v.optional(v.union(v.literal("lock"), v.literal("restore"))),
        // While a toggle step is owed: That it is, when it is due, and how often it failed so far
        toggleDue: v.optional(v.literal(true)),
        toggleCheckAt: v.optional(v.number()),
        toggleTries: v.optional(v.number()),
    })
        .index("by_server", ["serverId"])
        .index("by_toggle_due", ["toggleDue", "toggleCheckAt"]),
    // One row per channel of the latest lockdown, holding what the channel's overwrites were before it. At most one row per channel of a
    // server, which holds at most 500, and the next lockdown of the server replaces them
    lockdownChannels: defineTable(lockdownChannelFields)
        .index("by_server_channel", ["serverId", "channelId"])
        .index("by_server_state", ["serverId", "state", "nextCheckAt"])
        .index("by_global_due", ["active", "nextCheckAt"]),
    // A server's jail role and channel, and how far the pass that writes the role's channel overwrites got
    jailSettings: defineTable({
        serverId: v.string(),
        enabled: v.boolean(),
        roleId: v.optional(v.string()),
        channelId: v.optional(v.string()),
        setup: v.optional(
            v.object({
                state: v.union(v.literal("running"), v.literal("done")),
                total: v.number(),
                done: v.number(),
                problems: v.array(
                    v.object({ channelId: v.string(), state: v.union(v.literal("failed"), v.literal("uncertain")) }),
                ),
                moreProblems: v.number(),
                updatedAt: v.number(),
            }),
        ),
        updatedAt: v.number(),
        updatedBy: v.string(),
    }).index("by_server", ["serverId"]),
    // One row per jailed member, kept when they leave so a rejoin cannot escape. roleIds are the roles they get back, written before the
    // one edit that takes them away. The row goes when the unjail is confirmed, and the jail's case keeps the history
    jailRecords: defineTable({
        serverId: v.string(),
        userId: v.string(),
        state: v.union(
            v.literal("jailing"),
            v.literal("active"),
            v.literal("jail-uncertain"),
            v.literal("releasing"),
            v.literal("release-uncertain"),
        ),
        roleIds: v.array(v.string()),
        caseNo: v.number(),
        releaseCaseNo: v.optional(v.number()),
        actorId: v.optional(v.string()),
        createdAt: v.number(),
        releaseAt: v.optional(v.number()),
        // Present while a release is due at nextCheckAt, so the work dispatcher reads only these
        timed: v.optional(v.literal(true)),
        nextCheckAt: v.optional(v.number()),
    })
        .index("by_server_user", ["serverId", "userId"])
        .index("by_server_state", ["serverId", "state", "releaseAt"])
        .index("by_server_due", ["serverId", "timed", "nextCheckAt"])
        .index("by_global_due", ["timed", "nextCheckAt"])
        .index("by_member_data", ["userId", "serverId"]),
    // Which roles hold which bot-only staff rights, and each right's limit. Off until the server owner turns it on
    rightsSettings: defineTable({
        serverId: v.string(),
        enabled: v.boolean(),
        grants: v.array(v.object({ roleId: v.string(), rights: v.array(botRight) })),
        limits: v.object({
            kick: rightsLimit,
            ban: rightsLimit,
            timeout: rightsLimit,
            purge: rightsLimit,
            slowmode: rightsLimit,
            lock: rightsLimit,
            quarantine: rightsLimit,
            jail: rightsLimit,
        }),
        updatedAt: v.number(),
        updatedBy: v.string(),
    }).index("by_server", ["serverId"]),
    // One row per action through a right, counted in the transaction that allows it. Rows last as long as the longest window a limit can have
    rightsUsage: defineTable({
        serverId: v.string(),
        userId: v.string(),
        right: botRight,
        at: v.number(),
        expiresAt: v.number(),
    })
        .index("by_member_right", ["serverId", "userId", "right", "at"])
        .index("by_server_right", ["serverId", "right", "at"])
        .index("by_expiry", ["expiresAt"]),
    // A member whose bot-only rights are off until the owner clears them. It stays, whatever happens to the member's roles
    rightsSuspensions: defineTable({
        serverId: v.string(),
        userId: v.string(),
        reason: v.union(v.literal("limit"), v.literal("anti-nuke")),
        right: v.optional(botRight),
        at: v.number(),
    }).index("by_server_user", ["serverId", "userId"]),
    // Anti-nuke settings, all off until a server turns them on. nextIncidentNo numbers the server's incidents
    antiNukeSettings: defineTable({
        serverId: v.string(),
        enabled: v.boolean(),
        mode: v.union(v.literal("dry-run"), v.literal("enforce")),
        limits: v.object({
            bans: antiNukeLimit,
            kicks: antiNukeLimit,
            channels: antiNukeLimit,
            roles: antiNukeLimit,
        }),
        response: v.union(v.literal("strip"), v.literal("kick"), v.literal("ban")),
        lockdown: v.boolean(),
        trustedIds: v.array(v.string()),
        nextIncidentNo: v.number(),
        updatedAt: v.number(),
        updatedBy: v.string(),
    }).index("by_server", ["serverId"]),
    // A server's newest 200 anti-nuke incidents: What was observed, what was done and how it ended. A new incident past that deletes the oldest
    antiNukeIncidents: defineTable({
        serverId: v.string(),
        incidentNo: v.number(),
        actorId: v.string(),
        actorKind: v.union(
            v.literal("staff"),
            v.literal("bot"),
            v.literal("high"),
            v.literal("owner"),
            v.literal("trusted"),
        ),
        rule: v.string(),
        counts: v.record(v.string(), v.number()),
        firstAt: v.number(),
        lastAt: v.number(),
        mode: v.union(v.literal("dry-run"), v.literal("enforce")),
        response: v.union(v.literal("strip"), v.literal("kick"), v.literal("ban"), v.literal("alert")),
        outcome: v.union(
            v.literal("alert"),
            v.literal("pending"),
            v.literal("none"),
            v.literal("succeeded"),
            v.literal("failed"),
            v.literal("uncertain"),
        ),
        removedRoleIds: v.array(v.string()),
        lockdown: v.union(
            v.literal("none"),
            v.literal("not-allowed"),
            v.literal("started"),
            v.literal("already-on"),
            v.literal("failed"),
        ),
        restoredAt: v.optional(v.number()),
        restoredBy: v.optional(v.string()),
        restoreOutcome: v.optional(v.union(v.literal("succeeded"), v.literal("failed"), v.literal("uncertain"))),
        restoreLeftRoleIds: v.optional(v.array(v.string())),
        restoreGoneRoleIds: v.optional(v.array(v.string())),
        createdAt: v.number(),
    })
        .index("by_server_number", ["serverId", "incidentNo"])
        .index("by_server_actor", ["serverId", "actorId", "createdAt"])
        .index("by_server_outcome", ["serverId", "outcome", "incidentNo"])
        .index("by_created", ["createdAt"]),
    // Help desk settings. guardDueAt is the next thread budget pass while the guard is on, and warnedAt the last cap warning
    helpDeskSettings: defineTable({
        serverId: v.string(),
        forumIds: v.array(v.string()),
        greeting: v.union(v.string(), v.null()),
        solvedTag: v.string(),
        nudgeHours: v.union(v.number(), v.null()),
        guardChannelId: v.union(v.string(), v.null()),
        autoArchive: v.boolean(),
        guardDueAt: v.optional(v.number()),
        warnedAt: v.optional(v.number()),
        revision: v.number(),
        updatedAt: v.number(),
        updatedBy: v.string(),
    })
        .index("by_server", ["serverId"])
        .index("by_guard_due", ["guardDueAt"]),
    // At most 50 saved answers per server
    helpDeskAnswers: defineTable({
        serverId: v.string(),
        name: v.string(),
        title: v.string(),
        content: v.string(),
        updatedAt: v.number(),
        updatedBy: v.string(),
    }).index("by_name", ["serverId", "name"]),
    // A help post waiting for its reply reminder. The row is deleted when the reminder is claimed, and the author is read from Fluxer then
    helpDeskPosts: defineTable({ serverId: v.string(), threadId: v.string(), forumId: v.string(), nudgeAt: v.number() })
        .index("by_thread", ["serverId", "threadId"])
        .index("by_server_due", ["serverId", "nudgeAt"])
        .index("by_global_due", ["nudgeAt"]),
    voiceRooms: defineTable({
        serverId: v.string(),
        channelId: v.string(),
        ownerId: v.string(),
        generatorChannelId: v.string(),
        createdAt: v.number(),
        // The room controls card in the room's chat, and what the bot last read of the room for its website page, including the lock
        panelMessageId: v.optional(v.string()),
        // Permission bits a lock or hide took from an explicit allow for everyone, in decimal, which unlock and show give back
        heldAllow: v.optional(v.string()),
        // The members a lock gave Connect so they can rejoin, which unlock takes back. Empty once unlocked
        lockGrants: v.optional(v.array(v.string())),
        view: v.optional(
            v.object({
                name: v.string(),
                userLimit: v.number(),
                hidden: v.boolean(),
                locked: v.boolean(),
                region: v.union(v.string(), v.null()),
                regions: v.optional(v.array(v.object({ id: v.string(), name: v.string() }))),
                observedAt: v.number(),
            }),
        ),
    })
        .index("by_channel", ["serverId", "channelId"])
        .index("by_owner", ["serverId", "ownerId"])
        .index("by_member_data", ["ownerId", "serverId"]),
    // Rules for built-in commands, at most one per command. An empty list means every channel or role, and a rule has at least one limit
    commandRules: defineTable({
        serverId: v.string(),
        command: v.string(),
        channelIds: v.array(v.string()),
        roleIds: v.array(v.string()),
        updatedAt: v.number(),
    }).index("by_command", ["serverId", "command"]),
    // Looking for group. Settings exist once a manager changed one. A group row lives while the group is open and is deleted when it starts,
    // is cancelled or expires, together with its member rows. The host is not a member row
    lfgSettings: defineTable({
        serverId: v.string(),
        enabled: v.boolean(),
        channelId: v.union(v.string(), v.null()),
        generatorChannelId: v.union(v.string(), v.null()),
        expiryMinutes: v.number(),
        maxSize: v.number(),
        memberGroups: v.number(),
        serverGroups: v.number(),
        nextGroupNo: v.number(),
    }).index("by_server", ["serverId"]),
    lfgGroups: defineTable({
        serverId: v.string(),
        groupNo: v.number(),
        hostId: v.string(),
        activity: v.string(),
        size: v.number(),
        note: v.optional(v.string()),
        startsAt: v.optional(v.number()),
        channelId: v.string(),
        messageId: v.union(v.string(), v.null()),
        expiresAt: v.number(),
        // When the bot opens the room of a full group that waits for its start time
        roomDueAt: v.optional(v.number()),
        createdAt: v.number(),
    })
        .index("by_number", ["serverId", "groupNo"])
        .index("by_server_expiry", ["serverId", "expiresAt"])
        .index("by_global_expiry", ["expiresAt"])
        .index("by_room_due", ["serverId", "roomDueAt"])
        .index("by_global_room_due", ["roomDueAt"])
        .index("by_member_data", ["hostId", "serverId"]),
    lfgMembers: defineTable({ serverId: v.string(), groupNo: v.number(), userId: v.string(), joinedAt: v.number() })
        .index("by_group", ["serverId", "groupNo", "userId"])
        .index("by_member_data", ["userId", "serverId"]),
    cleanupSettings: defineTable({
        serverId: v.string(),
        enabled: v.boolean(),
        revision: v.number(),
        policies: v.number(),
        receipts: v.number(),
        nextSweepNo: v.number(),
        nextTargetNo: v.number(),
        acceptedCreatedAt: v.optional(v.number()),
        acceptedMessageId: v.optional(v.string()),
    }).index("by_server", ["serverId"]),
    cleanupPolicies: defineTable({
        serverId: v.string(),
        channelId: v.string(),
        revision: v.number(),
        enabled: v.boolean(),
        ageMs: v.number(),
        ownerId: v.string(),
        excludedAuthorIds: v.array(v.string()),
        excludedMessageIds: v.array(v.string()),
        nextCheckAt: v.number(),
        sweepNo: v.optional(v.number()),
        blockedReason: v.optional(v.string()),
        // How often in a row the channel could not be cleaned, which makes each next wait longer
        tries: v.optional(v.number()),
        // Everything before this ID was read by a finished sweep and stays, in the channel and in readThreads. Every message is read
        // again once a day, by the sweep that started at fullSweepAt
        keptBefore: v.optional(v.string()),
        fullSweepAt: v.optional(v.number()),
        readThreads: v.optional(v.array(v.string())),
        acceptedCreatedAt: v.optional(v.number()),
        acceptedMessageId: v.optional(v.string()),
    })
        .index("by_channel", ["serverId", "channelId"])
        .index("by_due", ["serverId", "enabled", "nextCheckAt"])
        .index("by_blocked", ["serverId", "enabled", "blockedReason"])
        .index("by_global_due", ["enabled", "nextCheckAt"]),
    cleanupSweeps: defineTable({
        serverId: v.string(),
        ...cleanupBindingFields,
        threadId: v.optional(v.string()),
        ownerId: v.string(),
        cutoffAt: v.number(),
        before: v.string(),
        // The policy's keptBefore when the sweep started, unless it reads everything, whether the last page reached it, and the
        // threads read to their end so far
        floor: v.optional(v.string()),
        atFloor: v.optional(v.boolean()),
        readThreads: v.optional(v.array(v.string())),
        pageNo: v.number(),
        state: v.union(v.literal("active"), v.literal("complete"), v.literal("cancelled")),
        counts: cleanupCounts,
        createdAt: v.number(),
        updatedAt: v.number(),
        expiresAt: v.optional(v.number()),
    })
        .index("by_number", ["serverId", "sweepNo"])
        .index("by_expiry", ["expiresAt"]),
    cleanupPages: defineTable({
        serverId: v.string(),
        ...cleanupBindingFields,
        threadId: v.optional(v.string()),
        pageNo: v.number(),
        before: v.string(),
        nextBefore: v.optional(v.string()),
        empty: v.boolean(),
        items: v.array(cleanupPageItem),
        persistedAt: v.number(),
    }).index("by_sweep", ["serverId", "sweepNo"]),
    cleanupTargets: defineTable({
        serverId: v.string(),
        ...cleanupTargetBindingFields,
        threadId: v.optional(v.string()),
        ownerId: v.string(),
        state: cleanupTargetState,
        message: cleanupMessage,
        active: v.boolean(),
        replayBlocked: v.boolean(),
        createdAt: v.number(),
        updatedAt: v.number(),
        grant: v.optional(cleanupGrant),
        claimedAt: v.optional(v.number()),
        claimToken: v.optional(v.string()),
        finishedAt: v.optional(v.number()),
        noDispatch: v.optional(v.literal(true)),
        expiresAt: v.optional(v.number()),
        reason: v.optional(v.string()),
        observation: v.optional(cleanupObservation),
        absenceObservedAt: v.optional(v.number()),
        lateOutcome: v.optional(v.union(v.literal("deleted"), v.literal("failed"), v.literal("uncertain"))),
        reassessedAt: v.optional(v.number()),
    })
        .index("by_number", ["serverId", "targetNo"])
        .index("by_page", ["serverId", "sweepNo", "pageNo", "targetNo"])
        .index("by_sweep_active", ["serverId", "sweepNo", "active"])
        .index("by_message_replay", ["serverId", "channelId", "messageId", "active", "replayBlocked"])
        .index("by_channel", ["serverId", "channelId", "targetNo"])
        .index("by_channel_active", ["serverId", "channelId", "active"])
        .index("by_recovery_unresolved", ["serverId", "state", "replayBlocked", "updatedAt"])
        .index("by_deadline", ["state", "grant.dispatchExpiresAt"])
        .index("by_expiry", ["expiresAt"]),
    cleanupReceipts: defineTable({
        serverId: v.string(),
        messageId: v.string(),
        actorId: v.string(),
        operationKey: v.string(),
        expiresAt: v.number(),
    })
        .index("by_source", ["serverId", "messageId"])
        .index("by_expiry", ["expiresAt"]),
    suggestionSettings: defineTable({
        serverId: v.string(),
        enabled: v.boolean(),
        revision: v.number(),
        channelId: v.optional(v.string()),
        nextSuggestionNo: v.number(),
        suggestions: v.number(),
        voters: v.number(),
        staffReceipts: v.number(),
        memberReceipts: v.number(),
        dirty: v.number(),
        blocked: v.number(),
        acceptedCreatedAt: v.optional(v.number()),
        acceptedMessageId: v.optional(v.string()),
    }).index("by_server", ["serverId"]),
    suggestions: defineTable({
        serverId: v.string(),
        suggestionNo: v.number(),
        revision: v.number(),
        authorId: v.string(),
        channelId: v.string(),
        text: v.string(),
        state: suggestionState,
        up: v.number(),
        down: v.number(),
        voters: v.number(),
        desiredRevision: v.number(),
        publishedRevision: v.number(),
        cardGeneration: v.number(),
        cardState: suggestionCardState,
        dirty: v.boolean(),
        dueAt: v.number(),
        nextCheckAt: v.number(),
        createdAt: v.number(),
        updatedAt: v.number(),
        sourceId: v.string(),
        sourceCreatedAt: v.number(),
        sourceKey: v.string(),
        acceptedCreatedAt: v.number(),
        acceptedMessageId: v.string(),
        reason: v.optional(v.string()),
        statusBy: v.optional(v.string()),
        statusAt: v.optional(v.number()),
        historyExpiresAt: v.optional(v.number()),
        cleanupAt: v.optional(v.number()),
        forgetting: v.boolean(),
        postNo: v.optional(v.number()),
        attemptId: v.optional(v.id("publishingAttempts")),
        threadId: v.optional(v.string()),
    })
        .index("by_number", ["serverId", "suggestionNo"])
        .index("by_source", ["serverId", "sourceId"])
        .index("by_channel", ["serverId", "channelId", "suggestionNo"])
        .index("by_channel_state", ["serverId", "channelId", "state", "suggestionNo"])
        .index("by_state", ["serverId", "state", "suggestionNo"])
        .index("by_work", ["serverId", "dirty", "nextCheckAt"])
        .index("by_history", ["cleanupAt"])
        .index("by_global_work", ["dirty", "nextCheckAt"])
        .index("by_member_data", ["authorId", "serverId"]),
    suggestionVotes: defineTable({
        serverId: v.string(),
        suggestionNo: v.number(),
        userId: v.string(),
        joinedAt: v.string(),
        choice: suggestionChoice,
        acceptedSourceKey: v.string(),
        acceptedCreatedAt: v.number(),
        acceptedMessageId: v.string(),
        observedAt: v.number(),
        // A vote a reaction on the card set last. Absent for a command vote
        via: v.optional(v.literal("reaction")),
    })
        .index("by_suggestion_user", ["serverId", "suggestionNo", "userId"])
        .index("by_member_data", ["userId", "serverId"]),
    suggestionReceipts: defineTable({
        serverId: v.string(),
        messageId: v.string(),
        actorId: v.string(),
        category: v.union(v.literal("staff"), v.literal("member")),
        operationKey: v.string(),
        createdAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_source", ["serverId", "messageId"])
        .index("by_expiry", ["expiresAt"]),
    milestoneSettings: defineTable({
        serverId: v.string(),
        enabled: v.boolean(),
        revision: v.number(),
        activatedAt: v.number(),
        accounts: v.number(),
        enrollments: v.number(),
        deliveries: v.number(),
        staffReceipts: v.number(),
        memberReceipts: v.number(),
        discoveryCursor: v.optional(v.string()),
        discoveryThroughAt: v.optional(v.number()),
    }).index("by_server", ["serverId"]),
    milestoneRoutes: defineTable({
        serverId: v.string(),
        kind: milestoneKind,
        revision: v.number(),
        intentRevision: v.number(),
        audienceGeneration: v.number(),
        createdBy: v.string(),
        channelId: v.string(),
        zone: v.string(),
        time: v.string(),
        fold: milestoneFold,
        template: milestoneTemplate,
        content: publishingContent,
        canonicalContent: publishingContent,
        configured: v.boolean(),
        enabled: v.boolean(),
        activatedAt: v.number(),
        createdAt: v.number(),
        updatedAt: v.number(),
    }).index("by_kind", ["serverId", "kind"]),
    milestoneMembers: defineTable({
        serverId: v.string(),
        userId: v.string(),
        revision: v.number(),
        acceptedCreatedAt: v.number(),
        acceptedMessageId: v.string(),
        expiresAt: v.number(),
    })
        .index("by_user", ["serverId", "userId"])
        .index("by_expiry", ["expiresAt"])
        .index("by_member_data", ["userId", "serverId"]),
    milestoneEnrollments: defineTable({
        serverId: v.string(),
        userId: v.string(),
        kind: milestoneKind,
        revision: v.number(),
        joinedAt: v.string(),
        audienceGeneration: v.number(),
        channelId: v.string(),
        consentedAt: v.number(),
        observedAt: v.number(),
        monthDay: v.optional(v.string()),
        nextCheckAt: v.number(),
        nextYear: v.number(),
        generation: v.number(),
        deliveryId: v.optional(v.id("milestoneDeliveries")),
        // A birthday sign-up's choice to show its month and day on the member's profile. Absent means off, and every new sign-up starts off
        showOnProfile: v.optional(v.boolean()),
    })
        .index("by_user_kind", ["serverId", "userId", "kind"])
        .index("by_discovery", ["serverId", "nextCheckAt"])
        .index("by_server_kind_due", ["serverId", "kind", "nextCheckAt"])
        .index("by_member_epoch", ["serverId", "userId", "joinedAt"])
        .index("by_global_discovery", ["nextCheckAt"])
        .index("by_member_data", ["userId", "serverId"]),
    milestoneDeliveries: defineTable({
        serverId: v.string(),
        ...milestoneBindingFields,
        channelId: v.string(),
        zone: v.string(),
        time: v.string(),
        fold: milestoneFold,
        dueAt: v.number(),
        offsetMinutes: v.number(),
        template: milestoneTemplate,
        content: publishingContent,
        active: v.boolean(),
        state: milestoneState,
        reason: v.optional(milestoneReason),
        nextCheckAt: v.number(),
        createdAt: v.number(),
        claimedAt: v.optional(v.number()),
        postNo: v.optional(v.number()),
        attemptId: v.optional(v.id("publishingAttempts")),
        historyExpiresAt: v.optional(v.number()),
    })
        .index("by_recovery", ["serverId", "active", "state", "dueAt"])
        .index("by_member_active", ["serverId", "userId", "active"])
        .index("by_route", ["serverId", "kind", "createdAt"])
        .index("by_route_due", ["serverId", "kind", "active", "dueAt"])
        .index("by_history", ["historyExpiresAt"])
        .index("by_server_due", ["serverId", "active", "dueAt"])
        .index("by_global_due", ["active", "dueAt"])
        .index("by_member_data", ["userId", "serverId"]),
    milestoneReceipts: defineTable({
        serverId: v.string(),
        messageId: v.string(),
        actorId: v.string(),
        channelId: v.optional(v.string()),
        category: v.union(v.literal("staff"), v.literal("member")),
        operationKey: v.string(),
        createdAt: v.number(),
        receiptExpiresAt: v.optional(v.number()),
        expiresAt: v.number(),
    })
        .index("by_source", ["serverId", "messageId"])
        .index("by_receipt_expiry", ["receiptExpiresAt"])
        .index("by_expiry", ["expiresAt"])
        .index("by_member_data", ["actorId", "serverId"]),
    milestoneConsumed: defineTable({
        serverId: v.string(),
        userId: v.string(),
        kind: milestoneKind,
        epoch: v.string(),
        year: v.number(),
        createdAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_binding", ["serverId", "userId", "kind", "epoch", "year"])
        .index("by_expiry", ["expiresAt"])
        .index("by_member_data", ["userId", "serverId"]),
    scheduleSettings: defineTable({
        serverId: v.string(),
        enabled: v.boolean(),
        revision: v.number(),
        activatedAt: v.number(),
        nextScheduleNo: v.number(),
        nextOccurrenceNo: v.number(),
        definitions: v.number(),
        // No longer counted. Rows written before the cap was removed keep it
        deliveries: v.optional(v.number()),
        receipts: v.number(),
        discoveryCursor: v.optional(v.string()),
        discoveryThroughAt: v.optional(v.number()),
    }).index("by_server", ["serverId"]),
    schedules: defineTable({
        serverId: v.string(),
        scheduleNo: v.number(),
        name: v.string(),
        revision: v.number(),
        planRevision: v.number(),
        createdBy: v.string(),
        channelId: v.string(),
        calendar: scheduleCalendar,
        source: scheduleSource,
        content: publishingContent,
        canonicalContent: publishingContent,
        enabled: v.boolean(),
        cancelled: v.boolean(),
        activatedAt: v.number(),
        createdAt: v.number(),
        updatedAt: v.number(),
        // The index of the next date to add, absent for the first dates only, and when the backend next adds dates. released
        // says the schedule no longer counts toward the 50, because it was cancelled or has no date left to post
        nextIndex: v.optional(v.number()),
        extendAt: v.optional(v.number()),
        lastSkipped: v.optional(civilSkipped),
        released: v.optional(v.boolean()),
    })
        .index("by_number", ["serverId", "scheduleNo"])
        .index("by_name", ["serverId", "name"])
        .index("by_active", ["serverId", "enabled", "cancelled", "released"])
        .index("by_extend", ["extendAt"]),
    scheduleDeliveries: defineTable({
        serverId: v.string(),
        scheduleNo: v.number(),
        planRevision: v.number(),
        occurrenceNo: v.number(),
        channelId: v.string(),
        source: scheduleSource,
        content: publishingContent,
        canonicalContent: publishingContent,
        localMinute: v.string(),
        zone: v.string(),
        offsetMinutes: v.number(),
        dueAt: v.number(),
        state: scheduleDeliveryState,
        reason: v.optional(scheduleDeliveryReason),
        active: v.boolean(),
        nextCheckAt: v.number(),
        createdAt: v.number(),
        claimedAt: v.optional(v.number()),
        postNo: v.optional(v.number()),
        attemptId: v.optional(v.id("publishingAttempts")),
        historyExpiresAt: v.optional(v.number()),
    })
        .index("by_recovery", ["serverId", "active", "state", "dueAt"])
        .index("by_schedule_occurrence", ["serverId", "scheduleNo", "occurrenceNo"])
        .index("by_schedule_active_due", ["serverId", "scheduleNo", "active", "dueAt"])
        .index("by_discovery", ["serverId", "active", "nextCheckAt"])
        .index("by_global_discovery", ["active", "nextCheckAt"])
        .index("by_server_due", ["serverId", "active", "dueAt"])
        .index("by_global_due", ["active", "dueAt"])
        .index("by_history", ["historyExpiresAt"]),
    scheduleReceipts: defineTable({
        serverId: v.string(),
        messageId: v.string(),
        actorId: v.string(),
        operationKey: v.string(),
        createdAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_source", ["serverId", "messageId"])
        .index("by_expiry", ["expiresAt"]),
    eventSettings: defineTable({
        serverId: v.string(),
        enabled: v.boolean(),
        threads: v.optional(v.boolean()),
        // Whether reminders mention the members who are going. Absent means yes
        mentions: v.optional(v.boolean()),
        revision: v.number(),
        nextEventNo: v.number(),
        nextOccurrenceNo: v.number(),
        definitions: v.number(),
        // No longer counted. Rows written before the cap was removed keep it
        occurrences: v.optional(v.number()),
        rsvps: v.number(),
        receipts: v.number(),
    }).index("by_server", ["serverId"]),
    events: defineTable({
        serverId: v.string(),
        eventNo: v.number(),
        name: v.string(),
        revision: v.number(),
        channelId: v.string(),
        title: v.string(),
        description: v.string(),
        capacity: v.union(v.null(), v.number()),
        reminderOffsets: v.array(v.number()),
        state: eventsState,
        participationStarted: v.boolean(),
        calendar: v.optional(eventsCalendar),
        template: v.optional(eventsTemplate),
        cardPostNo: v.optional(v.number()),
        endsAt: v.optional(v.number()),
        createdAt: v.number(),
        updatedAt: v.number(),
        activatedAt: v.optional(v.number()),
        terminalAt: v.optional(v.number()),
        historyExpiresAt: v.optional(v.number()),
        forgetting: v.optional(v.boolean()),
        // The forum post that holds the card or the discussion thread started on it, and when the bot next opens or closes it
        postId: v.optional(v.string()),
        threadId: v.optional(v.string()),
        threadDueAt: v.optional(v.number()),
        // As on schedules. firstStartsAt is the start of the event's first date once a change moved it off its calendar
        nextIndex: v.optional(v.number()),
        extendAt: v.optional(v.number()),
        lastSkipped: v.optional(civilSkipped),
        released: v.optional(v.boolean()),
        firstStartsAt: v.optional(v.number()),
        notice: v.optional(eventsNotice),
        noticeDueAt: v.optional(v.number()),
        // When the bot next changes the posted card, since a date started or the event was cancelled
        cardDueAt: v.optional(v.number()),
        cardWork: v.optional(eventsCardWork),
    })
        .index("by_number", ["serverId", "eventNo"])
        .index("by_name", ["serverId", "name"])
        .index("by_channel", ["serverId", "channelId", "eventNo"])
        .index("by_channel_state", ["serverId", "channelId", "state", "eventNo"])
        .index("by_card_due", ["serverId", "cardDueAt"])
        .index("by_global_card_due", ["cardDueAt"])
        .index("by_history", ["historyExpiresAt"])
        .index("by_state_end", ["state", "endsAt"])
        .index("by_thread_due", ["serverId", "threadDueAt"])
        .index("by_global_thread_due", ["threadDueAt"])
        .index("by_extend", ["extendAt"])
        .index("by_notice_due", ["serverId", "noticeDueAt"])
        .index("by_global_notice_due", ["noticeDueAt"]),
    eventOccurrences: defineTable({
        serverId: v.string(),
        eventNo: v.number(),
        occurrenceNo: v.number(),
        revision: v.number(),
        date: eventsDate,
        state: eventsState,
        participationStarted: v.boolean(),
        capacity: v.union(v.null(), v.number()),
        going: v.number(),
        waitlisted: v.number(),
        rsvps: v.number(),
        nextQueueOrder: v.number(),
        workGeneration: v.number(),
        workActive: v.boolean(),
        nextCheckAt: v.number(),
        workAfterQueue: v.optional(v.number()),
        workResetAt: v.optional(v.number()),
        claimToken: v.optional(v.string()),
        leaseExpiresAt: v.optional(v.number()),
        headId: v.optional(v.id("eventRsvps")),
        terminalAt: v.optional(v.number()),
        participationExpiresAt: v.optional(v.number()),
        historyExpiresAt: v.optional(v.number()),
    })
        .index("by_number", ["serverId", "eventNo", "occurrenceNo"])
        .index("by_event_state", ["serverId", "eventNo", "state", "date.startsAt"])
        .index("by_history", ["historyExpiresAt"])
        .index("by_state_start", ["state", "date.startsAt"])
        .index("by_state_end", ["state", "date.endsAt"])
        .index("by_participation_expiry", ["participationExpiresAt"])
        .index("by_work", ["serverId", "workActive", "eventNo", "occurrenceNo"])
        .index("by_global_work", ["workActive", "nextCheckAt"]),
    eventRsvps: defineTable({
        serverId: v.string(),
        eventNo: v.number(),
        occurrenceNo: v.number(),
        userId: v.string(),
        joinedAt: v.string(),
        membershipGeneration: v.number(),
        revision: v.number(),
        choice: eventsChoice,
        allocation: eventsAllocation,
        queueOrder: v.optional(v.number()),
        deferredUntil: v.optional(v.number()),
        acceptedCreatedAt: v.number(),
        acceptedMessageId: v.string(),
        observedAt: v.number(),
        createdAt: v.number(),
    })
        .index("by_member", ["serverId", "userId", "eventNo", "occurrenceNo"])
        .index("by_queue", ["serverId", "eventNo", "occurrenceNo", "allocation", "queueOrder"])
        .index("by_occurrence", ["serverId", "eventNo", "occurrenceNo", "userId"])
        .index("by_member_data", ["userId", "serverId"]),
    eventReceipts: defineTable({
        serverId: v.string(),
        messageId: v.string(),
        operationKey: v.string(),
        actorId: v.string(),
        createdAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_source", ["serverId", "messageId"])
        .index("by_expiry", ["expiresAt"]),
    eventDeliveries: defineTable({
        serverId: v.string(),
        eventNo: v.number(),
        occurrenceNo: v.number(),
        revision: v.number(),
        channelId: v.string(),
        offsetMinutes: v.number(),
        dueAt: v.number(),
        startsAt: v.number(),
        state: eventsDeliveryState,
        nextCheckAt: v.number(),
        claimedAt: v.optional(v.number()),
        postNo: v.optional(v.number()),
        attemptId: v.optional(v.id("publishingAttempts")),
        createdAt: v.number(),
    })
        .index("by_event", ["serverId", "eventNo"])
        .index("by_event_due", ["serverId", "eventNo", "state", "dueAt"])
        .index("by_due", ["serverId", "state", "nextCheckAt"])
        .index("by_binding", ["serverId", "eventNo", "occurrenceNo", "revision", "offsetMinutes"])
        .index("by_event_active", ["serverId", "eventNo", "state", "claimedAt"])
        .index("by_event_unattempted", ["serverId", "eventNo", "attemptId", "revision"])
        .index("by_due_unclaimed", ["serverId", "state", "claimedAt", "nextCheckAt"])
        .index("by_global_due", ["state", "claimedAt", "nextCheckAt"]),
    levelingSettings: defineTable({
        serverId: v.string(),
        config: levelingSettings,
        resetAt: v.optional(v.number()),
        profiles: v.number(),
        nextAuditNo: v.number(),
        dirty: v.number(),
        sweepAfterUserId: v.optional(v.string()),
        sweepPending: v.boolean(),
        // Whether the rank counts hold every profile. A server from before the score counts is counted in the background, and
        // countsAfterUserId is the last profile it counted. countsDropPending marks counts of an earlier season to delete
        countsReady: v.optional(v.boolean()),
        countsAfterUserId: v.optional(v.string()),
        countsDropPending: v.optional(v.boolean()),
    })
        .index("by_server", ["serverId"])
        .index("by_sweep", ["sweepPending"])
        .index("by_counts_ready", ["countsReady"])
        .index("by_counts_drop", ["countsDropPending"]),
    // The IDs of a server's newest voice XP requests, one row per server, so a repeated request credits nobody twice
    levelingVoiceBatches: defineTable({ serverId: v.string(), batchIds: v.array(v.string()) }).index("by_server", [
        "serverId",
    ]),
    // rankXp is the XP a profile is counted under in levelingScores, levelingBlocks and levelingLevels for its own scoreEpoch.
    // rankLevel is only on a profile counted before the score counts existed, under levelingLevels alone
    levelingProfiles: defineTable({
        serverId: v.string(),
        userId: v.string(),
        xp: v.number(),
        scoreEpoch: v.number(),
        adjustmentRevision: v.number(),
        correctedAt: v.optional(v.number()),
        resetAt: v.optional(v.number()),
        joinedAt: v.optional(v.string()),
        lastEventAt: v.optional(v.number()),
        lastAwardAt: v.optional(v.number()),
        digestExpiresAt: v.optional(v.number()),
        digests: v.array(v.object({ digest: v.string(), creditedAt: v.number() })),
        rewardMark: v.optional(v.number()),
        rewardDueAt: v.optional(v.number()),
        rankLevel: v.optional(v.number()),
        rankXp: v.optional(v.number()),
        // Voice XP: When the last credited time in a call ended, and what the member earned on that UTC day
        voiceAt: v.optional(v.number()),
        voiceDay: v.optional(v.number()),
        voiceXp: v.optional(v.number()),
        // Set while the member is not in the server. The score stays for their return but is on no leaderboard and in no rank count
        away: v.optional(v.literal(true)),
    })
        .index("by_user", ["serverId", "userId"])
        .index("by_reward_due", ["serverId", "rewardDueAt"])
        .index("by_score", ["serverId", "scoreEpoch", "xp", "userId"])
        .index("by_board", ["serverId", "scoreEpoch", "away", "xp", "userId"])
        .index("by_digest_expiry", ["digestExpiresAt"])
        .index("by_global_reward_due", ["rewardDueAt"])
        .index("by_member_data", ["userId", "serverId"]),
    // How many profiles with XP each level holds in a score epoch. A rank sums the levels above the member's
    levelingLevels: defineTable({
        serverId: v.string(),
        scoreEpoch: v.number(),
        level: v.number(),
        count: v.number(),
    }).index("by_level", ["serverId", "scoreEpoch", "level"]),
    // How many profiles with XP each 1,000 XP block of a level holds. A rank sums the blocks above the member's within its level
    levelingBlocks: defineTable({
        serverId: v.string(),
        scoreEpoch: v.number(),
        level: v.number(),
        block: v.number(),
        count: v.number(),
    }).index("by_block", ["serverId", "scoreEpoch", "level", "block"]),
    // How many profiles hold exactly this XP. A rank sums the scores above the member's within its block, and the member's own is the tie
    levelingScores: defineTable({
        serverId: v.string(),
        scoreEpoch: v.number(),
        xp: v.number(),
        count: v.number(),
    }).index("by_xp", ["serverId", "scoreEpoch", "xp"]),
    levelingAwardReceipts: defineTable({
        serverId: v.string(),
        messageId: v.string(),
        userId: v.string(),
        createdAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_source", ["serverId", "messageId"])
        .index("by_expiry", ["expiresAt"])
        .index("by_member_data", ["userId", "serverId"]),
    levelingManagementReceipts: defineTable({
        serverId: v.string(),
        messageId: v.string(),
        actorId: v.string(),
        operationKey: v.string(),
        createdAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_source", ["serverId", "messageId"])
        .index("by_expiry", ["expiresAt"]),
    levelingAudits: defineTable({
        serverId: v.string(),
        auditNo: v.number(),
        actorId: v.string(),
        userId: v.optional(v.string()),
        beforeXp: v.optional(v.number()),
        afterXp: v.optional(v.number()),
        reason: v.string(),
        createdAt: v.number(),
        type: v.union(v.literal("adjust"), v.literal("reset-member"), v.literal("reset-server")),
        scoreEpoch: v.number(),
        expiresAt: v.number(),
    })
        .index("by_number", ["serverId", "auditNo"])
        .index("by_expiry", ["expiresAt"])
        .index("by_member_data", ["userId", "serverId"]),
    ticketSettings: defineTable({
        serverId: v.string(),
        config: ticketSettings,
        nextCategoryRevision: v.number(),
        nextIntakeNo: v.number(),
        nextTicketNo: v.number(),
        nextEntryNo: v.number(),
        nextAttemptNo: v.number(),
        nextTranscriptNo: v.number(),
        // Active tickets, for metadata counters
        activeTickets: v.number(),
    }).index("by_server", ["serverId"]),
    ticketCategories: defineTable({
        serverId: v.string(),
        config: ticketCategory,
    })
        .index("by_name", ["serverId", "config.name"])
        // The categories that are on, for opening a ticket without naming one
        .index("by_enabled", ["serverId", "config.enabled", "config.name"]),
    // The canned replies a deleted category had, which its open tickets still answer with until a category of that name is created
    ticketRetiredCanned: defineTable({
        serverId: v.string(),
        name: v.string(),
        cannedReplies: v.array(ticketCanned),
    }).index("by_name", ["serverId", "name"]),
    ticketIntakes: defineTable({
        serverId: v.string(),
        intakeNo: v.number(),
        generation: v.number(),
        category: ticketIntakeCategory,
        requesterId: v.string(),
        joinedAt: v.string(),
        answers: v.array(v.string()),
        state: v.union(v.literal("draft"), v.literal("submitted"), v.literal("cancelled"), v.literal("expired")),
        createdAt: v.number(),
        expiresAt: v.number(),
        ticketNo: v.optional(v.number()),
    })
        .index("by_number", ["serverId", "intakeNo"])
        .index("by_user_live", ["serverId", "requesterId", "state", "expiresAt"])
        // A plain DM reply finds the member's drafts on every server
        .index("by_requester_live", ["requesterId", "state", "expiresAt"])
        .index("by_expiry", ["expiresAt"])
        .index("by_member_data", ["requesterId", "serverId"]),
    tickets: defineTable({
        serverId: v.string(),
        ticketNo: v.number(),
        intakeNo: v.number(),
        requesterId: v.string(),
        requesterJoinedAt: v.string(),
        // Members staff let into a private ticket besides its requester
        guestIds: v.optional(v.array(v.string())),
        category: ticketCategory,
        answers: v.array(v.string()),
        state: ticketState,
        generation: v.number(),
        botId: v.string(),
        createdAt: v.number(),
        channelId: v.optional(v.string()),
        channel: v.optional(ticketChannel),
        claimedBy: v.optional(v.string()),
        priority: v.union(v.literal("low"), v.literal("normal"), v.literal("high"), v.literal("urgent")),
        currentAttemptId: v.optional(v.id("ticketAttempts")),
        entryCount: v.number(),
        active: v.boolean(),
        nativeProtected: v.boolean(),
        bodiesProtected: v.boolean(),
        baselineOverwrites: v.optional(v.array(ticketOverwrite)),
        // Permission bits the current close owns, from the close until the reopen
        ownedPermissions: v.optional(v.string()),
        transition: v.optional(v.union(v.literal("close"), v.literal("reopen"))),
        completedSteps: v.number(),
        closedAt: v.optional(v.number()),
        retiredAt: v.optional(v.number()),
        tombstoneExpiresAt: v.optional(v.number()),
        bodyExpiresAt: v.optional(v.number()),
        erased: v.boolean(),
        erasing: v.boolean(),
        // The help desk post an escalated ticket came from. Such a ticket has no intake
        escalatedFrom: v.optional(v.string()),
        // When the automatic transcript should next be brought up to date. Set by each close and capture, cleared once saved
        transcriptDueAt: v.optional(v.number()),
        transcriptFailures: v.optional(v.number()),
        // Saving stopped after its last try, until a capture asks again
        transcriptFailed: v.optional(v.literal(true)),
        automaticTranscriptNo: v.optional(v.number()),
    })
        .index("by_recovery", ["serverId", "state", "ticketNo"])
        .index("by_number", ["serverId", "ticketNo"])
        .index("by_user", ["serverId", "requesterId", "active", "ticketNo"])
        // The open tickets of a server, or the closed ones
        .index("by_active", ["serverId", "active", "ticketNo"])
        // Tickets whose transcript could not be saved, by state, for the recovery inbox
        .index("by_transcript_failed", ["serverId", "transcriptFailed", "state", "ticketNo"])
        .index("by_body_expiry", ["bodyExpiresAt"])
        .index("by_tombstone_expiry", ["tombstoneExpiresAt"])
        .index("by_channel", ["serverId", "channelId"])
        .index("by_transcript_due", ["transcriptDueAt"])
        .index("by_server_transcript_due", ["serverId", "transcriptDueAt"])
        .index("by_member_data", ["requesterId", "serverId"]),
    ticketEntries: defineTable({
        serverId: v.string(),
        ticketNo: v.number(),
        entryNo: v.number(),
        authorId: v.string(),
        kind: v.union(v.literal("reply"), v.literal("note")),
        createdAt: v.number(),
        content: v.optional(publishingContent),
        erased: v.boolean(),
        attemptNo: v.optional(v.number()),
    })
        .index("by_ticket", ["serverId", "ticketNo", "entryNo"])
        .index("by_kind", ["serverId", "ticketNo", "kind", "entryNo"])
        .index("by_payload", ["serverId", "ticketNo", "erased"]),
    ticketAttempts: defineTable({
        serverId: v.string(),
        ticketNo: v.number(),
        attemptNo: v.number(),
        generation: v.number(),
        sourceId: v.string(),
        actorId: v.string(),
        grant: v.optional(ticketGrant),
        outcome: v.union(v.literal("pending"), v.literal("succeeded"), v.literal("failed"), v.literal("uncertain")),
        createdAt: v.number(),
        dispatchExpiresAt: v.number(),
        claimedAt: v.optional(v.number()),
        claimToken: v.optional(v.string()),
        finishedAt: v.optional(v.number()),
        noDispatch: v.optional(v.literal(true)),
        messageId: v.optional(v.string()),
        channelId: v.optional(v.string()),
        observationAt: v.optional(v.number()),
        resolved: v.optional(v.union(v.literal("before"), v.literal("desired"), v.literal("absent"))),
        redacted: v.boolean(),
        nativeDeleteConfirmed: v.optional(v.literal(true)),
        expiresAt: v.optional(v.number()),
    })
        .index("by_number", ["serverId", "ticketNo", "attemptNo"])
        .index("by_payload", ["serverId", "ticketNo", "redacted"])
        .index("by_pending", ["outcome", "dispatchExpiresAt"])
        .index("by_ticket_outcome", ["serverId", "ticketNo", "outcome", "resolved", "grant.action"])
        .index("by_expiry", ["expiresAt"]),
    ticketTranscripts: defineTable({
        serverId: v.string(),
        ticketNo: v.number(),
        sourceId: v.string(),
        actorId: v.string(),
        transcriptNo: v.number(),
        channelId: v.string(),
        capturedAt: v.number(),
        messageCount: v.number(),
        truncated: v.boolean(),
        // The page count of the body in ticketTranscriptPages. Erasure removes it
        pages: v.optional(v.number()),
        createdAt: v.number(),
        // The ticket's one transcript that each close and capture append to
        automatic: v.optional(v.literal(true)),
    }).index("by_number", ["serverId", "ticketNo", "transcriptNo"]),
    // One 1,500-character page of a transcript body, so lists and page reads never read whole bodies
    ticketTranscriptPages: defineTable({
        serverId: v.string(),
        ticketNo: v.number(),
        transcriptNo: v.number(),
        pageNo: v.number(),
        text: v.string(),
    }).index("by_page", ["serverId", "ticketNo", "transcriptNo", "pageNo"]),
    // The last message the automatic transcript holds from the ticket channel or one of its public threads
    ticketTranscriptCursors: defineTable({
        serverId: v.string(),
        ticketNo: v.number(),
        transcriptNo: v.number(),
        sourceId: v.string(),
        lastMessageId: v.string(),
    }).index("by_source", ["serverId", "ticketNo", "sourceId"]),
    // A posted reaction panel that opens tickets of one category
    ticketPanels: defineTable({
        serverId: v.string(),
        categoryName: v.string(),
        channelId: v.string(),
        messageId: v.string(),
        createdAt: v.number(),
    }).index("by_category", ["serverId", "categoryName"]),
    ticketReceipts: defineTable({
        serverId: v.string(),
        messageId: v.string(),
        actorId: v.string(),
        kind: v.union(v.literal("staff"), v.literal("user")),
        expiresAt: v.number(),
    })
        .index("by_source", ["serverId", "messageId"])
        .index("by_user", ["serverId", "actorId", "kind", "expiresAt"])
        .index("by_expiry", ["expiresAt"]),
    ticketRoleProtections: defineTable({
        serverId: v.string(),
        roleId: v.string(),
        configurationRefs: v.number(),
        nativeOwnershipRefs: v.number(),
        privateBodyRefs: v.number(),
        protected: v.boolean(),
    })
        .index("by_role", ["serverId", "roleId"])
        .index("by_protected", ["serverId", "protected"]),
    greetingSettings: defineTable({
        serverId: v.string(),
        config: greetingsSettings,
        activatedAt: v.object({ welcome: v.number(), dm: v.number(), goodbye: v.number() }),
        nextGeneration: v.number(),
        nextDeliveryNo: v.number(),
        nextClaimAt: v.number(),
    }).index("by_server", ["serverId"]),
    greetingMembers: defineTable({
        serverId: v.string(),
        userId: v.string(),
        userName: v.string(),
        serverName: v.string(),
        joinedAt: v.string(),
        generation: v.number(),
        present: v.boolean(),
        observedAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_server_user", ["serverId", "userId"])
        .index("by_expiry", ["expiresAt"])
        .index("by_member_data", ["userId", "serverId"]),
    greetingReceipts: defineTable({ serverId: v.string(), messageId: v.string(), expiresAt: v.number() })
        .index("by_source", ["serverId", "messageId"])
        .index("by_expiry", ["expiresAt"]),
    greetingDeliveries: defineTable({
        serverId: v.string(),
        deliveryNo: v.number(),
        route: greetingsRoute,
        routeRevision: v.number(),
        templateName: v.string(),
        templateRevision: v.number(),
        content: publishingContent,
        userId: v.string(),
        joinedAt: v.string(),
        memberGeneration: v.number(),
        timing: v.union(v.literal("join"), v.literal("verified")),
        state: greetingsState,
        active: v.boolean(),
        createdAt: v.number(),
        pendingExpiresAt: v.number(),
        nextCheckAt: v.number(),
        reason: v.optional(greetingsReason),
        grant: v.optional(greetingsGrant),
        claimedAt: v.optional(v.number()),
        claimToken: v.optional(v.string()),
        finishedAt: v.optional(v.number()),
        noDispatch: v.optional(v.literal(true)),
        messageId: v.optional(v.string()),
        channelId: v.optional(v.string()),
        expiresAt: v.optional(v.number()),
    })
        .index("by_recovery", ["serverId", "state", "createdAt"])
        .index("by_number", ["serverId", "deliveryNo"])
        .index("by_epoch_route", ["serverId", "userId", "joinedAt", "route"])
        .index("by_ready", ["serverId", "state", "nextCheckAt"])
        .index("by_member_state", ["serverId", "userId", "state", "nextCheckAt"])
        .index("by_member_epoch_state", ["serverId", "userId", "joinedAt", "state", "nextCheckAt"])
        .index("by_route_unclaimed", ["serverId", "route", "active", "claimedAt", "routeRevision"])
        .index("by_active_expiry", ["active", "claimedAt", "pendingExpiresAt"])
        .index("by_reserved", ["state", "grant.dispatchExpiresAt"])
        .index("by_expiry", ["expiresAt"])
        .index("by_member_data", ["userId", "serverId"]),
    roleSettings: defineTable({
        serverId: v.string(),
        config: rolesSettings,
        /** Since when members who do not verify are kicked. Whoever joined before never is */
        kickSince: v.optional(v.number()),
        dashboardRevision: v.number(),
        nextPanelRevision: v.number(),
    }).index("by_server", ["serverId"]),
    rolePanels: defineTable({
        serverId: v.string(),
        name: v.string(),
        title: v.optional(v.string()),
        kind: rolesKind,
        revision: v.number(),
        enabled: v.boolean(),
        exclusive: v.boolean(),
        mappings: v.array(rolesMapping),
        published: v.optional(rolesPanelSnapshot),
        withdrawing: v.boolean(),
    })
        .index("by_server_name", ["serverId", "name"])
        .index("by_server_kind", ["serverId", "kind"])
        .index("by_published", ["serverId", "kind", "enabled", "withdrawing", "published.revision"])
        .index("by_server_message", ["serverId", "published.messageId"])
        .index("by_native_message", ["serverId", "published.channelId", "published.messageId"]),
    roleAcknowledgments: defineTable({
        serverId: v.string(),
        userId: v.string(),
        joinedAt: v.string(),
        rulesRevision: v.number(),
        panelName: v.string(),
        acknowledgedAt: v.number(),
        advancedVerified: v.boolean(),
    })
        .index("by_server_member", ["serverId", "userId", "joinedAt"])
        .index("by_panel", ["serverId", "panelName", "rulesRevision"])
        .index("by_member_data", ["userId", "serverId"]),
    roleOwnership: defineTable({
        serverId: v.string(),
        userId: v.string(),
        joinedAt: v.string(),
        roleId: v.string(),
        generation: v.number(),
        intentSourceId: v.optional(v.string()),
        owned: v.boolean(),
        protected: v.boolean(),
        status: rolesOwnershipStatus,
        attemptId: v.optional(v.id("roleAttempts")),
        updatedAt: v.number(),
    })
        .index("by_server_member_role", ["serverId", "userId", "joinedAt", "roleId"])
        .index("by_server_role", ["serverId", "roleId", "protected"])
        .index("by_member_data", ["userId", "serverId"]),
    roleReferences: defineTable({
        serverId: v.string(),
        consumerKey: v.string(),
        roleId: v.string(),
        configuration: v.boolean(),
        desired: v.boolean(),
        ownershipId: v.optional(v.id("roleOwnership")),
        postNo: v.optional(v.number()),
        userId: v.optional(v.string()),
        joinedAt: v.optional(v.string()),
        createdAt: v.number(),
    })
        .index("by_configuration_key", ["serverId", "configuration", "consumerKey", "roleId"])
        .index("by_server_role", ["serverId", "roleId"])
        .index("by_consumer", ["serverId", "consumerKey", "configuration"])
        .index("by_owner", ["ownershipId", "consumerKey"])
        .index("by_server_post", ["serverId", "postNo"])
        .index("by_level_member", ["serverId", "consumerKey", "configuration", "userId", "joinedAt", "roleId"]),
    roleAttempts: defineTable({
        serverId: v.string(),
        ownershipId: v.id("roleOwnership"),
        generation: v.number(),
        sourceId: v.string(),
        operationKey: v.string(),
        action: rolesAction,
        userId: v.string(),
        joinedAt: v.string(),
        roleId: v.string(),
        botId: v.string(),
        expectedPresent: v.boolean(),
        consumerKey: v.string(),
        dispatchExpiresAt: v.number(),
        nativeDeadlineMs: v.literal(5000),
        outcome: rolesOutcome,
        createdAt: v.number(),
        finishedAt: v.optional(v.number()),
        noDispatch: v.optional(v.literal(true)),
        dispatchedAt: v.optional(v.number()),
        claimToken: v.optional(v.string()),
        continued: v.optional(v.boolean()),
        reactionJob: v.optional(
            v.object({
                jobId: v.id("roleReactionJobs"),
                generation: v.number(),
                claimToken: v.string(),
                pageStep: v.number(),
                index: v.number(),
            }),
        ),
        expiresAt: v.optional(v.number()),
        observationAt: v.optional(v.number()),
    })
        .index("by_recovery", ["serverId", "outcome", "observationAt", "createdAt"])
        .index("by_source", ["serverId", "sourceId", "createdAt"])
        // The history of one panel or autorole revision, newest last
        .index("by_consumer", ["serverId", "consumerKey"])
        .index("by_pending", ["outcome", "dispatchExpiresAt"])
        .index("by_server_pending", ["serverId", "outcome", "dispatchExpiresAt"])
        .index("by_expiry", ["expiresAt"]),
    roleReceipts: defineTable({ serverId: v.string(), messageId: v.string(), expiresAt: v.number() })
        .index("by_server_message", ["serverId", "messageId"])
        .index("by_expiry", ["expiresAt"]),
    roleParticipationReceipts: defineTable({ serverId: v.string(), sourceId: v.string(), expiresAt: v.number() })
        .index("by_source", ["serverId", "sourceId"])
        .index("by_expiry", ["expiresAt"]),
    roleWithdrawals: defineTable({
        serverId: v.string(),
        consumerKey: v.string(),
        step: v.number(),
        status: rolesWithdrawalStatus,
        deletePanel: v.boolean(),
        createdAt: v.number(),
        expiresAt: v.optional(v.number()),
    })
        .index("by_consumer", ["serverId", "consumerKey"])
        .index("by_server_status", ["serverId", "status", "createdAt"])
        .index("by_expiry", ["expiresAt"]),
    roleReactionJobs: defineTable({
        serverId: v.string(),
        name: v.string(),
        revision: v.number(),
        messageId: v.string(),
        channelId: v.string(),
        generation: v.number(),
        pageStep: v.number(),
        status: v.union(
            v.literal("queued"),
            v.literal("running"),
            v.literal("blocked"),
            v.literal("complete"),
            v.literal("cancelled"),
        ),
        active: v.boolean(),
        rerun: v.boolean(),
        blockedWork: v.boolean(),
        cursor: v.optional(v.string()),
        pageEnd: v.optional(v.string()),
        pageHasMore: v.optional(v.boolean()),
        targets: v.array(v.object({ userId: v.string(), joinedAt: v.string() })),
        pageDone: v.array(v.number()),
        leaseToken: v.optional(v.string()),
        leaseExpiresAt: v.optional(v.number()),
        // The check takes no role from a member whose reaction is gone
        keepsRoles: v.optional(v.literal(true)),
        createdAt: v.number(),
        updatedAt: v.number(),
        expiresAt: v.optional(v.number()),
    })
        .index("by_server_name", ["serverId", "name"])
        .index("by_server_active", ["serverId", "active"])
        .index("by_server", ["serverId"])
        .index("by_expiry", ["expiresAt"]),
    // When a member with role records or an accepted rules message left, so both go once expiresAt passed. A later membership keeps its own
    roleDepartures: defineTable({ serverId: v.string(), userId: v.string(), leftAt: v.number(), expiresAt: v.number() })
        .index("by_server_member", ["serverId", "userId"])
        .index("by_expiry", ["expiresAt"]),
    // Members who still get their autoroles, one row each: A hold or DEFCON kept them from the roles on joining, or a catch-up found that they
    // lack one. nextCheckAt is a later look while a hold lasts
    autoroleWaits: defineTable({
        serverId: v.string(),
        userId: v.string(),
        joinedAt: v.string(),
        catchup: v.boolean(),
        nextCheckAt: v.number(),
        createdAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_server_member", ["serverId", "userId"])
        .index("by_server_due", ["serverId", "catchup", "nextCheckAt"])
        .index("by_global_due", ["nextCheckAt"])
        .index("by_expiry", ["expiresAt"])
        .index("by_member_data", ["userId", "serverId"]),
    // Members who joined while the server kicks whoever does not verify in time, one row each, bound to that membership. kickAt is when their time
    // is up, or a later look while something keeps them from verifying
    verificationWaits: defineTable({
        serverId: v.string(),
        userId: v.string(),
        joinedAt: v.string(),
        hours: v.number(),
        kickAt: v.number(),
        createdAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_server_member", ["serverId", "userId"])
        .index("by_server_due", ["serverId", "kickAt"])
        .index("by_global_due", ["kickAt"])
        .index("by_expiry", ["expiresAt"])
        .index("by_member_data", ["userId", "serverId"]),
    // One row per member and role while a temporary role is active or waits for its removal, bound to the latest membership it was given
    // in or moved to on a rejoin. generation changes with every change to the grant, so role attempts of an older version are fenced.
    // nextCheckAt is the end time, a later retry after a problem, or a sooner one while the grant waits for its member
    temporaryRoleGrants: defineTable({
        serverId: v.string(),
        userId: v.string(),
        roleId: v.string(),
        joinedAt: v.string(),
        grantedBy: v.string(),
        generation: v.number(),
        endsAt: v.number(),
        nextCheckAt: v.number(),
        createdAt: v.number(),
        updatedAt: v.number(),
        problem: v.optional(temporaryRoleProblem),
    })
        .index("by_recovery", ["serverId", "problem", "updatedAt"])
        .index("by_member_role", ["serverId", "userId", "roleId"])
        .index("by_server_end", ["serverId", "endsAt"])
        .index("by_server_due", ["serverId", "nextCheckAt"])
        .index("by_server_role", ["serverId", "roleId"])
        .index("by_global_due", ["nextCheckAt"])
        .index("by_member_data", ["userId", "serverId"]),
    temporaryRoleSettings: defineTable({ serverId: v.string(), roles: v.array(temporaryRoleDefault) }).index(
        "by_server",
        ["serverId"],
    ),
    // The newcomer checklist of a server, at most five steps
    onboardingSettings: defineTable({
        serverId: v.string(),
        enabled: v.boolean(),
        delivery: v.union(v.literal("welcome"), v.literal("dm")),
        steps: v.array(onboardingStep),
        completionRoleId: v.union(v.string(), v.null()),
        // Channels of link steps that no longer exist. Members do not see those steps
        goneChannelIds: v.optional(v.array(v.string())),
    }).index("by_server", ["serverId"]),
    // One row per member and membership that finished the checklist, so a completion is counted and its role given once
    onboardingCompletions: defineTable({
        serverId: v.string(),
        userId: v.string(),
        joinedAt: v.string(),
        completedAt: v.number(),
    })
        .index("by_member", ["serverId", "userId", "joinedAt"])
        .index("by_member_data", ["userId", "serverId"]),
    showcaseSettings: defineTable({
        serverId: v.string(),
        enabled: v.boolean(),
        channelId: v.union(v.string(), v.null()),
        maxPerMember: v.union(v.number(), v.null()),
        intervalMinutes: v.union(v.number(), v.null()),
        nextShowcaseNo: v.number(),
        // What the bot last saw of the showcase channel, so the website can offer its tags
        channel: v.optional(
            v.object({
                id: v.string(),
                forum: v.boolean(),
                tagRequired: v.boolean(),
                tags: v.array(v.object({ id: v.string(), name: v.string() })),
                seenAt: v.number(),
            }),
        ),
    }).index("by_server", ["serverId"]),
    // A member's showcase, posted by the bot as a tracked publishing post. attemptId is the post's latest send or edit, and the content is the member's last accepted version
    showcases: defineTable({
        serverId: v.string(),
        showcaseNo: v.number(),
        authorId: v.string(),
        title: v.string(),
        text: v.string(),
        links: v.array(v.string()),
        tagIds: v.optional(v.array(v.string())),
        channelId: v.string(),
        postNo: v.number(),
        attemptId: v.id("publishingAttempts"),
        createdAt: v.number(),
        updatedAt: v.number(),
    })
        .index("by_number", ["serverId", "showcaseNo"])
        .index("by_author", ["serverId", "authorId", "createdAt"])
        .index("by_author_number", ["serverId", "authorId", "showcaseNo"])
        .index("by_post", ["serverId", "postNo"])
        .index("by_member_data", ["authorId", "serverId"]),
    profileSettings: defineTable({
        serverId: v.string(),
        enabled: v.boolean(),
        cooldownSeconds: v.union(v.number(), v.null()),
    }).index("by_server", ["serverId"]),
    // YouTube channels some server follows, shared by every server, so one WebSub subscription serves them all. mode is what NeonFlux wants
    // from YouTube's hub, dueAt when it next sends that request and failures how many requests were sent since the last confirmation, see youtubeHub.ts.
    // title and preview may come from the public feed read when the channel was added. callbackToken is in the callback URL, and requestedAt is the time of a request still waiting for the hub's answer
    youtubeSources: defineTable({
        youtubeChannelId: v.string(),
        mode: youtubeMode,
        secret: v.optional(v.string()),
        callbackToken: v.optional(v.string()),
        title: v.optional(v.string()),
        preview: v.optional(youtubePreview),
        dueAt: v.number(),
        failures: v.number(),
        requestedAt: v.optional(v.number()),
        verifiedAt: v.optional(v.number()),
        leaseExpiresAt: v.optional(v.number()),
        lastError: v.optional(v.string()),
        // YouTube has no public feed for this ID, which a wrong ID looks like
        missing: v.optional(v.boolean()),
        lastNotificationAt: v.optional(v.number()),
        createdAt: v.number(),
    })
        .index("by_channel", ["youtubeChannelId"])
        .index("by_due", ["dueAt"]),
    // Videos seen in notifications, so a repeated or updated entry posts nothing. Kept 30 days after the last notification that named them
    youtubeVideos: defineTable({
        videoId: v.string(),
        youtubeChannelId: v.string(),
        title: v.string(),
        publishedAt: v.number(),
        seenAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_video", ["videoId"])
        .index("by_channel", ["youtubeChannelId", "publishedAt"])
        .index("by_expiry", ["expiresAt"]),
    // At most 10 YouTube channels per server. NeonFlux turns one off with a problem when its destination is gone or it cannot post there
    youtubeSubscriptions: defineTable({
        serverId: v.string(),
        youtubeChannelId: v.string(),
        channelId: v.string(),
        // The role its alerts mention
        roleId: v.optional(v.string()),
        enabled: v.boolean(),
        problem: v.optional(youtubeProblem),
        createdAt: v.number(),
        updatedAt: v.number(),
        updatedBy: v.string(),
        lastPostAt: v.optional(v.number()),
    })
        .index("by_server", ["serverId", "youtubeChannelId"])
        .index("by_enabled", ["serverId", "enabled"])
        .index("by_source", ["youtubeChannelId", "serverId"]),
    // One alert per server, YouTube channel and video, created once when its notification arrives. Deleted 30 days later with its tracked post
    youtubeDeliveries: defineTable({
        serverId: v.string(),
        youtubeChannelId: v.string(),
        videoId: v.string(),
        title: v.string(),
        state: youtubeDeliveryState,
        nextCheckAt: v.number(),
        createdAt: v.number(),
        expiresAt: v.number(),
        postNo: v.optional(v.number()),
        attemptId: v.optional(v.id("publishingAttempts")),
    })
        .index("by_video", ["serverId", "youtubeChannelId", "videoId"])
        .index("by_server_due", ["serverId", "state", "nextCheckAt"])
        .index("by_global_due", ["state", "nextCheckAt"])
        .index("by_expiry", ["expiresAt"]),
    // One EventSub source per broadcaster, resolved from a login in an action. Secrets stay here, outside configuration snapshots
    twitchSources: defineTable({
        twitchChannelId: v.string(),
        mode: twitchMode,
        secret: v.optional(v.string()),
        login: v.optional(v.string()),
        subscriptionId: v.optional(v.string()),
        stopped: v.optional(v.boolean()),
        title: v.optional(v.string()),

        dueAt: v.optional(v.number()),
        failures: v.number(),
        requestedAt: v.optional(v.number()),
        verifiedAt: v.optional(v.number()),

        lastError: v.optional(v.string()),
        lastNotificationAt: v.optional(v.number()),
        createdAt: v.number(),
    })
        .index("by_channel", ["twitchChannelId"])
        .index("by_login", ["login"])
        .index("by_due", ["dueAt"])
        .index("by_verified", ["mode", "verifiedAt"]),
    // Streams seen in notifications, so a repeated or updated entry posts nothing. Kept 30 days after the last notification that named them
    twitchStreams: defineTable({
        streamId: v.string(),
        twitchChannelId: v.string(),
        title: v.string(),
        game: v.optional(v.string()),
        thumbnail: v.optional(v.string()),
        publishedAt: v.number(),
        seenAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_stream", ["streamId"])
        .index("by_channel", ["twitchChannelId", "publishedAt"])
        .index("by_expiry", ["expiresAt"]),
    // Link previews' switch, the preview hosts the server chose itself, null for a platform it turned off, and the channels left alone
    linkPreviewSettings: defineTable({
        serverId: v.string(),
        enabled: v.boolean(),
        hosts: v.object({
            x: v.optional(v.union(v.string(), v.null())),
            tiktok: v.optional(v.union(v.string(), v.null())),
            instagram: v.optional(v.union(v.string(), v.null())),
            reddit: v.optional(v.union(v.string(), v.null())),
            bluesky: v.optional(v.union(v.string(), v.null())),
        }),
        ignoredChannelIds: v.array(v.string()),
    }).index("by_server", ["serverId"]),
    // Personal reminders' switch and limit, and how many reminders the server stores. A server without a row has them on
    reminderSettings: defineTable({
        serverId: v.string(),
        enabled: v.boolean(),
        memberLimit: v.number(),
        stored: v.number(),
    }).index("by_server", ["serverId"]),
    // A member's reminder. Delivered and cancelled ones are deleted, and uncertain and undelivered ones expire after 30 days
    reminders: defineTable({
        serverId: v.string(),
        userId: v.string(),
        reminderNo: v.number(),
        text: v.string(),
        channelId: v.string(),
        state: reminderState,
        due: v.boolean(),
        dueAt: v.number(),
        nextCheckAt: v.number(),
        createdAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_number", ["serverId", "userId", "reminderNo"])
        .index("by_server_due", ["serverId", "state", "nextCheckAt"])
        .index("by_global_due", ["due", "nextCheckAt"])
        .index("by_member_data", ["userId", "serverId"])
        .index("by_expiry", ["expiresAt"]),
    // Giveaways' switch and required role, and the next number. A server without a row has them on with no required role
    giveawaySettings: defineTable({
        serverId: v.string(),
        enabled: v.boolean(),
        requiredRoleId: v.union(v.string(), v.null()),
        nextGiveawayNo: v.number(),
    }).index("by_server", ["serverId"]),
    // One giveaway. Entries live on Fluxer as reactions and are read only at a draw, so no entry is stored. hostId goes when the host
    // deletes their data from a finished giveaway. draws counts recorded draws, and drawCount is how many winners the next one picks
    giveaways: defineTable({
        serverId: v.string(),
        giveawayNo: v.number(),
        hostId: v.optional(v.string()),
        channelId: v.string(),
        prize: v.string(),
        winnerCount: v.number(),
        requiredRoleId: v.optional(v.string()),
        endsAt: v.number(),
        createdAt: v.number(),
        endedAt: v.optional(v.number()),
        state: giveawayState,
        phase: giveawayPhase,
        due: v.boolean(),
        nextCheckAt: v.number(),
        postNo: v.optional(v.number()),
        attemptId: v.optional(v.id("publishingAttempts")),
        messageId: v.optional(v.string()),
        problem: v.optional(giveawayProblem),
        problemAt: v.optional(v.number()),
        draws: v.number(),
        drawCount: v.number(),
        entrants: v.optional(v.number()),
        capped: v.optional(v.boolean()),
        expiresAt: v.number(),
    })
        .index("by_number", ["serverId", "giveawayNo"])
        .index("by_server_state", ["serverId", "state"])
        .index("by_server_due", ["serverId", "due", "nextCheckAt"])
        .index("by_global_due", ["due", "nextCheckAt"])
        .index("by_problem", ["serverId", "problemAt"])
        .index("by_member_data", ["hostId", "serverId"])
        .index("by_expiry", ["expiresAt"]),
    // One winner of one draw. A winner's data deletion removes this row and keeps the giveaway
    giveawayWinners: defineTable({
        serverId: v.string(),
        giveawayNo: v.number(),
        userId: v.string(),
        drawNo: v.number(),
        dm: giveawayDm,
        createdAt: v.number(),
    })
        .index("by_giveaway", ["serverId", "giveawayNo", "drawNo"])
        .index("by_member_data", ["userId", "serverId"]),
    // The counter channels' switch. A server without a row has them on
    counterSettings: defineTable({ serverId: v.string(), enabled: v.boolean() }).index("by_server", ["serverId"]),
    // At most 5 per server, one per channel. NeonFlux turns one off with a problem when its channel is gone or it may not rename it
    counters: defineTable({
        serverId: v.string(),
        channelId: v.string(),
        kind: counterKind,
        roleId: v.optional(v.string()),
        template: v.string(),
        enabled: v.boolean(),
        problem: v.optional(counterProblem),
        countProblem: v.optional(counterCountProblem),
        createdAt: v.number(),
        updatedAt: v.number(),
        updatedBy: v.string(),
    })
        .index("by_enabled", ["serverId", "enabled"])
        .index("by_server", ["serverId", "channelId"]),
    // At most 10 Twitch channels per server. NeonFlux turns one off with a problem when its destination is gone or it cannot post there
    twitchSubscriptions: defineTable({
        serverId: v.string(),
        twitchChannelId: v.string(),
        channelId: v.string(),
        // The role its alerts mention
        roleId: v.optional(v.string()),
        enabled: v.boolean(),
        problem: v.optional(twitchProblem),
        createdAt: v.number(),
        updatedAt: v.number(),
        updatedBy: v.string(),
        lastPostAt: v.optional(v.number()),
    })
        .index("by_server", ["serverId", "twitchChannelId"])
        .index("by_enabled", ["serverId", "enabled"])
        .index("by_source", ["twitchChannelId", "serverId"]),
    // One alert per server, Twitch broadcaster and stream, created once when its notification arrives. Deleted 30 days later with its tracked post
    twitchDeliveries: defineTable({
        serverId: v.string(),
        twitchChannelId: v.string(),
        streamId: v.string(),
        title: v.string(),
        game: v.optional(v.string()),
        thumbnail: v.optional(v.string()),
        state: twitchDeliveryState,
        nextCheckAt: v.number(),
        createdAt: v.number(),
        expiresAt: v.number(),
        postNo: v.optional(v.number()),
        attemptId: v.optional(v.id("publishingAttempts")),
    })
        .index("by_stream", ["serverId", "twitchChannelId", "streamId"])
        .index("by_server_due", ["serverId", "state", "nextCheckAt"])
        .index("by_global_due", ["state", "nextCheckAt"])
        .index("by_expiry", ["expiresAt"]),
    // The boards' switch. A server without a row has them on
    boardSettings: defineTable({ serverId: v.string(), enabled: v.boolean() }).index("by_server", ["serverId"]),
    // At most 5 boards per server, each with its own emoji. posted counts its records of posts, which it keeps up to BOARD_ENTRY_LIMIT
    boards: defineTable({
        serverId: v.string(),
        name: v.string(),
        emoji: v.string(),
        channelId: v.string(),
        threshold: v.number(),
        selfReactions: v.boolean(),
        bots: v.boolean(),
        ignoredChannelIds: v.array(v.string()),
        problem: v.optional(boardProblem),
        posted: v.number(),
        createdAt: v.number(),
        updatedAt: v.number(),
        updatedBy: v.string(),
    })
        .index("by_problem", ["serverId", "problem"])
        .index("by_server", ["serverId", "name"]),
    // One record per board and message, created once. It holds no message text: The card's text exists only as posted, in the post's publishing
    // attempts. authorId is cleared once a removal is queued. expiresAt is unset while a post stands. removeWanted keeps a removal asked for while
    // the post's outcome is unknown, which runs once staff settle it
    boardEntries: defineTable({
        serverId: v.string(),
        boardId: v.id("boards"),
        sourceChannelId: v.string(),
        sourceParentId: v.optional(v.string()),
        sourceMessageId: v.string(),
        authorId: v.optional(v.string()),
        count: v.number(),
        state: boardEntryState,
        nextCheckAt: v.number(),
        createdAt: v.number(),
        expiresAt: v.optional(v.number()),
        postNo: v.optional(v.number()),
        attemptId: v.optional(v.id("publishingAttempts")),
        postChannelId: v.optional(v.string()),
        postMessageId: v.optional(v.string()),
        postedAt: v.optional(v.number()),
        countAt: v.optional(v.number()),
        removeQueuedAt: v.optional(v.number()),
        removeWanted: v.optional(v.boolean()),
    })
        .index("by_message", ["serverId", "sourceMessageId", "boardId"])
        .index("by_source_channel", ["serverId", "sourceChannelId"])
        .index("by_source_parent", ["serverId", "sourceParentId"])
        .index("by_board", ["boardId", "state"])
        .index("by_board_posted", ["boardId", "postedAt"])
        .index("by_server_due", ["serverId", "state", "nextCheckAt"])
        .index("by_global_due", ["state", "nextCheckAt"])
        .index("by_expiry", ["expiresAt"])
        .index("by_member_data", ["authorId", "serverId"]),
    // One source per followed account, however many servers follow it. accountId is pending:<handle> until the lookup gives the stable ID.
    // newestSeenId only moves forward, and the first successful read sets it. Sources read only while this table has rows
    feedSources: defineTable({
        activeFullGames: v.optional(v.number()),
        activeGameIds: v.optional(v.array(v.string())),
        provider: feedProvider,
        accountId: v.string(),
        handle: v.optional(v.string()),
        name: v.optional(v.string()),
        newestSeenId: v.optional(v.string()),
        resolvedAt: v.optional(v.number()),
        dueAt: v.number(),
        failures: v.number(),
        stopped: v.optional(v.boolean()),
        lastError: v.optional(v.string()),
        shapeChange: v.optional(v.boolean()),
        lastReadAt: v.optional(v.number()),
        lastItemAt: v.optional(v.number()),
        // No enabled follow on a served server: Nothing reads it, and its next read is a first read again
        idle: v.optional(v.boolean()),
        // Where the search for a follow on a served server goes on, when one claim could not finish it
        followScanAfter: v.optional(v.string()),
        // Since when someone wants its posts. The first read posts what is newer and only remembers the rest
        readSince: v.optional(v.number()),
        // Until when the service asked to wait, so following the account again does not read it earlier
        waitUntil: v.optional(v.number()),
        createdAt: v.number(),
    })
        .index("by_account", ["provider", "accountId"])
        .index("by_handle", ["provider", "handle"])
        .index("by_due", ["dueAt"]),
    // At most 10 followed accounts per server. NeonFlux turns one off with a problem when its destination is gone or it cannot post there
    feedSubscriptions: defineTable({
        gameOptions: v.optional(gameOptions),
        serverId: v.string(),
        provider: feedProvider,
        accountId: v.string(),
        channelId: v.string(),
        // The role its posts mention
        roleId: v.optional(v.string()),
        enabled: v.boolean(),
        problem: v.optional(feedProblem),
        createdAt: v.number(),
        updatedAt: v.number(),
        updatedBy: v.string(),
        lastPostAt: v.optional(v.number()),
    })
        .index("by_server", ["serverId", "provider", "accountId"])
        .index("by_provider_enabled", ["serverId", "provider", "enabled"])
        .index("by_source", ["provider", "accountId", "serverId"])
        .index("by_source_enabled", ["provider", "accountId", "enabled", "serverId"]),
    // Posts that passed selection and were new, at most 5 per source per tick. Kept a week, longer than any post stays deliverable
    feedItems: defineTable({
        game: v.optional(gameOffer),
        provider: feedProvider,
        accountId: v.string(),
        itemId: v.string(),
        publishedAt: v.number(),
        text: v.string(),
        url: v.string(),
        image: v.optional(v.string()),
        seenAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_item", ["provider", "accountId", "itemId"])
        .index("by_account", ["provider", "accountId", "publishedAt"])
        .index("by_expiry", ["expiresAt"]),
    // One post per server, account and post, created once. Deleted 30 days later with its tracked post
    feedDeliveries: defineTable({
        gameEnd: v.optional(v.number()),
        gameExpired: v.optional(v.boolean()),
        gameChannelId: v.optional(v.string()),
        // How often the change of its posted card could not be sent
        tries: v.optional(v.number()),
        serverId: v.string(),
        provider: feedProvider,
        accountId: v.string(),
        itemId: v.string(),
        title: v.string(),
        publishedAt: v.number(),
        state: feedDeliveryState,
        nextCheckAt: v.number(),
        createdAt: v.number(),
        expiresAt: v.number(),
        postNo: v.optional(v.number()),
        attemptId: v.optional(v.id("publishingAttempts")),
    })
        .index("by_item", ["serverId", "provider", "accountId", "itemId"])
        .index("by_server_due", ["serverId", "state", "nextCheckAt"])
        .index("by_global_due", ["state", "nextCheckAt"])
        .index("by_expiry", ["expiresAt"]),
    // The one poll chain: Its scheduled tick and generation, the sources it serves and the month's X reads
    feedPoller: defineTable({
        generation: v.number(),
        scheduledId: v.optional(v.id("_scheduled_functions")),
        nextTickAt: v.optional(v.number()),
        lastTickAt: v.optional(v.number()),
        sourceCount: v.number(),
        xMonth: v.string(),
        xReads: v.number(),
    }),
    profiles: defineTable({
        serverId: v.string(),
        userId: v.string(),
        bio: v.string(),
        links: v.array(v.string()),
        color: v.union(v.number(), v.null()),
        updatedAt: v.number(),
    })
        .index("by_member", ["serverId", "userId"])
        .index("by_member_data", ["userId", "serverId"]),
    publishingSettings: defineTable({
        serverId: v.string(),
        enabled: v.boolean(),
        activatedAt: v.optional(v.number()),
        nextPostNo: v.number(),
    }).index("by_server", ["serverId"]),
    publishingDrafts: defineTable({
        serverId: v.string(),
        kind: publishingKind,
        name: v.string(),
        revision: v.number(),
        content: publishingContent,
        canonicalContent: publishingContent,
        createdAt: v.number(),
        updatedAt: v.number(),
    }).index("by_server_kind_name", ["serverId", "kind", "name"]),
    publishingPosts: defineTable({
        serverId: v.string(),
        postNo: v.number(),
        generation: v.number(),
        channelId: v.string(),
        botId: v.string(),
        messageId: v.optional(v.string()),
        outcome: publishingOutcome,
        createdAt: v.number(),
        updatedAt: v.number(),
        attemptId: v.optional(v.id("publishingAttempts")),
        confirmedContent: v.optional(publishingContent),
        confirmedCanonicalContent: v.optional(publishingContent),
        confirmedDraftRevision: v.optional(v.number()),
        consumer: v.optional(publishingConsumer),
    })
        .index("by_server_post", ["serverId", "postNo"])
        .index("by_event", ["serverId", "consumer.eventNo", "postNo"])
        .index("by_schedule", ["serverId", "consumer.scheduleNo", "postNo"])
        .index("by_suggestion", ["serverId", "consumer.suggestionNo", "postNo"])
        .index("by_native_message", ["serverId", "channelId", "messageId"]),
    publishingAttempts: defineTable({
        serverId: v.string(),
        postNo: v.number(),
        generation: v.number(),
        sourceId: v.string(),
        actorId: v.string(),
        botId: v.string(),
        action: v.union(v.literal("send"), v.literal("edit")),
        channelId: v.string(),
        messageId: v.optional(v.string()),
        draftKind: v.optional(publishingKind),
        draftName: v.optional(v.string()),
        draftRevision: v.optional(v.number()),
        source: v.optional(publishingSource),
        provenance: v.optional(publishingProvenance),
        consumer: v.optional(publishingConsumer),
        content: publishingContent,
        canonicalContent: publishingContent,
        expectedContent: v.optional(publishingContent),
        // A send to a forum or media channel creates a post with this name, and threadId records the post it created
        forumPostName: v.optional(v.string()),
        threadId: v.optional(v.string()),
        dispatchExpiresAt: v.number(),
        nativeDeadlineMs: v.literal(5000),
        dispatchedAt: v.optional(v.number()),
        claimToken: v.optional(v.string()),
        outcome: publishingOutcome,
        unresolved: v.boolean(),
        createdAt: v.number(),
        finishedAt: v.optional(v.number()),
        noDispatch: v.optional(v.literal(true)),
        expiresAt: v.optional(v.number()),
        observation: v.optional(publishingObservation),
        resolution: v.optional(
            v.object({
                attemptId: v.string(),
                generation: v.number(),
                sourceId: v.string(),
                observedAt: v.number(),
                matched: v.union(v.literal("intended"), v.literal("previous")),
            }),
        ),
    })
        .index("by_recovery", ["serverId", "outcome", "unresolved", "createdAt"])
        .index("by_server_post", ["serverId", "postNo"])
        .index("by_server_post_unresolved", ["serverId", "postNo", "unresolved"])
        .index("by_event_unresolved", ["serverId", "consumer.eventNo", "unresolved"])
        .index("by_schedule_unresolved", ["serverId", "consumer.scheduleNo", "unresolved"])
        .index("by_suggestion_unresolved", ["serverId", "consumer.suggestionNo", "unresolved"])
        .index("by_expiry", ["expiresAt"])
        .index("by_pending", ["serverId", "outcome", "createdAt"])
        .index("by_pending_deadline", ["serverId", "outcome", "dispatchExpiresAt"])
        .index("by_global_pending_deadline", ["outcome", "dispatchExpiresAt"])
        .index("by_native_message", ["serverId", "channelId", "messageId"]),
    publishingReceipts: defineTable({
        serverId: v.string(),
        sourceId: v.string(),
        createdAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_server_source", ["serverId", "sourceId"])
        .index("by_expiry", ["expiresAt"]),
    // One row per reported message, whose card stands in cardChannelId once cardId is set. open is false after staff handled it. The row
    // expires 30 days after its last report
    messageReports: defineTable({
        serverId: v.string(),
        reportNo: v.number(),
        messageId: v.string(),
        channelId: v.string(),
        authorId: v.string(),
        author: v.union(v.literal("member"), v.literal("bot"), v.literal("webhook")),
        content: v.string(),
        attachments: v.number(),
        count: v.number(),
        cardChannelId: v.string(),
        cardId: v.optional(v.string()),
        open: v.boolean(),
        handledBy: v.optional(v.string()),
        deleteCaseNo: v.optional(v.number()),
        timeoutCaseNo: v.optional(v.number()),
        createdAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_number", ["serverId", "reportNo"])
        .index("by_message", ["serverId", "messageId"])
        .index("by_card", ["serverId", "cardId"])
        .index("by_open", ["serverId", "open"])
        .index("by_expiry", ["expiresAt"])
        .index("by_member_data", ["authorId", "serverId"]),
    // One member's report of one message, which the hourly limit counts
    reportEntries: defineTable({
        serverId: v.string(),
        reportNo: v.number(),
        reporterId: v.string(),
        reason: v.string(),
        createdAt: v.number(),
        expiresAt: v.number(),
    })
        .index("by_report", ["serverId", "reportNo"])
        .index("by_member", ["serverId", "reportNo", "reporterId"])
        .index("by_reporter", ["serverId", "reporterId", "createdAt"])
        .index("by_expiry", ["expiresAt"])
        .index("by_member_data", ["reporterId", "serverId"]),
    // Members staff blocked from reporting. The audit log names who did
    reportBlocks: defineTable({ serverId: v.string(), userId: v.string(), createdAt: v.number() })
        .index("by_user", ["serverId", "userId"])
        .index("by_member_data", ["userId", "serverId"]),
    // Retained cases are nextCaseNo - 1 - casesRemoved, because retention is the only deletion before the server's purge
    // privateDataRoleId names the role whose members may view private cases on the website. It stays outside config, so DEFCON and the
    // cases do not move with it, and a backup keeps it beside the moderation settings
    moderationSettings: defineTable({
        serverId: v.string(),
        config: moderationSettings,
        nextCaseNo: v.number(),
        nextAppealNo: v.number(),
        nextReportNo: v.optional(v.number()),
        casesRemoved: v.optional(v.number()),
        privateDataRoleId: v.optional(v.string()),
    }).index("by_server", ["serverId"]),
    moderationCases: defineTable({
        serverId: v.string(),
        caseNo: v.number(),
        sourceId: v.string(),
        action: moderationAction,
        origin: moderationOrigin,
        incident: v.optional(securityIncidentKind),
        actorId: v.optional(v.string()),
        targetId: v.optional(v.string()),
        channelId: v.optional(v.string()),
        reason: v.string(),
        ruleName: v.optional(v.string()),
        linkedCaseNo: v.optional(v.number()),
        // The message the case is about, when staff opened it by replying to one
        message: v.optional(v.object({ channelId: v.string(), messageId: v.string() })),
        createdAt: v.number(),
        expiresAt: v.number(),
        outcome: moderationCaseOutcome,
        logOutcome: moderationDeliveryOutcome,
        notificationOutcome: moderationDeliveryOutcome,
        erased: v.boolean(),
        voided: v.boolean(),
        blocksPublic: v.boolean(),
        grant: v.optional(moderationGrant),
        logChannelId: v.optional(v.string()),
        observation: v.optional(providerObservation),
        correctionCount: v.number(),
        recoveryId: v.optional(v.id("securityRecoveries")),
        dispatched: v.optional(v.boolean()),
        // The target was a bot account, which gets no member notice
        targetBot: v.optional(v.boolean()),
        // The actor had no real permission and acted through this bot-only right
        viaRight: v.optional(botRight),
        // How many messages one automod rule caught within its window, set once a second one joined the case
        caught: v.optional(v.number()),
    })
        .index("by_server_case", ["serverId", "caseNo"])
        .index("by_server_created", ["serverId", "createdAt"])
        .index("by_server_user", ["serverId", "targetId", "caseNo"])
        .index("by_server_user_action", ["serverId", "targetId", "action", "caseNo"])
        .index("by_server_user_origin", ["serverId", "targetId", "origin", "caseNo"])
        .index("by_server_source", ["serverId", "sourceId"])
        .index("by_server_incident", ["serverId", "incident", "createdAt"])
        .index("by_expiry", ["expiresAt"])
        .index("by_outcome", ["serverId", "outcome", "createdAt"])
        .index("by_log_outcome", ["serverId", "logOutcome", "createdAt"])
        .index("by_notice_outcome", ["serverId", "notificationOutcome", "createdAt"])
        .index("by_member_data", ["targetId", "serverId"]),
    moderationCorrections: defineTable({
        caseId: v.id("moderationCases"),
        actorId: v.string(),
        createdAt: v.number(),
        previousReason: v.string(),
        reason: v.string(),
        type: moderationCorrectionType,
        // The case's server, number and member, so the server export and member data read corrections without their case
        serverId: v.optional(v.string()),
        caseNo: v.optional(v.number()),
        targetId: v.optional(v.string()),
    })
        .index("by_case", ["caseId"])
        .index("by_server", ["serverId"])
        .index("by_member_data", ["targetId", "serverId"]),
    moderationReceipts: defineTable({
        serverId: v.string(),
        key: v.string(),
        expiresAt: v.number(),
        claimed: v.boolean(),
        blocked: v.boolean(),
        // A filter that only logs caught the message, so an edit of it is judged only by what acts
        written: v.optional(v.boolean()),
        createCounted: v.boolean(),
        versions: v.array(v.string()),
    })
        .index("by_server_key", ["serverId", "key"])
        .index("by_expiry", ["expiresAt"]),
    automodWindows: defineTable({
        serverId: v.string(),
        userId: v.string(),
        channelId: v.optional(v.string()),
        parentChannelId: v.optional(v.string()),
        kind: moderationWindowKind,
        contentHash: v.optional(v.string()),
        count: v.optional(v.number()),
        timestamp: v.number(),
        expiresAt: v.number(),
    })
        .index("by_server_user_kind_time", ["serverId", "userId", "kind", "timestamp"])
        .index("by_server_user_kind_channel_time", ["serverId", "userId", "kind", "channelId", "timestamp"])
        .index("by_server_user_kind_parent_time", ["serverId", "userId", "kind", "parentChannelId", "timestamp"])
        .index("by_server_kind_time", ["serverId", "kind", "timestamp"])
        .index("by_expiry", ["expiresAt"])
        .index("by_server_user_hash_time", ["serverId", "userId", "contentHash", "timestamp"])
        .index("by_server_hash_time", ["serverId", "contentHash", "timestamp"]),
    automodRules: defineTable({ serverId: v.string(), name: v.string(), rule: automodRule }).index("by_server_name", [
        "serverId",
        "name",
    ]),
    securityRecoveries: defineTable({
        serverId: v.string(),
        generation: v.number(),
        type: securityRecoveryType,
        targetId: v.optional(v.string()),
        channelId: v.optional(v.string()),
        caseNo: v.number(),
        status: securityRecoveryStatus,
        expectedTimeoutUntil: v.optional(v.union(v.string(), v.null())),
        previousTimeoutUntil: v.optional(v.union(v.string(), v.null())),
        previousOverwrite: v.optional(permissionOverwrite),
        expectedOverwrite: v.optional(permissionOverwrite),
        ownedPermissions: v.optional(v.string()),
        createdAt: v.number(),
        knownDeadline: v.optional(v.number()),
        reversalState: v.optional(
            v.object({ generation: v.number(), status: v.union(v.literal("active"), v.literal("uncertain")) }),
        ),
    })
        .index("by_server", ["serverId"])
        .index("by_server_target", ["serverId", "targetId"])
        .index("by_server_target_type", ["serverId", "targetId", "type", "generation"])
        .index("by_server_channel", ["serverId", "channelId", "type", "generation"])
        .index("by_status_deadline", ["status", "knownDeadline"]),
    securityWatchlist: defineTable({
        serverId: v.string(),
        userId: v.string(),
        reason: v.string(),
        createdAt: v.number(),
        expiresAt: v.optional(v.number()),
    })
        .index("by_server_user", ["serverId", "userId"])
        .index("by_expiry", ["expiresAt"]),
    moderationAppeals: defineTable({
        serverId: v.string(),
        appealNo: v.number(),
        caseNo: v.number(),
        userId: v.string(),
        text: v.string(),
        createdAt: v.number(),
        status: moderationAppealStatus,
        decisionReason: v.optional(v.string()),
        decidedAt: v.optional(v.number()),
        decidedBy: v.optional(v.string()),
        erased: v.boolean(),
        expiresAt: v.optional(v.number()),
    })
        .index("by_server_appeal", ["serverId", "appealNo"])
        .index("by_server_status", ["serverId", "status", "appealNo"])
        .index("by_server_user", ["serverId", "userId", "appealNo"])
        .index("by_case_user", ["serverId", "caseNo", "userId"])
        .index("by_expiry", ["expiresAt"])
        .index("by_member_data", ["userId", "serverId"]),
    afkStatuses: defineTable({
        serverId: v.string(),
        userId: v.string(),
        reason: v.string(),
        since: v.number(),
    })
        .index("by_server_user", ["serverId", "userId"])
        .index("by_member_data", ["userId", "serverId"]),
    // When a member last deleted their data in a server with !mydata, so a restore of a backup made before cannot bring it back
    memberDataDeletions: defineTable({ serverId: v.string(), userId: v.string(), deletedAt: v.number() }).index(
        "by_member",
        ["serverId", "userId"],
    ),
    responseSettings: defineTable({
        serverId: v.string(),
        customEnabled: v.boolean(),
        autoEnabled: v.boolean(),
    }).index("by_server", ["serverId"]),
    responseDefinitions: defineTable({
        serverId: v.string(),
        matcherId: v.optional(v.id("responseMatchers")),
        kind: responseKind,
        name: v.string(),
        reply: responseReply,
        trigger: v.optional(responseTrigger),
        channelIds: v.array(v.string()),
        roleIds: v.array(v.string()),
        cooldownSeconds: v.number(),
        priority: v.number(),
        enabled: v.boolean(),
        createdAt: v.number(),
        updatedAt: v.number(),
    })
        .index("by_server", ["serverId"])
        .index("by_enabled", ["serverId", "kind", "enabled", "matcherId"])
        .index("by_server_kind_name", ["serverId", "kind", "name"]),
    // Only enabled autoresponders. Exact triggers use a lowercase key, contains triggers share one bounded range
    responseMatchers: defineTable({
        serverId: v.string(),
        definitionId: v.id("responseDefinitions"),
        name: v.string(),
        trigger: responseTrigger,
        channelIds: v.array(v.string()),
        roleIds: v.array(v.string()),
        cooldownSeconds: v.number(),
        priority: v.number(),
    }).index("by_trigger", ["serverId", "trigger.mode", "trigger.text"]),
    responseReceipts: defineTable({ serverId: v.string(), messageId: v.string(), expiresAt: v.number() })
        .index("by_server_message", ["serverId", "messageId"])
        .index("by_expiry", ["expiresAt"]),
    responseCooldowns: defineTable({
        serverId: v.string(),
        definitionId: v.id("responseDefinitions"),
        userId: v.string(),
        nextEligibleAt: v.number(),
    })
        .index("by_definition_user", ["definitionId", "userId"])
        .index("by_expiry", ["nextEligibleAt"])
        .index("by_server", ["serverId"])
        .index("by_member_data", ["userId", "serverId"]),
})
