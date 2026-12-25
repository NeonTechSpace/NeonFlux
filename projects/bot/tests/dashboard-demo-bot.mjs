import { Effect, Redacted } from "effect"
import { createTestBot, createTestWorld } from "@neontechspace/fluxerly/effect/testing"
import { makeFunctionReference } from "convex/server"
import { startDashboardRolesWorker } from "../src/dashboard-roles.ts"
import { createPublishingStore } from "../src/publishing-store.ts"
import { createPrivateDataStore } from "../src/private-data.ts"
import { createProfileStore } from "../src/profile-store.ts"
import { createShowcaseStore } from "../src/showcase-store.ts"
import { processPrivateAccessPass } from "../src/private-data.ts"
import { processProfilePass } from "../src/profile-worker.ts"
import { createRolePickerStore } from "../src/rolepicker-store.ts"
import { processRolePickerPass } from "../src/rolepicker-worker.ts"
import { createRolesStore } from "../src/roles-store.ts"
import { processShowcasePass } from "../src/showcase-worker.ts"
import { createStructureStore } from "../src/structure-store.ts"
import { processStructurePass } from "../src/structure.ts"

const ADMINISTRATOR = 8n
/** Applies what a demo dashboard saves, as the running bot would, in a simulated server without a network */
export function simulateBot({ backend, serverId, userId, catalog, secret }) {
    return Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const world = createTestWorld({
                    guild: { id: serverId, name: "Neon Harbor", owner_id: userId },
                    botPermissions: ADMINISTRATOR,
                    botPosition: 40,
                    personas: { owner: { user: { id: userId, username: "Luna" } } },
                    roles: catalog.roles.map(({ id, name, position }) => ({ id, name, position, permissions: "0" })),
                    channels: catalog.channels.map(({ id, name, type, parentId }, position) => ({
                        id,
                        name,
                        type,
                        position,
                        parent_id: parentId ?? null,
                    })),
                })
                const bot = yield* createTestBot({ token: "synthetic-dashboard-demo-token", world })
                // The simulated server does not know how to sort channels, so the moves are made here
                bot.rest.respond(`PATCH /guilds/${serverId}/channels`, ({ body }) => {
                    const order = [...world.channels.values()].sort((a, b) => a.position - b.position)
                    for (const move of body) {
                        const from = order.findIndex(({ id }) => id === move.id)
                        if (from < 0) continue
                        const [channel] = order.splice(from, 1)
                        const after = order.findIndex(({ id }) => id === (move.preceding_sibling_id ?? move.parent_id))
                        order.splice(after + 1, 0, { ...channel, parent_id: move.parent_id ?? null })
                    }
                    order.forEach((channel, position) => world.channels.set(channel.id, { ...channel, position }))
                    return { status: 204 }
                })
                const call = (kind) => (name, args) => backend[kind](makeFunctionReference(name), args)
                const config = {
                    serverId,
                    token: Redacted.make("synthetic-dashboard-demo-token"),
                    backend: {
                        url: "https://synthetic.convex.cloud",
                        secret: Redacted.make(secret),
                        client: { query: call("query"), mutation: call("mutation") },
                    },
                }
                const publishing = createPublishingStore(config.backend)
                const worker = yield* startDashboardRolesWorker(
                    config,
                    bot.client,
                    undefined,
                    publishing,
                    processRolePickerPass(
                        createRolePickerStore(config.backend),
                        createRolesStore(config.backend),
                        serverId,
                        bot.client,
                    ),
                    undefined,
                    processPrivateAccessPass(createPrivateDataStore(config.backend), serverId, bot.client),
                    undefined,
                    processShowcasePass(createShowcaseStore(config.backend), publishing, serverId, bot.client),
                    processProfilePass(createProfileStore(config.backend), serverId, bot.client),
                    processStructurePass(createStructureStore(config.backend), serverId, bot.client),
                )
                for (;;) {
                    yield* worker.notify()
                    yield* Effect.sleep("600 millis")
                }
            }),
        ),
    )
}
