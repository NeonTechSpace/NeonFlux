import { v } from "convex/values"
import {
    MetadataLogsAuditSource,
    MetadataLogsDashboardScope,
    MetadataLogsDashboardSettingScope,
    MetadataLogsDeliveryState,
    MetadataLogsOutcome,
    MetadataLogsSettingsScope,
    metadataCategories,
    metadataEventSelectors,
    metadataEventTypes,
} from "@neonflux/contracts/metadata-logs"

// Stored enums follow the shared literals
const literals = <T extends string>(values: readonly T[]) => v.union(...values.map((value) => v.literal(value)))
export const metadataCategoryValidator = literals(metadataCategories)
export const metadataEventTypeValidator = literals(metadataEventTypes)
export const metadataEventSelectorValidator = literals(metadataEventSelectors)
export const metadataEventValidator = v.object({
    category: metadataCategoryValidator,
    type: metadataEventTypeValidator,
    source: v.union(
        v.object({ kind: v.literal("audit"), auditEntryId: v.string() }),
        v.object({ kind: v.literal("message-delete"), messageId: v.string() }),
        v.object({ kind: v.literal("member-add"), userId: v.string(), joinedAt: v.string() }),
        v.object({ kind: v.literal("observation"), sessionId: v.string(), sequence: v.number() }),
        v.object({
            kind: v.literal("settings"),
            messageId: v.string(),
            scope: literals(MetadataLogsSettingsScope.literals),
        }),
        v.object({
            kind: v.literal("dashboard"),
            jobId: v.string(),
            scope: literals(MetadataLogsDashboardScope.literals),
        }),
        v.object({
            kind: v.literal("dashboard-setting"),
            scope: literals(MetadataLogsDashboardSettingScope.literals),
            revision: v.number(),
        }),
        v.object({ kind: v.literal("audit-entry"), entryId: v.string() }),
        v.object({ kind: v.literal("preset"), presetId: v.string(), key: v.string() }),
        v.object({ kind: v.literal("backup-restore"), planId: v.string() }),
        v.object({ kind: v.literal("mod-case"), caseNo: v.number() }),
        v.object({
            kind: v.literal("mod-appeal"),
            appealNo: v.number(),
            stage: v.union(v.literal("submitted"), v.literal("decided")),
        }),
    ),
    actor: v.union(
        v.object({ kind: v.literal("unknown") }),
        v.object({
            kind: v.union(v.literal("audit"), v.literal("configuration"), v.literal("event")),
            userId: v.string(),
        }),
    ),
    observedAt: v.number(),
    resourceIds: v.array(v.string()),
    changedFields: v.array(v.string()),
    count: v.number(),
    channelId: v.optional(v.string()),
    parentChannelId: v.optional(v.string()),
    authorBot: v.optional(v.union(v.boolean(), v.null())),
    privateChannel: v.optional(v.boolean()),
    auditAction: v.optional(v.number()),
    outcome: v.optional(literals(MetadataLogsOutcome.literals)),
    details: v.optional(
        v.object({
            authorId: v.optional(v.string()),
            webhookId: v.optional(v.string()),
            webhookName: v.optional(v.string()),
            before: v.optional(v.string()),
            text: v.optional(v.string()),
            earlierUnknown: v.optional(v.literal(true)),
            attachments: v.optional(
                v.array(v.object({ name: v.string(), size: v.number(), url: v.optional(v.string()) })),
            ),
            attachmentCount: v.optional(v.number()),
            authors: v.optional(v.array(v.object({ userId: v.string(), count: v.number() }))),
            changes: v.optional(
                v.array(
                    v.object({
                        field: v.string(),
                        before: v.optional(v.string()),
                        after: v.optional(v.string()),
                        added: v.optional(v.string()),
                        removed: v.optional(v.string()),
                    }),
                ),
            ),
            moreChanges: v.optional(v.number()),
            reason: v.optional(v.string()),
            inviteCode: v.optional(v.string()),
            feature: v.optional(v.string()),
            setting: v.optional(v.string()),
            source: v.optional(literals(MetadataLogsAuditSource.literals)),
            actorName: v.optional(v.string()),
            summary: v.optional(v.string()),
            caseNo: v.optional(v.number()),
            appealNo: v.optional(v.number()),
            action: v.optional(v.string()),
            origin: v.optional(v.string()),
            durationSeconds: v.optional(v.number()),
            viaRight: v.optional(v.string()),
            fromChannelId: v.optional(v.string()),
            toChannelId: v.optional(v.string()),
        }),
    ),
})
export const metadataRouteValidator = v.object({
    category: metadataCategoryValidator,
    revision: v.number(),
    enabled: v.boolean(),
    channelId: v.optional(v.string()),
    ownerId: v.optional(v.string()),
})
export const metadataEventRouteValidator = v.object({
    eventType: metadataEventSelectorValidator,
    revision: v.number(),
    enabled: v.boolean(),
    channelId: v.optional(v.string()),
    ownerId: v.optional(v.string()),
})
export const metadataEmbedValidator = v.object({ title: v.string(), description: v.string(), color: v.number() })
export const metadataPresentationValidator = v.object({ format: v.literal("embed-v1"), embed: metadataEmbedValidator })
export const metadataCategoryCounts = v.object({
    membership: v.number(),
    resources: v.number(),
    messages: v.number(),
    audit: v.number(),
    settings: v.number(),
    operations: v.number(),
    security: v.number(),
    moderation: v.optional(v.number()),
    voice: v.optional(v.number()),
})
export const metadataBindingFields = {
    recordNo: v.number(),
    routeRevision: v.number(),
    moduleRevision: v.number(),
    generation: v.number(),
    channelId: v.string(),
    ownerId: v.string(),
    routeEventType: v.optional(metadataEventSelectorValidator),
}
export const metadataGrantValidator = v.object({
    ...metadataBindingFields,
    botId: v.string(),
    dispatchExpiresAt: v.number(),
    nativeDeadlineMs: v.literal(5000),
    content: v.literal(""),
    embed: metadataEmbedValidator,
    batchId: v.optional(v.string()),
    embedIndex: v.optional(v.number()),
    batchSize: v.optional(v.number()),
})
export const metadataDeliveryValidator = v.object({
    ...metadataBindingFields,
    state: literals(MetadataLogsDeliveryState.literals),
    nextCheckAt: v.number(),
    grant: v.optional(metadataGrantValidator),
    claimedAt: v.optional(v.number()),
    finishedAt: v.optional(v.number()),
    noDispatch: v.optional(v.literal(true)),
    messageId: v.optional(v.string()),
    reconciledAt: v.optional(v.number()),
    resolution: v.optional(v.union(v.literal("match"), v.literal("absent"))),
    problem: v.optional(v.literal("channel")),
    coveredBy: v.optional(v.number()),
    batchId: v.optional(v.string()),
    embedIndex: v.optional(v.number()),
    batchSize: v.optional(v.number()),
    batchDisabled: v.optional(v.literal(true)),
})
