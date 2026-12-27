import type { EventsContext } from "@neonflux/contracts/events"
import type { MilestonesDeliveryContext } from "@neonflux/contracts/milestones"
import type {
    DashboardPublishingContext,
    PublishingDraft,
    PublishingManageOperation,
    PublishingManageResult,
    PublishingQueryRequest,
} from "@neonflux/contracts/publishing"
import {
    canonicalPublishingContent,
    equalPublishingContent,
    type PublishingContent,
    type PublishingGrant,
    type PublishingPost,
    emptyPublishingEmbed,
} from "@neonflux/contracts/publishing-base"
import type { SchedulesAutomationContext } from "@neonflux/contracts/schedules"
import type { SuggestionsCardContext } from "@neonflux/contracts/suggestions"
import type { YoutubeDeliveryContext } from "@neonflux/contracts/youtube"
import type { TwitchDeliveryContext } from "@neonflux/contracts/twitch"
import type { FeedDeliveryContext } from "@neonflux/contracts/feeds"
import type { BoardDeliveryContext } from "@neonflux/contracts/boards"
import type { GiveawayDeliveryContext } from "@neonflux/contracts/giveaways"
import {
    AllowedMentions,
    errors,
    format,
    isThreadChannel,
    Permissions,
    type BotEventContext,
    type Client,
} from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Data, Effect, Exit } from "effect"
import { randomUUID } from "node:crypto"
import type { BotConfig } from "./config.ts"
import { moderationActor } from "./moderation.ts"
import { sourceTimestamp } from "./responses.ts"
import { publishingHelp, type PublishingCommand } from "./publishing-command.ts"
import { publishingMessageContent } from "./publishing-content.ts"
import {
    forumType,
    PublishingPermissionError,
    readEventsContext,
    readPublishingAuthority,
    verifyPublishingMessage,
} from "./publishing-permissions.ts"
import { publishingErrorMessage, PublishingStoreError, type PublishingStore } from "./publishing-store.ts"
import type { EventsStore } from "./event-store.ts"
import type { SchedulesStore } from "./schedule-store.ts"
import { handleScheduleCommand } from "./schedule-management.ts"
import { readSchedulesContext } from "./schedule-permissions.ts"
import { replyPrefix, withPrefix } from "./general-settings.ts"
import { serverOption } from "./server-scope.ts"
import { belowPost } from "./sticky-worker.ts"
import { nextPosition, noNextPage, pageKey, rememberPosition } from "./paging.ts"
import { at, code, commandHelp, notSetUp, replyCard, replyText, snippet, type Card } from "./reply-style.ts"
import { channelFix } from "./dashboard-fix.ts"
import { causeFix } from "./permission-fix.ts"

export class PublishingHandlingError extends Data.TaggedError("PublishingHandlingError")<{
    readonly stage: "grant" | "snapshot" | "identity"
}> {}
export const inputContent = (value: PublishingContent) => ({
    content: value.content,
    embeds: value.embed && !emptyPublishingEmbed(value.embed) ? [value.embed] : [],
})

// The stored form names a color for every embed, so one that held only a picture has nothing but black left
const withoutImage = ({ embed, ...value }: PublishingContent): PublishingContent => {
    const { image: _, color, ...rest } = embed ?? {}
    return emptyPublishingEmbed(rest)
        ? value
        : { ...value, embed: { ...rest, ...(color === undefined ? {} : { color }) } }
}

/** The one role the text of an alert or feed post names, which that message may notify. The backend writes that text, never a member */
const alertRole = (grant: PublishingGrant) =>
    grant.consumer?.type === "youtube" || grant.consumer?.type === "twitch" || grant.consumer?.type === "feed"
        ? /^<@&(\d{1,19})>$/.exec(grant.content.content)?.[1]
        : undefined
// The most members one event reminder may notify, as the backend writes them
const REMINDER_MENTIONS = 50
/**
 * The members a new post notifies: A celebration only its own member, and an event reminder the members on its last line, where the backend
 * names who is going. A member mentioned anywhere else in a post is not notified
 */
export function mentionedMembers({ consumer, content }: Pick<PublishingGrant, "consumer" | "content">) {
    if (consumer?.type === "milestone") return [consumer.userId]
    if (consumer?.type !== "event" || consumer.purpose !== "reminder") return []
    const line = content.content.split("\n").at(-1)!
    return /^(?:<@\d+>(?: |$))+$/.test(line)
        ? [...line.matchAll(/<@(\d+)>/g)].map(([, userId]) => userId!).slice(0, REMINDER_MENTIONS)
        : []
}
type PublishingStage = "authorization" | "claim" | "native" | "readback" | "acknowledgement"
const publishingFailureClasses = [
    "MessageError",
    "MessageOperationError",
    "ChannelOperationError",
    "ClientClosedError",
    "PublishingHandlingError",
    "PublishingPermissionError",
    "SafetyPermissionError",
    "PublishingStoreError",
    "TimeoutError",
] as const
const publishingFailureKinds = [
    "input",
    "busy",
    "notFound",
    "rejected",
    "network",
    "response",
    "timeout",
    "rateLimit",
    "unknown",
] as const
export interface PublishingDiagnostic {
    readonly stage: PublishingStage
    readonly failureClass: (typeof publishingFailureClasses)[number] | "Unknown"
    readonly kind?: (typeof publishingFailureKinds)[number]
    readonly status?: number
    readonly retryAfterMs?: number
    readonly nativeOutcome?: "notDispatched" | "rejected" | "unknown"
}
export function publishingDiagnostic(stage: PublishingStage, error: unknown): PublishingDiagnostic {
    try {
        const value = error && typeof error === "object" ? (error as Record<string, unknown>) : {}
        const failureClass = publishingFailureClasses.find((tag) => tag === value._tag) ?? "Unknown"
        const kind = publishingFailureKinds.find((item) => item === (value.kind ?? value.reason))
        const status =
            typeof value.status === "number" &&
            Number.isInteger(value.status) &&
            value.status >= 100 &&
            value.status <= 599
                ? value.status
                : undefined
        const retryAfterMs = errors.retryAfterMs(error)
        const nativeOutcome = errors.outcome(error)
        return {
            stage,
            failureClass,
            ...(kind ? { kind } : {}),
            ...(status !== undefined ? { status } : {}),
            ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
            ...(nativeOutcome ? { nativeOutcome } : {}),
        }
    } catch {
        return { stage, failureClass: "Unknown" }
    }
}

