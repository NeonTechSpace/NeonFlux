import assert from "node:assert/strict"
import test from "node:test"
import { Permissions } from "@neontechspace/fluxerly/effect"
import { createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Clock, Effect, Redacted } from "effect"
import type { DashboardMetadataJob, DashboardMetadataExecuteRequest } from "@neonflux/contracts/dashboard"
import type { MetadataLogsSettings } from "@neonflux/contracts/metadata-logs"
import { processDashboardMetadataPass } from "../src/dashboard-metadata.ts"
import { metadataRechecks } from "../src/metadata-log-events.ts"
import { metadataLogCategories } from "../src/metadata-log-command.ts"
import { mockBackend } from "./backend-fake.ts"
import { platform, token } from "./moderation-fixture.ts"

test("Dashboard metadata uses actual Manage community authority separately from its real destination owner", async (t) => {
    for (const scenario of ["enabled", "disabled", "revoked", "missing-embed", "refused", "malformed-account"] as const)
        await t.test(scenario, async (st) => {
            await Effect.runPromise(
                Effect.scoped(
                    Effect.gen(function* () {
                        const bot = yield* createTestBot({ token: Redacted.value(token) }),
                            f = bot.fixtures
                        const p = platform(bot, {
                            actorOwner: false,
                            actorPermissions:
                                scenario === "revoked"
                                    ? Permissions.ViewChannel
                                    : Permissions.ManageGuild | Permissions.ViewChannel | Permissions.SendMessages,
                            botPermissions:
                                Permissions.ViewChannel |
                                Permissions.SendMessages |
                                Permissions.EmbedLinks |
                                Permissions.ReadMessageHistory,
                            ...(scenario === "missing-embed" || scenario === "refused"
                                ? { channelDeny: Permissions.EmbedLinks }
                                : {}),
                        })
                        p.guildRoute.remove()
                        bot.rest.respond("GET /guilds/:id", { body: f.guild({ owner_id: p.targetId }) })
                        bot.rest.respond(`GET /users/${f.ids.user}`, {
                            body: {
                                ...f.user(),
                                bot: scenario === "malformed-account" ? null : undefined,
                                system: undefined,
                            },
                        })
                        bot.rest.respond(`GET /users/${p.targetId}`, {
                            body: f.user({ id: p.targetId, bot: undefined, system: undefined }),
                        })
                        const now = yield* Clock.currentTimeMillis
                        const job: DashboardMetadataJob = {
                            id: "synthetic_dashboard_metadata_job",
                            actorId: f.ids.user,
                            expectedConfigRevision: 0,
                            operation:
                                scenario === "disabled"
                                    ? {
                                          type: "event-route",
                                          eventType: "audit-entry:20",
                                          expectedRevision: 0,
                                          enabled: false,
                                      }
                                    : {
                                          type: "event-route",
                                          eventType: "audit-entry:20",
                                          expectedRevision: 0,
                                          enabled: true,
                                          channelId: f.ids.channel,
                                          ownerId: p.targetId,
                                      },
                            state: "queued",
                            createdAt: now,
                            expiresAt: now + 120000,
                        }
                        const settings: MetadataLogsSettings = {
                            enabled: false,
                            revision: 1,
                            configRevision: 1,
                            routes: metadataLogCategories.map((category) => ({
                                category,
                                revision: 1,
                                enabled: false,
                            })),
                            eventRoutes: [
                                {
                                    eventType: "audit-entry:20",
                                    revision: 1,
                                    enabled: scenario !== "disabled",
                                    ...(scenario !== "disabled"
                                        ? { channelId: f.ids.channel, ownerId: p.targetId }
                                        : {}),
                                },
                            ],
                            allChannels: false,
                            webhookPosts: false,
                            messageChannelIds: [],
                            excludedChannelIds: [],
                            retained: 0,
                            capacity: 10000,
                            retentionMs: 2592000000,
                            suppressed: 0,
                        }
                        const executions: DashboardMetadataExecuteRequest[] = [],
                            failures: unknown[] = []
                        mockBackend(st, (call) => {
                            if (call.path === "/dashboard-metadata/ready") return { jobs: [job] }
                            if (call.path === "/dashboard-metadata/fail") {
                                failures.push(call.body)
                                return null
                            }
                            assert.equal(call.path, "/dashboard-metadata/execute")
                            const request = call.body as DashboardMetadataExecuteRequest
                            executions.push(request)
                            if (request.recipientOwner) assert.equal(request.recipientOwner.actor.userId, p.targetId)
                            // The real backend answers a destination the bot cannot use with a plain 403
                            if (scenario === "refused")
                                return Response.json({ error: "Destination unavailable" }, { status: 403 })
                            const accepted =
                                request.managerAuthorized &&
                                (scenario === "disabled" || request.recipientOwner?.botAuthorized)
                            return {
                                job: { ...job, state: accepted ? "applied" : "failed" },
                                settings: accepted ? settings : null,
                            }
                        })
                        yield* processDashboardMetadataPass(
                            {
                                token,
                                serverId: f.ids.guild,
                                backend: {
                                    url: "https://synthetic.invalid",
                                    secret: Redacted.make("synthetic-dashboard-secret"),
                                },
                            },
                            bot.client,
                        )
                        if (scenario === "malformed-account") {
                            assert.equal(executions.length, 0)
                            assert.equal(failures.length, 1)
                            return
                        }
                        if (scenario === "refused") {
                            assert.equal(
                                (failures[0] as { reason?: string }).reason,
                                `Grant Embed links to the NeonFlux role and allow it in <#${f.ids.channel}>`,
                            )
                            return
                        }
                        assert.equal(executions.length, 1)
                        const proof = executions[0]!
                        assert.equal(proof.managerAuthorized, scenario !== "revoked")
                        assert.equal(proof.originServerId, f.ids.guild)
                        assert.equal(Object.hasOwn(proof, "context"), false)
                        if (scenario === "disabled") assert.equal(proof.recipientOwner, undefined)
                        else {
                            assert.equal(proof.recipientOwner!.actor.isOwner, true)
                            assert.deepEqual(
                                new Set(proof.recipientOwner!.actor.roleIds),
                                new Set([f.ids.guild, p.targetRole.id]),
                            )
                            assert.equal(proof.recipientOwner!.actor.userId, p.targetId)
                            assert.equal(proof.recipientOwner!.botAuthorized, scenario !== "missing-embed")
                        }
                        assert.equal(failures.length, 0)
                        assert.equal(p.replies.requests().length, 0)
                    }),
                ),
            )
        })
})

