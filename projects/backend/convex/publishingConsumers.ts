import { v } from "convex/values"
import { publishingEventConsumer } from "./eventsValidators.ts"
import { publishingScheduleConsumer, scheduleSource } from "./schedulesValidators.ts"
import { milestoneKind, milestoneTemplate, publishingMilestoneConsumer } from "./milestonesValidators.ts"
import { publishingSuggestionConsumer } from "./suggestionsValidators.ts"
import { publishingYoutubeConsumer } from "./youtubeValidators.ts"
import { publishingTwitchConsumer } from "./twitchValidators.ts"
import { publishingFeedConsumer } from "./feedValidators.ts"
import { publishingGiveawayConsumer } from "./giveawaysValidators.ts"
import { publishingBoardConsumer } from "./boardsValidators.ts"
import { publishingKind } from "./publishingValidators.ts"

// Every feature that sends through the publisher records its source, consumer binding and provenance here
export const publishingSource = v.union(
    v.object({ type: v.literal("showcase"), jobId: v.string(), createdAt: v.number() }),
    v.object({
        type: v.literal("dashboard-configuration"),
        jobId: v.string(),
        family: v.union(v.literal("events"), v.literal("publishing")),
        createdAt: v.number(),
    }),
    v.object({ type: v.literal("dashboard-message"), jobId: v.string(), createdAt: v.number() }),
    v.object({ type: v.literal("dashboard-role"), jobId: v.string(), createdAt: v.number() }),
    v.object({ type: v.literal("human"), messageId: v.string(), createdAt: v.number() }),
    v.object({ type: v.literal("event-timer"), deliveryId: v.string(), dueAt: v.number() }),
    v.object({ type: v.literal("schedule-timer"), deliveryId: v.string(), dueAt: v.number() }),
    v.object({ type: v.literal("milestone-timer"), deliveryId: v.string(), dueAt: v.number() }),
    publishingSuggestionConsumer,
    publishingYoutubeConsumer,
    publishingTwitchConsumer,
    publishingFeedConsumer,
    publishingGiveawayConsumer,
    publishingBoardConsumer,
)
export const publishingConsumer = v.union(
    publishingEventConsumer,
    publishingScheduleConsumer,
    publishingMilestoneConsumer,
    publishingSuggestionConsumer,
    publishingYoutubeConsumer,
    publishingTwitchConsumer,
    publishingFeedConsumer,
    publishingGiveawayConsumer,
    publishingBoardConsumer,
)
export const publishingProvenance = v.union(
    v.object({ type: v.literal("showcase"), showcaseNo: v.number() }),
    v.object({ type: v.literal("dashboard-message"), jobId: v.string() }),
    v.object({
        type: v.literal("dashboard-role"),
        jobId: v.string(),
        panelName: v.string(),
        panelRevision: v.number(),
    }),
    v.object({ type: v.literal("draft"), kind: publishingKind, name: v.string(), revision: v.number() }),
    v.object({
        type: v.literal("event"),
        eventNo: v.number(),
        revision: v.number(),
        template: v.optional(v.object({ name: v.string(), revision: v.number() })),
    }),
    v.object({ type: v.literal("schedule"), scheduleNo: v.number(), planRevision: v.number(), source: scheduleSource }),
    v.object({
        type: v.literal("milestone"),
        kind: milestoneKind,
        intentRevision: v.number(),
        template: milestoneTemplate,
    }),
    publishingSuggestionConsumer,
    publishingYoutubeConsumer,
    publishingTwitchConsumer,
    publishingFeedConsumer,
    publishingGiveawayConsumer,
    publishingBoardConsumer,
)