/** Whether a failed write came from a missing permission, which a member or staff can fix */
export const permissionRefused = (error: unknown) =>
    error instanceof PublishingPermissionError ||
    errors.apiCode(error) === "missingPermissions" ||
    errors.apiCode(error) === "missingAccess"

const consumerContextField = {
    event: "eventContext",
    schedule: "scheduleContext",
    milestone: "milestoneContext",
    "suggestion-card": "suggestionContext",
    youtube: "youtubeContext",
    twitch: "twitchContext",
    feed: "feedContext",
    board: "boardContext",
    giveaway: "giveawayContext",
} as const

export function performPublishingGrant(
    store: PublishingStore,
    serverId: string,
    actorId: string,
    client: Client,
    grant: PublishingGrant,
    consumerContext?: () => Effect.Effect<
        | EventsContext
        | SchedulesAutomationContext
        | MilestonesDeliveryContext
        | SuggestionsCardContext
        | YoutubeDeliveryContext
        | TwitchDeliveryContext
        | FeedDeliveryContext
        | BoardDeliveryContext
        | GiveawayDeliveryContext,
        unknown
    >,
    dashboardAuthority?: () => Effect.Effect<
        {
            authority: Effect.Success<ReturnType<typeof readPublishingAuthority>>
            dashboardContext: DashboardPublishingContext
        },
        unknown
    >,
    configurationAuthority?: () => Effect.Effect<DashboardPublishingContext, unknown>,
    appliedTagIds?: readonly string[],
) {
    return Effect.gen(function* () {
        // Suggestion, event and showcase cards may live in a forum: A send there creates a post, and an edit finds the card in that post. YouTube alerts are only sent
        const forum =
            grant.consumer?.type === "suggestion-card" ||
            grant.consumer?.type === "event" ||
            grant.source?.type === "showcase"
                ? ("post" as const)
                : grant.consumer?.type === "youtube" ||
                    grant.consumer?.type === "twitch" ||
                    grant.consumer?.type === "feed"
                  ? ("forum" as const)
                  : false
        let dispatched = false
        let ownsClaim = false
        let claimRequested = false
        let canAbandon = false
        let nativeCall = false
        const claimToken = yield* Effect.sync(() => randomUUID().replaceAll("-", ""))
        let verifiedMessageId: string | undefined, createdThreadId: string | undefined
        let missing = false
        const write = Effect.gen(function* () {
            if (grant.actorId !== actorId || !["send", "edit"].includes(grant.action))
                return yield* Effect.fail(new PublishingHandlingError({ stage: "grant" }))
            canAbandon = true
            if (
                !Number.isSafeInteger(grant.dispatchExpiresAt) ||
                grant.nativeDeadlineMs !== 5000 ||
                (yield* Clock.currentTimeMillis) >= grant.dispatchExpiresAt
            )
                return yield* Effect.fail(new PublishingHandlingError({ stage: "grant" }))
            const dashboard =
                (grant.source?.type === "dashboard-role" || grant.source?.type === "dashboard-message") &&
                dashboardAuthority
                    ? yield* dashboardAuthority()
                    : undefined
            if (
                (grant.source?.type === "dashboard-role" || grant.source?.type === "dashboard-message") &&
                (!dashboard ||
                    dashboard.dashboardContext.jobId !== grant.source.jobId ||
                    dashboard.dashboardContext.actorId !== actorId ||
                    dashboard.dashboardContext.channelId !== grant.channelId ||
                    dashboard.dashboardContext.botId !== grant.botId ||
                    dashboard.dashboardContext.managerAuthorized !== true)
            )
                return yield* Effect.fail(new PublishingHandlingError({ stage: "grant" }))
            const authority =
                dashboard?.authority ??
                (yield* readPublishingAuthority(
                    client,
                    serverId,
                    actorId,
                    grant.channelId,
                    !!grant.content.embed,
                    false,
                    false,
                    forum,
                ))
            if (authority.botId !== grant.botId)
                return yield* Effect.fail(new PublishingHandlingError({ stage: "identity" }))
            const createsPost = forumType(authority.channel!.type)
            if (createsPost && (grant.action !== "send" || grant.forumPostName === undefined))
                return yield* Effect.fail(new PublishingHandlingError({ stage: "grant" }))
            if (grant.action === "edit") {
                if (!grant.messageId || !grant.expectedContent)
                    return yield* Effect.fail(new PublishingHandlingError({ stage: "grant" }))
                const current = yield* client.messages
                    .fetch({ channelId: grant.channelId, id: grant.messageId }, { timeoutMs: 5000 })
                    .pipe(
                        Effect.tapError((error) =>
                            Effect.sync(() => {
                                missing = errors.isNotFound(error, "message")
                            }),
                        ),
                    )
                yield* verifyPublishingMessage(current, {
                    serverId,
                    channelId: grant.channelId,
                    messageId: grant.messageId,
                    botId: grant.botId,
                    verifiedChannel: authority.channel!,
                })
                const comparable = publishingMessageContent(current)
                // The picture of a showcase in a forum moves from the embed into a file once it is posted
                const matches = (shown: PublishingContent, expected: PublishingContent) =>
                    equalPublishingContent(shown, expected) ||
                    (grant.source?.type === "showcase" &&
                        current.attachments.length > 0 &&
                        equalPublishingContent(shown, withoutImage(expected)))
                if (!comparable || !matches(comparable, grant.expectedContent))
                    return yield* Effect.fail(new PublishingHandlingError({ stage: "snapshot" }))
                // An archived post accepts no edits, so its creator reopens it first. Reopening twice changes nothing
                const channel = authority.channel
                if (channel && isThreadChannel(channel) && channel.archived)
                    yield* client.threads.edit(channel.id, { archived: false }, { timeoutMs: 5000 })
            }
            const freshContext = grant.consumer ? (consumerContext ? yield* consumerContext() : undefined) : undefined
            const actorContext = freshContext && ("automation" in freshContext ? freshContext.automation : freshContext)
            if (
                grant.consumer &&
                (!actorContext ||
                    ("actor" in actorContext ? actorContext.actor.userId : actorContext.botId) !== actorId ||
                    actorContext.channelId !== grant.channelId ||
                    actorContext.botId !== grant.botId ||
                    (grant.consumer.type === "milestone") !==
                        (freshContext !== undefined && "automation" in freshContext))
            )
                return yield* Effect.fail(new PublishingHandlingError({ stage: "grant" }))
            const configuration =
                grant.source?.type === "dashboard-configuration" && configurationAuthority
                    ? yield* configurationAuthority()
                    : undefined
            if (
                grant.source?.type === "dashboard-configuration" &&
                (!configuration ||
                    configuration.jobId !== grant.source.jobId ||
                    configuration.channelId !== grant.channelId ||
                    configuration.botId !== grant.botId ||
                    configuration.managerAuthorized !== true ||
                    configuration.originServerId !== serverId)
            )
                return yield* Effect.fail(new PublishingHandlingError({ stage: "grant" }))
            claimRequested = true
            const claim = yield* store.dispatch({
                serverId,
                postNo: grant.postNo,
                attemptId: grant.attemptId,
                generation: grant.generation,
                sourceId: grant.sourceId,
                claimToken,
                ...(configuration
                    ? { dashboardContext: configuration }
                    : dashboard
                      ? { dashboardContext: dashboard.dashboardContext }
                      : {}),
                ...(freshContext && grant.consumer
                    ? { [consumerContextField[grant.consumer.type]]: freshContext }
                    : {}),
            })
            if (
                !claim.claimed ||
                claim.dispatchExpiresAt !== grant.dispatchExpiresAt ||
                claim.nativeDeadlineMs !== grant.nativeDeadlineMs
            )
                return yield* Effect.fail(new PublishingHandlingError({ stage: "grant" }))
            ownsClaim = true
            if (grant.nativeDeadlineMs !== 5000 || (yield* Clock.currentTimeMillis) >= grant.dispatchExpiresAt)
                return yield* Effect.fail(new PublishingHandlingError({ stage: "grant" }))
            nativeCall = true
            const nativeBudget = Math.min(
                grant.nativeDeadlineMs,
                grant.dispatchExpiresAt - (yield* Clock.currentTimeMillis),
            )
            if (nativeBudget <= 0) return yield* Effect.fail(new PublishingHandlingError({ stage: "grant" }))
            dispatched = true
            const mentioned = alertRole(grant),
                members = mentionedMembers(grant),
                message = {
                    ...inputContent(grant.content),
                    ...(mentioned
                        ? { allowedMentions: { roles: [mentioned] } }
                        : members.length
                          ? { allowedMentions: { users: members, roles: [], everyone: false } }
                          : {}),
                }
            // In a forum or media channel the content becomes the first message of a new post
            const post = createsPost
                ? yield* client.threads.createPost(
                      grant.channelId,
                      {
                          name: grant.forumPostName!,
                          message,
                          ...(appliedTagIds?.length ? { appliedTagIds } : {}),
                      },
                      { timeoutMs: nativeBudget },
                  )
                : undefined
            const returned = post
                ? post.message
                : grant.action === "send"
                  ? yield* client.messages.send(grant.channelId, message, {
                        timeoutMs: nativeBudget,
                    })
                  : yield* client.messages.edit(
                        { channelId: grant.channelId, id: grant.messageId! },
                        // Fluxer highlights every mention of an edit that leaves the setting out
                        { ...inputContent(grant.content), allowedMentions: AllowedMentions.none },
                        { timeoutMs: nativeBudget },
                    )
            nativeCall = false
            const messageChannelId = post ? post.thread.id : grant.channelId
            if (post && (post.thread.parentId !== grant.channelId || post.thread.guildId !== serverId))
                return yield* Effect.fail(new PublishingHandlingError({ stage: "identity" }))
            yield* verifyPublishingMessage(returned, {
                serverId,
                channelId: messageChannelId,
                messageId: grant.action === "edit" ? grant.messageId! : returned.id,
                botId: grant.botId,
                verifiedChannel: post ? post.thread : authority.channel!,
            })
            verifiedMessageId = returned.id
            if (grant.action === "send" && !post) yield* belowPost(serverId, grant.channelId)
            if (post) createdThreadId = post.thread.id
            const comparable = publishingMessageContent(returned)
            if (!comparable || !equalPublishingContent(comparable, grant.canonicalContent))
                return yield* Effect.fail(new PublishingHandlingError({ stage: "snapshot" }))
            return returned.id
        })
        const result = yield* Effect.exit(write)
        if (Exit.isFailure(result) && Cause.hasInterrupts(result.cause)) return yield* Effect.failCause(result.cause)
        const failure = Exit.isFailure(result)
            ? result.cause.reasons.find((reason) => reason._tag === "Fail" || reason._tag === "Die")
            : undefined
        const refused =
            failure?._tag === "Fail" && permissionRefused(failure.error) ? ("permission" as const) : undefined
        const noDispatch = Exit.isFailure(result) && errors.outcome(result.cause) === "notDispatched"
        const unknown = Exit.isFailure(result) && dispatched && !(nativeCall && noDispatch)
        const outcome = Exit.isSuccess(result) ? "sent" : unknown ? "uncertain" : "failed"
        const messageId = Exit.isSuccess(result) ? result.value : unknown ? verifiedMessageId : undefined
        if (!ownsClaim && (claimRequested || !canAbandon))
            return { outcome, acknowledged: false, ...(refused ? { refused } : {}) }
        const acknowledged = yield* store
            .outcome({
                serverId,
                postNo: grant.postNo,
                attemptId: grant.attemptId,
                generation: grant.generation,
                sourceId: grant.sourceId,
                outcome,
                ...(ownsClaim ? { claimToken } : {}),
                ...(messageId ? { messageId, ...(createdThreadId ? { threadId: createdThreadId } : {}) } : {}),
            })
            .pipe(
                Effect.match({
                    onFailure: () => false,
                    onSuccess: (value) => value.recorded,
                }),
            )
        // A send in a forum names the post that holds the message
        return {
            outcome,
            acknowledged,
            ...(messageId ? { messageId, ...(createdThreadId ? { threadId: createdThreadId } : {}) } : {}),
            ...(refused ? { refused } : {}),
            // What to change, for a send that failed or was refused for a reason staff can fix
            ...((outcome === "failed" || refused) && Exit.isFailure(result)
                ? causeFix(result.cause, grant.channelId)
                : {}),
            // The message to edit was deleted, so no later edit can succeed
            ...(missing ? { missing: true as const } : {}),
        }
    })
}