test("Dashboard metadata routes-batch deduplicates shared channel checks and auto-defaults omitted ownerId to the guild owner", async (t) => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: Redacted.value(token) }),
                    f = bot.fixtures
                const p = platform(bot, {
                    actorOwner: false,
                    actorPermissions: Permissions.ManageGuild | Permissions.ViewChannel | Permissions.SendMessages,
                    botPermissions:
                        Permissions.ViewChannel |
                        Permissions.SendMessages |
                        Permissions.EmbedLinks |
                        Permissions.ReadMessageHistory,
                })
                p.guildRoute.remove()
                bot.rest.respond("GET /guilds/:id", { body: f.guild({ owner_id: p.targetId }) })
                bot.rest.respond(`GET /users/${f.ids.user}`, { body: f.user() })
                bot.rest.respond(`GET /users/${p.targetId}`, { body: f.user({ id: p.targetId }) })
                const now = yield* Clock.currentTimeMillis
                const job: DashboardMetadataJob = {
                    id: "synthetic_routes_batch_job",
                    actorId: f.ids.user,
                    expectedConfigRevision: 0,
                    operation: {
                        type: "routes-batch",
                        expectedRevision: 0,
                        enabled: true,
                        preset: "single",
                        syncModerationLogChannel: true,
                        routes: [
                            { category: "settings", enabled: true, channelId: f.ids.channel },
                            { category: "moderation", enabled: true, channelId: f.ids.channel },
                            { category: "security", enabled: true, channelId: f.ids.channel },
                            { category: "voice", enabled: false },
                        ],
                    },
                    state: "queued",
                    createdAt: now,
                    expiresAt: now + 120000,
                }
                const settings: MetadataLogsSettings = {
                    enabled: true,
                    revision: 2,
                    configRevision: 1,
                    routes: metadataLogCategories.map((category) => ({
                        category,
                        revision: 1,
                        enabled: category === "settings" || category === "moderation" || category === "security",
                        ...(category === "settings" || category === "moderation" || category === "security"
                            ? { channelId: f.ids.channel, ownerId: p.targetId }
                            : {}),
                    })),
                    eventRoutes: [],
                    allChannels: true,
                    webhookPosts: false,
                    messageChannelIds: [],
                    excludedChannelIds: [],
                    retained: 0,
                    capacity: 10000,
                    retentionMs: 2592000000,
                    suppressed: 0,
                }
                const executions: DashboardMetadataExecuteRequest[] = []
                mockBackend(t, (call) => {
                    if (call.path === "/dashboard-metadata/ready") return { jobs: [job] }
                    assert.equal(call.path, "/dashboard-metadata/execute")
                    const request = call.body as DashboardMetadataExecuteRequest
                    executions.push(request)
                    return { job: { ...job, state: "applied" }, settings }
                })
                let rechecked = 0
                metadataRechecks.set(f.ids.guild, () =>
                    Effect.sync(() => {
                        rechecked += 1
                    }),
                )
                try {
                    yield* processDashboardMetadataPass(
                        {
                            token,
                            serverId: f.ids.guild,
                            backend: {
                                url: "https://synthetic.invalid",
                                secret: Redacted.make("synthetic-dashboard-secret"),
                            },
                        },
                        bot.client,
                    )
                } finally {
                    metadataRechecks.delete(f.ids.guild)
                }
                assert.equal(executions.length, 1)
                assert.equal(executions[0]!.resolvedOwnerId, p.targetId)
                assert.deepEqual(Object.keys(executions[0]!.recipientOwners ?? {}), [f.ids.channel])
                assert.equal(executions[0]!.recipientOwners?.[f.ids.channel]?.actor.userId, p.targetId)
                assert.equal(p.channel.requests().length, 1)
                assert.equal(rechecked, 1)
            }),
        ),
    )
})
