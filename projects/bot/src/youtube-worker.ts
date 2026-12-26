import { YOUTUBE_WORK_BATCH, type YoutubeDelivery } from "@neonflux/contracts/youtube"
import type { Client } from "@neontechspace/fluxerly/effect"
import { Data, Effect } from "effect"
import { processAlert, readAlertDestination, startAlertWorker, type Alerts } from "./follow-alerts.ts"
import type { PublishingStore } from "./publishing-store.ts"
import type { YoutubeStore } from "./youtube-store.ts"

export class YoutubeHandlingError extends Data.TaggedError("YoutubeHandlingError")<{
    readonly stage: "destination" | "response" | "grant"
}> {}
const failed = (stage: YoutubeHandlingError["stage"]) => new YoutubeHandlingError({ stage })
export const readYoutubeDestination = (client: Client, serverId: string, channelId: string) =>
    readAlertDestination(client, serverId, channelId, failed)

const alertsOf = (store: YoutubeStore, serverId: string): Alerts<YoutubeDelivery> => ({
    what: "YouTube alerts",
    batch: YOUTUBE_WORK_BATCH,
    failed,
    list: () => store.work({ serverId, operation: { type: "list" } }),
    block: ({ youtubeChannelId, channelId }, reason) =>
        store.work({ serverId, operation: { type: "blocked", youtubeChannelId, channelId, reason } }).pipe(
            Effect.map((result) => ({
                note:
                    result.type === "progress" && result.recorded
                        ? {
                              of: `for ${result.title ?? `this channel (\`${youtubeChannelId}\`)`}`,
                              again: `!youtube add ${result.title ?? youtubeChannelId} #channel`,
                          }
                        : undefined,
            })),
        ),
    reserve: ({ youtubeChannelId, videoId }, context) =>
        store.work({ serverId, operation: { type: "reserve", youtubeChannelId, videoId, context } }),
    defer: ({ youtubeChannelId, videoId }) =>
        store.work({ serverId, operation: { type: "defer", youtubeChannelId, videoId } }),
    grants: ({ consumer, action }, { youtubeChannelId, videoId }) =>
        action === "send" &&
        consumer?.type === "youtube" &&
        consumer.youtubeChannelId === youtubeChannelId &&
        consumer.videoId === videoId,
})
export const processYoutubeDelivery = (
    store: YoutubeStore,
    publishing: PublishingStore,
    serverId: string,
    client: Client,
    delivery: YoutubeDelivery,
) => processAlert(alertsOf(store, serverId), publishing, serverId, client, delivery)
export const startYoutubeWorker = (
    store: YoutubeStore,
    publishing: PublishingStore,
    serverId: string,
    client: Client,
) => startAlertWorker(alertsOf(store, serverId), publishing, serverId, client)