/** The parts a post's embed has, in one line, such as title, description, 3 fields, image */
export function embedParts(embed: PublishingContent["embed"]) {
    if (!embed) return "None"
    const fields = embed.fields?.length ?? 0
    return (
        [
            embed.title && "title",
            embed.description && "description",
            fields && `${fields} field${fields === 1 ? "" : "s"}`,
            embed.image && "image",
            embed.thumbnail && "thumbnail",
            embed.author && "author",
            embed.footer && "footer",
            embed.url && "link",
            embed.color !== undefined && "colour",
            embed.timestamp && "timestamp",
        ]
            .filter(Boolean)
            .join(", ") || "Empty"
    )
}
/** A draft or template in short: The start of its message text and its embed's parts. The whole post shows with preview */
export function publishingDraftCard(draft: Pick<PublishingDraft, "kind" | "name" | "content">, prefix: string): Card {
    const text = draft.content.content
    return {
        title: `${draft.kind === "template" ? "Template" : "Draft"} ${draft.name}`,
        fields: [
            ["Message text", text ? snippet(text, 80) : "None"],
            ["Embed", embedParts(draft.content.embed)],
        ],
        note: `See the whole post with ${code(`${prefix}publish ${draft.kind === "template" ? "template " : ""}preview ${draft.name}`)}`,
    }
}
function postSource(post: PublishingPost, prefix: string) {
    const p = post.attempt.provenance,
        c = post.consumer
    if (c?.type === "suggestion-card") return `The card of suggestion #${c.suggestionNo}`
    if (p?.type === "event")
        return c?.type === "event" && c.purpose === "reminder" ? "An event reminder" : "An event card"
    if (p?.type === "schedule") return `Schedule post from ${p.source.kind} ${p.source.name}`
    if (p?.type === "milestone") return `${p.kind === "birthday" ? "Birthday" : "Anniversary"} celebration`
    if (p?.type === "showcase") return `Showcase #${p.showcaseNo}`
    if (p?.type === "youtube") return "YouTube alert"
    if (p?.type === "twitch") return "Twitch alert"
    if (p?.type === "feed") return "Feed post"
    if (p?.type === "board") return "Board post"
    if (p?.type === "giveaway") return `The card of giveaway #${p.giveawayNo}`
    if (p?.type === "dashboard-role") return `Role panel ${p.panelName}`
    if (p?.type === "dashboard-message") return "Dashboard message"
    return post.attempt.draftName
        ? `${post.attempt.draftKind === "template" ? "Template" : "Draft"} ${post.attempt.draftName}`
        : `Sent with ${prefix}publish`
}
/** Whether a post waits for a check. A check keeps what it found beside the outcome of the send or edit */
export const postUnconfirmed = (post: Pick<PublishingPost, "outcome" | "attempt">) =>
    post.outcome === "uncertain" && !post.attempt.resolution
