import type { PublishingGrant } from "@neonflux/contracts/publishing-base"
import type { TwitchDeliveryContext, TwitchProblem } from "@neonflux/contracts/twitch"
import { ChannelType, format, Permissions, type Client } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Effect } from "effect"
import { warnFailure } from "./contained.ts"
import { replyPrefix, withPrefix } from "./general-settings.ts"
import { code } from "./reply-style.ts"
import { postServerNote } from "./install-note.ts"
import { performPublishingGrant } from "./publishing.ts"
import type { PublishingStore } from "./publishing-store.ts"
import { readAuthenticatedBotId, readSafetyAuthority, SafetyPermissionError } from "./safety-permissions.ts"
import { startSignalledWorker } from "./signalled-worker.ts"

// What Twitch alerts, YouTube alerts and feed posts share: the channel they go to, one delivery and the worker that takes the due ones

/** Alerts go to text, announcement and forum channels. In a forum each alert becomes its own post */
export const alertChannel = (channel: { type: unknown } | undefined) =>
    channel?.type === ChannelType.Text ||
    channel?.type === ChannelType.Announcement ||
    channel?.type === ChannelType.Forum
export const alertPermissions = Permissions.ViewChannel | Permissions.SendMessages | Permissions.EmbedLinks
/** What stopped alerts in a channel, and its fix. Fluxer answers for a channel hidden from NeonFlux as for one that is gone */
export const alertProblemText = (problem: TwitchProblem, channelId: string) =>
    problem === "channel"
        ? `${format.channelMention(channelId)} is gone, hidden from NeonFlux or cannot hold alerts. If it still exists, give NeonFlux View channel there, otherwise choose a text, announcement or forum channel`
        : `NeonFlux lacks View channel, Send messages or Embed links in ${format.channelMention(channelId)}. Grant them`
/** The same in a few words, for a list with one line per follow */
export const alertProblemState = (problem: TwitchProblem | undefined) =>
    problem === "permission" ? "missing permission" : "channel gone or hidden"

type Stage = "destination" | "response" | "grant"
/**
 * The bot's fresh read of an alert's destination, acting as itself. A missing channel or a missing permission is a problem NeonFlux
 * reports, while any other failed read, or the bot's own timeout, is retried later
 */
export function readAlertDestination(
    client: Client,
    serverId: string,
    channelId: string,
    failed: (stage: Stage) => Error,
) {
    return Effect.gen(function* () {
        const botId = yield* readAuthenticatedBotId(client)
        const read = yield* readSafetyAuthority(client, serverId, botId, {
            channelId,
            permission: alertPermissions,
        }).pipe(
            Effect.map((authority) => ({ authority })),
            Effect.catch((error) =>
                error instanceof SafetyPermissionError &&
                (error.stage === "channel" ||
                    (error.operation === "channel" && (error.notFound || error.status === 403)))
                    ? Effect.succeed({ problem: error.status === 403 ? ("permission" as const) : ("channel" as const) })
                    : Effect.fail(error),
            ),
        )
        if ("problem" in read) return { problem: read.problem }
        const { authority } = read
        if (!alertChannel(authority.channel)) return { problem: "channel" as const }
        if (!authority.botPermissionAuthorized) return { problem: "permission" as const }
        const observedAt = yield* Clock.currentTimeMillis,
            timeout = authority.bot.communicationDisabledUntil
        if (timeout === undefined || (timeout !== null && !(Date.parse(timeout) <= observedAt)))
            return yield* Effect.fail(failed("destination"))
        const context: TwitchDeliveryContext = {
            originServerId: authority.guild.id,
            observedAt,
            channelId,
            botId: authority.botId,
            botAuthorized: true,
        }
        return { context, forum: authority.channel?.type === ChannelType.Forum }
    })
}

