import assert from "node:assert/strict"
import test from "node:test"
import { ChannelType, Permissions } from "@neontechspace/fluxerly/effect"
import { createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect } from "effect"
import { processDashboardCatalogPass } from "../src/dashboard-catalog.ts"
import type { DashboardCatalogAnswer, DashboardCatalogStore } from "../src/dashboard-catalog-store.ts"

const OWNER_ID = "10"
const MANAGER_ID = "11"
const MEMBER_ID = "12"
const GONE_ID = "13"

test("Bot catalog pass returns forum and media channels, keeps ManageThreads bits, filters hidden channels per manager and batches guild reads", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({})
                const f = bot.fixtures
                const SERVER_ID = f.ids.guild
                const guildReads = bot.rest.respond(`GET /guilds/${SERVER_ID}`, {
                    body: f.guild({ id: SERVER_ID, name: "Neon Community", owner_id: OWNER_ID }),
                })
                const roleReads = bot.rest.respond(`GET /guilds/${SERVER_ID}/roles`, {
                    body: [
                        f.role({
                            id: SERVER_ID,
                            name: "@everyone",
                            position: 0,
                            permissions: String(Permissions.ViewChannel),
                        }),
                        f.role({
                            id: "50",
                            name: "Manager",
                            position: 2,
                            managed: true,
                            hoist: true,
                            hoist_position: 1,
                            permissions: String(Permissions.ManageGuild | Permissions.ManageThreads),
                        }),
                    ],
                })
                const channelReads = bot.rest.respond(`GET /guilds/${SERVER_ID}/channels`, {
                    body: [
                        f.channel({
                            id: "100",
                            guild_id: SERVER_ID,
                            type: ChannelType.Category,
                            name: "Support",
                            position: 0,
                        }),
                        f.channel({
                            id: "101",
                            guild_id: SERVER_ID,
                            type: ChannelType.Forum,
                            name: "help-forum",
                            parent_id: "100",
                            position: 1,
                        }),
                        f.channel({
                            id: "102",
                            guild_id: SERVER_ID,
                            type: ChannelType.Media,
                            name: "gallery",
                            parent_id: "100",
                            position: 2,
                        }),
                        f.channel({
                            id: "103",
                            guild_id: SERVER_ID,
                            type: ChannelType.Text,
                            name: "owner-only",
                            position: 3,
                            permission_overwrites: [
                                { id: SERVER_ID, type: 0, allow: "0", deny: String(Permissions.ViewChannel) },
                            ],
                        }),
                        f.thread({
                            id: "104",
                            guild_id: SERVER_ID,
                            type: ChannelType.PublicThread,
                            name: "thread-ignored",
                            parent_id: "101",
                        }),
                    ],
                })
                bot.rest.respond(`GET /guilds/${SERVER_ID}/members/${OWNER_ID}`, {
                    body: f.member({ user: f.user({ id: OWNER_ID }), roles: [] }),
                })
                bot.rest.respond(`GET /guilds/${SERVER_ID}/members/${MANAGER_ID}`, {
                    body: f.member({ user: f.user({ id: MANAGER_ID }), roles: ["50"] }),
                })
                bot.rest.respond(`GET /guilds/${SERVER_ID}/members/${MEMBER_ID}`, {
                    body: f.member({ user: f.user({ id: MEMBER_ID }), roles: [] }),
                })
                bot.rest.respond(`GET /guilds/${SERVER_ID}/members/${GONE_ID}`, {
                    status: 404,
                    body: { code: "UNKNOWN_MEMBER", message: "Unknown Member" },
                })

                const answers = new Map<string, DashboardCatalogAnswer>()
                const store: DashboardCatalogStore = {
                    ready: () =>
                        Effect.succeed({
                            jobs: [
                                { userId: OWNER_ID, requestedAt: 1000 },
                                { userId: MANAGER_ID, requestedAt: 1001 },
                                { userId: MEMBER_ID, requestedAt: 1002 },
                                { userId: GONE_ID, requestedAt: 1003 },
                            ],
                        }),
                    answer: (_serverId, userId, _requestedAt, answer) =>
                        Effect.sync(() => {
                            answers.set(userId, answer)
                            return { recorded: true }
                        }),
                }

                yield* processDashboardCatalogPass(store, SERVER_ID, bot.client)

                // Guild, roles and channels are fetched once for the entire batch of 4 manager jobs
                assert.equal(guildReads.requests().length, 1)
                assert.equal(roleReads.requests().length, 1)
                assert.equal(channelReads.requests().length, 1)

                // Owner sees forum, media, category, and owner-only channel, never threads
                const ownerAnswer = answers.get(OWNER_ID)
                assert.equal(ownerAnswer?.ok, true)
                if (ownerAnswer?.ok) {
                    assert.equal(ownerAnswer.snapshot.serverName, "Neon Community")
                    assert.equal(ownerAnswer.snapshot.ownerId, OWNER_ID)
                    assert.deepEqual(
                        ownerAnswer.snapshot.channels.map((channel) => [
                            channel.id,
                            channel.type,
                            channel.parentId ?? null,
                        ]),
                        [
                            ["100", ChannelType.Category, null],
                            ["101", ChannelType.Forum, "100"],
                            ["102", ChannelType.Media, "100"],
                            ["103", ChannelType.Text, null],
                        ],
                    )
                    const modRole = ownerAnswer.snapshot.roles.find((role) => role.id === "50")
                    assert.equal(modRole?.managed, true)
                    assert.equal(modRole?.hoist, true)
                    assert.equal(modRole?.hoistPosition, 1)
                    assert.equal(
                        (BigInt(modRole?.permissions ?? "0") & Permissions.ManageThreads) === Permissions.ManageThreads,
                        true,
                    )
                }

                // Manager sees forum and media channels, not the hidden owner-only text channel
                const managerAnswer = answers.get(MANAGER_ID)
                assert.equal(managerAnswer?.ok, true)
                if (managerAnswer?.ok) {
                    assert.deepEqual(
                        managerAnswer.snapshot.channels.map((channel) => channel.id),
                        ["100", "101", "102"],
                    )
                }

                // Member without ManageGuild and departed member both receive failure: "access"
                assert.deepEqual(answers.get(MEMBER_ID), { ok: false, failure: "access" })
                assert.deepEqual(answers.get(GONE_ID), { ok: false, failure: "access" })
            }),
        ),
    )
})
