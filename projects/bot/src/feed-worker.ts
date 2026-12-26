import { feedGameName, FEED_WORK_BATCH, isGameStore, type FeedDelivery } from "@neonflux/contracts/feeds"
import type { Client } from "@neontechspace/fluxerly/effect"
import { Data, Effect } from "effect"
import type { FeedStore } from "./feed-store.ts"
import { processAlert, startAlertWorker, type Alerts } from "./follow-alerts.ts"
import type { PublishingStore } from "./publishing-store.ts"

export class FeedHandlingError extends Data.TaggedError("FeedHandlingError")<{
    readonly stage: "destination" | "response" | "grant"
}> {}

// Alerts and feed posts have the same destinations and need the same permissions. A card of a free game changes when its offer does, so
// it is edited and needs a channel that is no forum
const postsOf = (store: FeedStore, serverId: string): Alerts<FeedDelivery> => ({
    what: "Feed posts",
    batch: FEED_WORK_BATCH,
    failed: (stage) => new FeedHandlingError({ stage }),
    list: () => store.work({ serverId, operation: { type: "list" } }),
    unfit: ({ provider }, { forum }) => isGameStore(provider) && forum,
    block: ({ provider, accountId, channelId }, reason) =>
        store.work({ serverId, operation: { type: "blocked", provider, accountId, channelId, reason } }).pipe(
            Effect.map((result) => {
                if (result.type !== "progress" || !result.recorded) return { note: undefined }
                const region = accountId.slice(-2).toUpperCase()
                return {
                    note: isGameStore(provider)
                        ? {
                              of: `with ${feedGameName(provider, accountId)}`,
                              again: `!feed add ${provider} ${region} #channel`,
                          }
                        : {
                              of: `of ${result.name ?? "a followed account"}`,
                              again: `!feed add ${provider} ${result.name ?? "<handle>"} #channel`,
                          },
                }
            }),
        ),
    reserve: ({ provider, accountId, itemId }, context) =>
        store.work({ serverId, operation: { type: "reserve", provider, accountId, itemId, context } }),
    defer: ({ provider, accountId, itemId }) =>
        store.work({ serverId, operation: { type: "defer", provider, accountId, itemId } }),
    grants: ({ consumer, action }, { provider, accountId, itemId }) =>
        consumer?.type === "feed" &&
        consumer.provider === provider &&
        consumer.accountId === accountId &&
        consumer.itemId === itemId &&
        (action === "send" || isGameStore(provider)),
    settled: ({ provider, accountId, itemId }, attempt) =>
        "missing" in attempt && attempt.missing
            ? store.work({ serverId, operation: { type: "gone", provider, accountId, itemId } })
            : Effect.void,
})

export const processFeedDelivery = (
    store: FeedStore,
    publishing: PublishingStore,
    serverId: string,
    client: Client,
    delivery: FeedDelivery,
) => processAlert(postsOf(store, serverId), publishing, serverId, client, delivery)
export const startFeedWorker = (store: FeedStore, publishing: PublishingStore, serverId: string, client: Client) =>
    startAlertWorker(postsOf(store, serverId), publishing, serverId, client)