/** Where a post stands, in words. An unconfirmed post names the command that checks it */
export const postState = (post: Pick<PublishingPost, "outcome" | "channelId" | "attempt">, check: string) => {
    const where = format.channelMention(post.channelId),
        matched = post.outcome === "uncertain" ? post.attempt.resolution?.matched : undefined
    return post.outcome === "sent" || matched === "intended"
        ? `Posted in ${where}`
        : post.outcome === "pending"
          ? `Sending to ${where}`
          : matched === "previous" || (post.outcome === "failed" && post.attempt.action === "edit")
            ? `Posted in ${where} with its earlier content, since its last change did not arrive`
            : post.outcome === "failed"
              ? `Could not be posted in ${where}`
              : `Not confirmed yet, run ${check}`
}
/** The reply once NeonFlux sent or edited a post, or could not say whether it did */
export const grantOutcome = (
    outcome: { outcome: string; acknowledged: boolean; missing?: true },
    label: string,
    grant: Pick<PublishingGrant, "channelId" | "action">,
    check: string,
    status: string,
) => {
    const where = format.channelMention(grant.channelId),
        done = grant.action === "edit" ? "updated" : "posted"
    return (
        `${outcome.outcome === "sent" ? `${label} is ${done} in ${where}` : outcome.missing ? `The message of ${label} in ${where} was deleted, so it can no longer be changed. Send it again to have it back` : outcome.outcome === "failed" ? `${label} could not be ${done} in ${where}` : `${label} is not confirmed yet, run ${check}`}` +
        `${outcome.acknowledged ? "" : `. NeonFlux could not record the result, so check it with ${status}`}`
    )
}
/** What a check of a post's message found. A check records what Fluxer shows and never sends, edits or deletes */
export function checkedPost(post: PublishingPost, label: string) {
    const matched = post.attempt.resolution?.matched,
        where = format.channelMention(post.channelId),
        { observation, canonicalContent } = post.attempt,
        // The backend settles an attempt once its window, its request and a margin of five seconds are over
        settledAt = post.attempt.dispatchExpiresAt + post.attempt.nativeDeadlineMs + 5000
    // While the send or edit could still be on its way, the message says nothing final, whether it matches or not
    if (!matched && post.outcome === "uncertain" && observation && observation.observedAt < settledAt)
        return `${label} cannot be confirmed yet${equalPublishingContent(observation.content, canonicalContent) ? `, though its message in ${where} matches what NeonFlux sent` : ""}. Check it again after ${at(settledAt)}`
    return `${
        matched === "intended" || (!matched && post.outcome === "sent")
            ? `${label} is confirmed in ${where}`
            : matched === "previous"
              ? `${label} still shows its earlier content in ${where}, so the last change did not arrive`
              : post.outcome === "uncertain"
                ? `${label} could not be confirmed, because its message in ${where} does not match what NeonFlux sent`
                : `${label} was checked. ${postState(post, "")}`
    }. Nothing was sent, edited or deleted`
}
export const unknownMessage = (post: Pick<PublishingPost, "postNo">) =>
    `NeonFlux does not know which message post #${post.postNo} is, so it cannot check it. Nothing was sent again`

