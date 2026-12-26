import { TWITCH_WORK_BATCH, type TwitchDelivery } from "@neonflux/contracts/twitch"
import type { Client } from "@neontechspace/fluxerly/effect"
import { Data, Effect } from "effect"
import { processAlert, readAlertDestination, startAlertWorker, type Alerts } from "./follow-alerts.ts"
import type { PublishingStore } from "./publishing-store.ts"
import type { TwitchStore } from "./twitch-store.ts"
export {
    alertChannel as twitchAlertChannel,
    alertPermissions as twitchPostPermissions,
    alertProblemText as twitchProblemText,
} from "./follow-alerts.ts"

export class TwitchHandlingError extends Data.TaggedError("TwitchHandlingError")<{
    readonly stage: "destination" | "response" | "grant"
}> {}
const failed = (stage: TwitchHandlingError["stage"]) => new TwitchHandlingError({ stage })
export const readTwitchDestination = (client: Client, serverId: string, channelId: string) =>
    readAlertDestination(client, serverId, channelId, failed)

const alertsOf = (store: TwitchStore, serverId: string): Alerts<TwitchDelivery> => ({
    what: "Twitch alerts",
    batch: TWITCH_WORK_BATCH,
    failed,
    list: () => store.work({ serverId, operation: { type: "list" } }),
    block: ({ twitchChannelId, channelId }, reason) =>
        store.work({ serverId, operation: { type: "blocked", twitchChannelId, channelId, reason } }).pipe(
            Effect.map((result) => ({
                note:
                    result.type === "progress" && result.recorded
                        ? {
                              of: `for ${result.title ?? `this channel (\`${twitchChannelId}\`)`}`,
                              again: `!twitch add ${result.title ?? twitchChannelId} #channel`,
                          }
                        : undefined,
            })),
        ),
    reserve: ({ twitchChannelId, streamId }, context) =>
        store.work({ serverId, operation: { type: "reserve", twitchChannelId, streamId, context } }),
    defer: ({ twitchChannelId, streamId }) =>
        store.work({ serverId, operation: { type: "defer", twitchChannelId, streamId } }),
    grants: ({ consumer, action }, { twitchChannelId, streamId }) =>
        action === "send" &&
        consumer?.type === "twitch" &&
        consumer.twitchChannelId === twitchChannelId &&
        consumer.streamId === streamId,
})
export const processTwitchDelivery = (
    store: TwitchStore,
    publishing: PublishingStore,
    serverId: string,
    client: Client,
    delivery: TwitchDelivery,
) => processAlert(alertsOf(store, serverId), publishing, serverId, client, delivery)
export const startTwitchWorker = (store: TwitchStore, publishing: PublishingStore, serverId: string, client: Client) =>
    startAlertWorker(alertsOf(store, serverId), publishing, serverId, client)