type Reserved = { type: "reserved"; grant: PublishingGrant } | { type: "skipped" } | { type: string }
/** What differs between the kinds of alerts */
export interface Alerts<Delivery extends { readonly channelId: string }> {
    /** What a server calls them, such as Twitch alerts */
    readonly what: string
    /** How many due ones the backend lists at most */
    readonly batch: number
    readonly failed: (stage: Stage) => Error
    readonly list: () => Effect.Effect<{ type: string; deliveries?: readonly Delivery[] }, unknown>
    /** Turns the follow off for a problem with its channel. note is the staff note once it changed */
    readonly block: (
        delivery: Delivery,
        reason: TwitchProblem,
    ) => Effect.Effect<{ note: { of: string; again: string } | undefined }, unknown>
    readonly reserve: (delivery: Delivery, context: TwitchDeliveryContext) => Effect.Effect<Reserved, unknown>
    readonly defer: (delivery: Delivery) => Effect.Effect<unknown, unknown>
    /** Whether a grant is for this delivery */
    readonly grants: (grant: PublishingGrant, delivery: Delivery) => boolean
    /** Whether a channel that holds alerts cannot hold this one, such as a forum for a card that changes later */
    readonly unfit?: (delivery: Delivery, destination: { forum: boolean }) => boolean
    /** What follows the attempt, such as for a card that was deleted */
    readonly settled?: (
        delivery: Delivery,
        result: Effect.Success<ReturnType<typeof performPublishingGrant>>,
    ) => Effect.Effect<unknown, unknown>
}

/** One alert: A missing channel or permission turns its follow off and tells the server's staff. Otherwise it goes through the publisher, never twice */
export function processAlert<Delivery extends { readonly channelId: string }>(
    alerts: Alerts<Delivery>,
    publishing: PublishingStore,
    serverId: string,
    client: Client,
    delivery: Delivery,
) {
    return Effect.gen(function* () {
        const { channelId } = delivery,
            read = readAlertDestination(client, serverId, channelId, alerts.failed),
            destination = yield* read,
            problem =
                "problem" in destination
                    ? destination.problem
                    : alerts.unfit?.(delivery, destination)
                      ? ("channel" as const)
                      : undefined
        if (problem || "problem" in destination) {
            const { note } = yield* alerts.block(delivery, problem ?? "channel")
            if (note)
                yield* postServerNote(client, serverId, {
                    title: `${alerts.what} stopped`,
                    description: `${alerts.what} ${note.of} are off`,
                    fields: [
                        ["What to do", alertProblemText(problem ?? "channel", channelId)],
                        ["Turn them back on", code(withPrefix(note.again, replyPrefix(serverId, serverId)))],
                    ],
                }).pipe(
                    Effect.catchCause((cause) =>
                        Cause.hasInterrupts(cause)
                            ? Effect.failCause(cause)
                            : warnFailure(`A note about stopped ${alerts.what} could not be posted`, cause),
                    ),
                )
            return
        }
        const result = yield* alerts.reserve(delivery, destination.context)
        if (result.type === "skipped") return
        if (!("grant" in result)) return yield* Effect.fail(alerts.failed("response"))
        const { grant } = result
        if (
            grant.actorId !== grant.botId ||
            grant.botId !== destination.context.botId ||
            grant.channelId !== channelId ||
            !alerts.grants(grant, delivery)
        )
            return yield* Effect.fail(alerts.failed("grant"))
        const attempt = yield* performPublishingGrant(publishing, serverId, grant.botId, client, grant, () =>
            read.pipe(
                Effect.flatMap((again) =>
                    "context" in again && again.context
                        ? Effect.succeed(again.context)
                        : Effect.fail(alerts.failed("destination")),
                ),
            ),
        )
        yield* alerts.settled?.(delivery, attempt) ?? Effect.void
    })
}

/** Pages of due alerts one pass handles at most */
const PAGES_PER_PASS = 5
export function startAlertWorker<Delivery extends { readonly channelId: string }>(
    alerts: Alerts<Delivery>,
    publishing: PublishingStore,
    serverId: string,
    client: Client,
) {
    return Effect.gen(function* () {
        // A failed alert waits a minute, so the next page holds other alerts
        const pass = Effect.gen(function* () {
            for (let page = 0; page < PAGES_PER_PASS; page++) {
                const { deliveries } = yield* alerts.list()
                if (!deliveries) return yield* Effect.fail(alerts.failed("response"))
                for (const delivery of deliveries)
                    yield* processAlert(alerts, publishing, serverId, client, delivery).pipe(
                        Effect.catchCause((cause) =>
                            Cause.hasInterrupts(cause)
                                ? Effect.failCause(cause)
                                : alerts.defer(delivery).pipe(Effect.catch(() => Effect.void)),
                        ),
                    )
                if (deliveries.length < alerts.batch) return
            }
        })
        const { wake } = yield* startSignalledWorker(
            pass,
            Effect.logWarning(`${alerts.what} could not be checked. They stay due for the next check`),
        )
        // The work dispatcher wakes this worker once alerts are due
        return { notify: () => wake }
    })
}