export function handlePublishing(
    store: PublishingStore,
    config: BotConfig,
    command: PublishingCommand | { error: string },
    context: BotEventContext<"messageCreate">,
    schedules?: SchedulesStore,
    scheduleWorker?: { notify: () => Effect.Effect<void> },
    events?: EventsStore,
) {
    const prefix = replyPrefix(config.serverId, context.message.guildId)
    const reply = (content: string) => replyText(context, content),
        card = (value: Card) => replyCard(context, config.serverId, value)
    // An unconfirmed post is checked with reconcile, which names the owning feature's command. A plain post whose message is unknown is settled by hand
    const resolve = (postNo: number) =>
        `${code(`${prefix}publish resolve ${postNo} sent <message-id>`)} or ${code(`${prefix}publish resolve ${postNo} failed`)}`
    const check = (post: PublishingPost) =>
        post.messageId || post.consumer ? code(`${prefix}publish reconcile ${post.postNo}`) : resolve(post.postNo)
    // A list line says only that a post is not confirmed. One note under the list names the commands that settle it
    const postLine = (post: PublishingPost) =>
        `**#${post.postNo}** ${postSource(post, prefix)}: ${postUnconfirmed(post) ? "Not confirmed yet" : postState(post, "")}`
    // Where the command posts, so a refusal names what is wrong with that channel
    let destination: { channelId: string; hasEmbed: boolean } | undefined
    const readDestination = (channelId: string, hasEmbed: boolean) => {
        destination = { channelId, hasEmbed }
        return readPublishingAuthority(context.client, config.serverId, context.message.author.id, channelId, hasEmbed)
    }
    return Effect.gen(function* () {
        if (!("error" in command) && command.type === "schedule") {
            if (!schedules) yield* reply(notSetUp("Scheduled posts"))
            else yield* handleScheduleCommand(schedules, store, config, command.command, context, scheduleWorker)
            return
        }
        const { client, message } = context
        const authority = yield* readPublishingAuthority(client, config.serverId, message.author.id)
        const actor = moderationActor(authority)
        if ("error" in command) {
            yield* reply(command.error)
            return
        }
        if (command.type === "help") {
            yield* card(commandHelp(prefix, "publish", publishingHelp))
            return
        }
        if (command.type === "module") {
            yield* reply(
                `Publishing is always on now, so there is nothing to turn on or off. NeonFlux posts a draft or a role panel only when you send it, such as with ${code(`${prefix}publish send <name> #channel`)}`,
            )
            return
        }
        const query = (operation: PublishingQueryRequest["operation"]) =>
            store.query({ serverId: config.serverId, actor, operation })
        const createdAt = yield* sourceTimestamp(message)
        const manage = (operation: PublishingManageOperation) =>
            store.manage({ serverId: config.serverId, actor, messageId: message.id, createdAt, operation })
        // Schedule commands name the schedule, so a reply about a scheduled post reads its schedule's name
        const scheduleName = (scheduleNo: number) =>
            !schedules
                ? Effect.succeed(String(scheduleNo))
                : readSchedulesContext(client, config.serverId, actor.userId, message.channelId).pipe(
                      Effect.flatMap((context) =>
                          schedules.query({
                              serverId: config.serverId,
                              context,
                              operation: { type: "show", scheduleNo },
                          }),
                      ),
                      Effect.map((result) => (result.type === "schedule" ? result.schedule.name : String(scheduleNo))),
                  )
        // Event commands name the event too. Without a readable name the reply shows a placeholder, since a number would be read as a name
        const eventName = (eventNo: number) =>
            !events
                ? Effect.succeed(undefined)
                : readEventsContext(client, config.serverId, actor.userId, message.channelId, {
                      staff: true,
                      forum: "post",
                  }).pipe(
                      Effect.flatMap((context) =>
                          events.query({ serverId: config.serverId, context, operation: { type: "show", eventNo } }),
                      ),
                      Effect.map((result) => (result.type === "event" ? result.event.name : undefined)),
                      Effect.catch(() => Effect.succeed(undefined)),
                  )
        if (command.type === "query") {
            // Draft, template and post lists page with next, which continues where this member's last page of that list ended
            const op = command.operation,
                start =
                    op.type === "draft-list"
                        ? `!publish ${op.kind === "template" ? "template " : ""}list`
                        : "!publish posts",
                key = pageKey(config.serverId, message, start)
            // A draft list continues after a name and the post list before a post number
            const position = command.next ? nextPosition<string | number>(key) : null
            if (position === undefined) {
                yield* reply(withPrefix(noNextPage(start), prefix))
                return
            }
            const result = yield* query(
                position === null
                    ? op
                    : op.type === "draft-list"
                      ? { ...op, afterName: String(position) }
                      : { type: "post-list", beforePostNo: Number(position) },
            )
            const next = (more: unknown): NonNullable<Card["fields"]> =>
                more ? [["Next", code(`${withPrefix(start, prefix)} next`)]] : []
            if (result.type === "draft") yield* card(publishingDraftCard(result.draft, prefix))
            if (result.type === "drafts") {
                const kind = result.kind === "template" ? "templates" : "drafts"
                rememberPosition(key, result.nextAfterName)
                yield* card({
                    title: result.kind === "template" ? "Templates" : "Drafts",
                    description: result.drafts.map((d) => d.name).join("\n") || `No ${kind} yet`,
                    fields: next(result.nextAfterName),
                })
            }
            if (result.type === "post")
                yield* card({
                    title: `Post #${result.post.postNo}`,
                    fields: [
                        ["From", postSource(result.post, prefix)],
                        ["Status", postState(result.post, check(result.post))],
                    ],
                })
            if (result.type === "posts") {
                rememberPosition(key, result.nextBeforePostNo)
                yield* card({
                    title: "Posts",
                    description: result.posts.map(postLine).join("\n") || "No posts yet",
                    fields: next(result.nextBeforePostNo),
                    ...(result.posts.some(postUnconfirmed)
                        ? {
                              note:
                                  `Check a post that is not confirmed with ${code(`${prefix}publish reconcile <post>`)}, ` +
                                  `or record it with ${code(`${prefix}publish resolve <post> sent <message-id>|failed`)} when NeonFlux does not know its message`,
                          }
                        : {}),
                })
            }
            return
        }
        let result: PublishingManageResult
        let expectedDraft: PublishingDraft | undefined
        if (command.type === "create")
            result = yield* manage({ type: "draft-create", kind: command.kind, name: command.name })
        else if (command.type === "resolve") {
            const found = yield* query({ type: "post-show", postNo: command.postNo })
            if (found.type !== "post") return yield* Effect.fail(new PublishingHandlingError({ stage: "identity" }))
            const target = {
                type: "resolve" as const,
                postNo: found.post.postNo,
                expectedGeneration: found.post.generation,
            }
            if (command.outcome === "failed") result = yield* manage({ ...target, outcome: "failed" })
            else {
                const post = found.post,
                    fresh = yield* readPublishingAuthority(
                        client,
                        config.serverId,
                        actor.userId,
                        post.channelId,
                        false,
                        true,
                    )
                const native = yield* client.messages
                    .fetch({ channelId: post.channelId, id: command.messageId! }, { timeoutMs: 5000 })
                    .pipe(Effect.option)
                const verified =
                    native._tag === "Some" && fresh.botId === post.botId
                        ? yield* verifyPublishingMessage(native.value, {
                              serverId: config.serverId,
                              channelId: post.channelId,
                              messageId: command.messageId!,
                              botId: fresh.botId,
                              verifiedChannel: fresh.channel!,
                          }).pipe(Effect.option)
                        : undefined
                const content = verified?._tag === "Some" ? publishingMessageContent(verified.value) : undefined
                if (!content || !equalPublishingContent(content, post.attempt.canonicalContent)) {
                    yield* reply(
                        `Message ${command.messageId} in ${format.channelMention(post.channelId)} is not NeonFlux's message with post #${post.postNo}'s content, so nothing changed`,
                    )
                    return
                }
                result = yield* manage({
                    ...target,
                    outcome: "sent",
                    messageId: command.messageId!,
                    channelId: post.channelId,
                    botId: fresh.botId,
                    content,
                })
            }
        } else if (command.type === "reconcile" || command.type === "forget") {
            const found = yield* query({ type: "post-show", postNo: command.postNo })
            if (found.type !== "post") return yield* Effect.fail(new PublishingHandlingError({ stage: "identity" }))
            const post = found.post
            if (post.consumer?.type === "suggestion-card") {
                yield* reply(
                    `Post #${post.postNo} is the card of suggestion #${post.consumer.suggestionNo}. Use ${code(`${prefix}suggest publication ${post.consumer.suggestionNo}`)}`,
                )
                return
            }
            // A YouTube alert is reconciled like any post, and NeonFlux forgets it on its own 30 days after it was posted
            if (post.consumer?.type === "youtube" && command.type === "forget") {
                yield* reply(
                    `Post #${post.postNo} is a YouTube alert. NeonFlux forgets it on its own 30 days after the video's notification`,
                )
                return
            }
            if (post.consumer?.type === "twitch" && command.type === "forget") {
                yield* reply(
                    `Post #${post.postNo} is a Twitch alert. NeonFlux forgets it on its own 30 days after the stream's notification`,
                )
                return
            }
            if (post.consumer?.type === "feed" && command.type === "forget") {
                yield* reply(
                    `Post #${post.postNo} is a feed post. NeonFlux forgets it on its own 30 days after it was found`,
                )
                return
            }
            if (post.consumer?.type === "giveaway" && command.type === "forget") {
                yield* reply(
                    `Post #${post.postNo} is the card of giveaway #${post.consumer.giveawayNo}. NeonFlux forgets it on its own 90 days after the giveaway ended`,
                )
                return
            }
            if (post.consumer?.type === "board" && command.type === "forget") {
                yield* reply(
                    `Post #${post.postNo} is a board post. NeonFlux forgets it on its own when it ends or its board is removed`,
                )
                return
            }
            const schedule =
                post.consumer?.type === "schedule" ? yield* scheduleName(post.consumer.scheduleNo) : undefined
            const event = post.consumer?.type === "event" ? yield* eventName(post.consumer.eventNo) : undefined
            if (
                post.consumer &&
                post.consumer.type !== "youtube" &&
                post.consumer.type !== "twitch" &&
                post.consumer.type !== "feed" &&
                post.consumer.type !== "board" &&
                post.consumer.type !== "giveaway"
            ) {
                yield* reply(
                    post.consumer.type === "schedule"
                        ? `Post #${post.postNo} belongs to schedule ${schedule}. Use ${code(`${prefix}publish schedule ${command.type} ${schedule}${command.type === "reconcile" ? ` ${post.postNo}` : ""}`)}${command.type === "forget" ? " once its posts are finished" : ""}`
                        : post.consumer.type === "milestone"
                          ? `Post #${post.postNo} is a ${post.consumer.kind} celebration. Use ${code(`!milestone${serverOption(config)} ${command.type} ${post.consumer.kind} ${post.postNo}${command.type === "forget" ? " confirm" : ""}`)} in a DM with NeonFlux`
                          : `Post #${post.postNo} belongs to ${event ? `event ${event}` : "an event"}. Use ${code(`${prefix}event ${command.type} ${event ?? "<name>"}${command.type === "reconcile" ? ` ${post.postNo}` : ""}`)}${command.type === "forget" ? " once its posts are finished" : ""}`,
                )
                return
            }
            if (command.type === "forget")
                result = yield* manage({ type: "forget", postNo: post.postNo, expectedGeneration: post.generation })
            else {
                if (!post.messageId) {
                    yield* reply(
                        `${unknownMessage(post)}${post.consumer ? "" : `. If you find it in ${format.channelMention(post.channelId)}, run ${resolve(post.postNo)}`}`,
                    )
                    return
                }
                const fresh = yield* readPublishingAuthority(
                    client,
                    config.serverId,
                    actor.userId,
                    post.channelId,
                    false,
                    true,
                    false,
                    post.attempt.threadId ? "post" : false,
                )
                const native = yield* client.messages.fetch(
                    { channelId: post.channelId, id: post.messageId },
                    { timeoutMs: 5000 },
                )
                yield* verifyPublishingMessage(native, {
                    serverId: config.serverId,
                    channelId: post.channelId,
                    messageId: post.messageId,
                    botId: fresh.botId,
                    verifiedChannel: fresh.channel!,
                })
                if (fresh.botId !== post.botId)
                    return yield* Effect.fail(new PublishingHandlingError({ stage: "identity" }))
                const content = publishingMessageContent(native)
                if (!content) return yield* Effect.fail(new PublishingHandlingError({ stage: "snapshot" }))
                const recorded = yield* store.reconcile({
                    serverId: config.serverId,
                    actor: moderationActor(fresh),
                    messageId: message.id,
                    createdAt,
                    postNo: post.postNo,
                    attemptId: post.attempt.attemptId,
                    expectedGeneration: post.generation,
                    observation: {
                        originServerId: config.serverId,
                        observedAt: yield* Clock.currentTimeMillis,
                        messageId: native.id,
                        channelId: native.channelId,
                        botId: native.author.id,
                        content,
                    },
                })
                yield* reply(checkedPost(recorded.post, `Post #${post.postNo}`))
                return
            }
        } else {
            const found = yield* query({ type: "draft-show", kind: command.kind, name: command.name })
            if (found.type !== "draft") return yield* Effect.fail(new PublishingHandlingError({ stage: "identity" }))
            expectedDraft = found.draft
            const base = { kind: command.kind, name: command.name, expectedRevision: found.draft.revision }
            if (command.type === "edit") {
                const tracked = yield* query({ type: "post-show", postNo: command.postNo })
                if (tracked.type !== "post")
                    return yield* Effect.fail(new PublishingHandlingError({ stage: "identity" }))
                if (tracked.post.consumer?.type === "suggestion-card") {
                    yield* reply(
                        `Post #${tracked.post.postNo} is the card of suggestion #${tracked.post.consumer.suggestionNo}, which changes with the suggestion`,
                    )
                    return
                }
                if (tracked.post.consumer?.type === "youtube") {
                    yield* reply(`Post #${tracked.post.postNo} is a YouTube alert, which NeonFlux does not edit`)
                    return
                }
                if (tracked.post.consumer?.type === "twitch") {
                    yield* reply(`Post #${tracked.post.postNo} is a Twitch alert, which NeonFlux does not edit`)
                    return
                }
                if (tracked.post.consumer?.type === "feed") {
                    yield* reply(`Post #${tracked.post.postNo} is a feed post, which NeonFlux does not edit`)
                    return
                }
                if (tracked.post.consumer?.type === "giveaway") {
                    yield* reply(
                        `Post #${tracked.post.postNo} is the card of a giveaway, which NeonFlux keeps up to date itself`,
                    )
                    return
                }
                if (tracked.post.consumer?.type === "board") {
                    yield* reply(`Post #${tracked.post.postNo} is a board post, which NeonFlux keeps up to date itself`)
                    return
                }
                const schedule =
                    tracked.post.consumer?.type === "schedule"
                        ? yield* scheduleName(tracked.post.consumer.scheduleNo)
                        : undefined
                const event =
                    tracked.post.consumer?.type === "event"
                        ? yield* eventName(tracked.post.consumer.eventNo)
                        : undefined
                if (tracked.post.consumer) {
                    yield* reply(
                        tracked.post.consumer.type === "schedule"
                            ? `Post #${tracked.post.postNo} belongs to schedule ${schedule}. Change its later posts with ${code(`${prefix}publish schedule update ${schedule} content …`)}`
                            : tracked.post.consumer.type === "milestone"
                              ? `Post #${tracked.post.postNo} is a ${tracked.post.consumer.kind} celebration. Change later ones with ${code(`${prefix}milestone configure`)}`
                              : `Post #${tracked.post.postNo} belongs to ${event ? `event ${event}` : "an event"}. Change the event with ${code(`${prefix}event`)}, and its card follows`,
                    )
                    return
                }
                const fresh = yield* readDestination(tracked.post.channelId, !!found.draft.content.embed)
                result = yield* manage({
                    ...base,
                    type: "edit",
                    postNo: command.postNo,
                    expectedGeneration: tracked.post.generation,
                    context: {
                        originServerId: fresh.guild.id,
                        botId: fresh.botId,
                        channelId: tracked.post.channelId,
                        botAuthorized: fresh.botPermissionAuthorized,
                        actorAuthorized: fresh.nativePermissionAuthorized,
                    },
                })
            } else if (command.operation === "send") {
                const fresh = yield* readDestination(command.channelId!, !!found.draft.content.embed)
                result = yield* manage({
                    ...base,
                    type: "send",
                    channelId: command.channelId!,
                    context: {
                        originServerId: fresh.guild.id,
                        botId: fresh.botId,
                        channelId: command.channelId!,
                        botAuthorized: fresh.botPermissionAuthorized,
                        actorAuthorized: fresh.nativePermissionAuthorized,
                    },
                })
            } else if (command.operation === "clone")
                result = yield* manage({
                    ...base,
                    type: "draft-clone",
                    toKind: command.toKind!,
                    toName: command.toName!,
                })
            else if (command.operation === "update")
                result = yield* manage({ ...base, type: "draft-update", edit: command.edit! })
            else result = yield* manage({ ...base, type: command.operation === "delete" ? "draft-delete" : "preview" })
        }
        if (result.duplicate) return
        if (result.type === "post") {
            if (
                !expectedDraft ||
                !equalPublishingContent(result.grant.content, expectedDraft.content) ||
                !equalPublishingContent(
                    result.grant.canonicalContent,
                    canonicalPublishingContent(expectedDraft.content),
                )
            )
                return yield* Effect.fail(new PublishingHandlingError({ stage: "grant" }))
            const outcome = yield* performPublishingGrant(store, config.serverId, actor.userId, client, result.grant)
            const postNo = result.post.postNo
            yield* reply(
                grantOutcome(
                    outcome,
                    `Post #${postNo}`,
                    result.grant,
                    outcome.messageId ? code(`${prefix}publish reconcile ${postNo}`) : resolve(postNo),
                    code(`${prefix}publish status ${postNo}`),
                ),
            )
        } else if (result.type === "preview") {
            yield* readDestination(message.channelId, !!result.draft.content.embed)
            yield* reply(`Preview of ${result.draft.kind} ${result.draft.name}:`)
            yield* context.reply(inputContent(result.draft.content))
        } else if (result.type === "draft")
            yield* reply(
                `${result.draft.kind === "template" ? "Template" : "Draft"} ${result.draft.name} saved. Preview it with ${code(`${prefix}publish ${result.draft.kind === "template" ? "template " : ""}preview ${result.draft.name}`)}`,
            )
        else if (result.type === "deleted")
            yield* reply(
                `${result.kind === "template" ? "Template" : "Draft"} ${result.name} deleted. Posted messages stay`,
            )
        else if (result.type === "forgotten") yield* reply(`Post #${result.postNo} forgotten. Its message stays`)
        else if (result.type === "resolved")
            yield* reply(
                `Post #${result.post.postNo} is now recorded as ${result.post.outcome === "sent" ? `posted in ${format.channelMention(result.post.channelId)}` : "not posted"}. Nothing was sent or edited`,
            )
    }).pipe(
        Effect.catch((error) =>
            Effect.gen(function* () {
                if (error instanceof PublishingStoreError) return yield* reply(publishingErrorMessage(error))
                if (error instanceof PublishingPermissionError && error.stage === "administrator")
                    return yield* reply("Only the server owner or an Administrator can publish messages in chat")
                const fix = destination
                    ? yield* channelFix(
                          context.client,
                          config.serverId,
                          context.message.author.id,
                          destination.channelId,
                          {
                              permissions:
                                  Permissions.ViewChannel |
                                  Permissions.SendMessages |
                                  (destination.hasEmbed ? Permissions.EmbedLinks : 0n),
                              member: "actor",
                          },
                      )
                    : undefined
                yield* reply(
                    fix ??
                        "NeonFlux could not check your access, the channel or the post. Check the draft or post before you try again",
                )
            }),
        ),
    )
}
