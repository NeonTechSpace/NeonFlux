import { Effect, Redacted } from "effect"
import { createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { makeFunctionReference } from "convex/server"
import { createPublishingStore } from "../src/publishing-store.ts"
import { processDashboardMessagesPass } from "../src/dashboard-messages.ts"
import { platform, token } from "./moderation-fixture.ts"

// The browser and the worker share the same in-process Convex database. Only the
// external transports are replaced. A second pass models restarting the worker.
export async function replayDelivery(visit, uncertain = false) {
    return Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-browser-test-token" })
                const f = bot.fixtures
                const remote = platform(bot)
                remote.replies.remove()
                const delivered = bot.rest.respond("POST /channels/:id/messages", (request) => ({
                    body: f.message({
                        id: f.nextId(),
                        channel_id: f.ids.channel,
                        author: f.botUser(),
                        content: uncertain ? "Unexpected delivery snapshot" : request.body.content,
                    }),
                }))
                const secret = "synthetic-dashboard-browser-service-secret"
                const serverId = f.ids.guild
                const run = async (backend) => {
                    const call = (kind) => (name, args) => backend[kind](makeFunctionReference(name), args)
                    const config = {
                        serverId,
                        token,
                        backend: {
                            url: "https://synthetic.convex.cloud",
                            secret: Redacted.make(secret),
                            client: { query: call("query"), mutation: call("mutation") },
                        },
                    }
                    const pass = () =>
                        Effect.runPromise(
                            processDashboardMessagesPass(config, bot.client, createPublishingStore(config.backend)),
                        )
                    await pass()
                    await pass()
                    return delivered.requests().length
                }
                yield* Effect.promise(() =>
                    visit({ serverId, secret, userId: f.ids.user, channelId: f.ids.channel, run }),
                )
            }),
        ),
    )
}
