import assert from "node:assert/strict"
import test from "node:test"
import { Permissions } from "@neontechspace/fluxerly/effect"
import { createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Clock, Deferred, Effect, Redacted } from "effect"
import type { DashboardRoleJob } from "@neonflux/contracts/dashboard"
import type { PublishingDispatchRequest } from "@neonflux/contracts/publishing"
import type { PublishingGrant } from "@neonflux/contracts/publishing-base"
import type { RolesManageResult, RolesPanel } from "@neonflux/contracts/roles"
import { createDashboardPanelPublisher, startDashboardRolesWorker } from "../src/dashboard-roles.ts"
import { fakeClient, mockBackend } from "./backend-fake.ts"
import { platform, token } from "./moderation-fixture.ts"
import { publishingBoundary } from "./publishing-fixture.ts"
import { rolesBoundary } from "./roles-fixture.ts"

test("Native dashboard publication preserves Manage community authority and seeds only the bound panel message", async (t) => {
    for (const resume of [false, true])
        await t.test(resume ? "Resume confirmed delivery" : "Fresh delivery", async (st) => {
            await Effect.runPromise(
                Effect.scoped(
                    Effect.gen(function* () {
                        const bot = yield* createTestBot({ token: "synthetic-dashboard-native-token" }),
                            p = platform(bot, {
                                actorOwner: false,
                                actorPermissions:
                                    Permissions.ManageGuild | Permissions.ViewChannel | Permissions.SendMessages,
                            })
                        const f = bot.fixtures,
                            now = yield* Clock.currentTimeMillis,
                            messageId = f.nextId()
                        const job: DashboardRoleJob = {
                            id: "synthetic_dashboard_job",
                            actorId: f.ids.user,
                            section: "reaction",
                            expectedRevision: 0,
                            state: "configured",
                            createdAt: now,
                            expiresAt: now + 120000,
                            operation: {
                                type: "panel-create",
                                name: "colors",
                                kind: "reaction",
                                exclusive: false,
                                mappings: [
                                    {
                                        emoji: "✅",
                                        roleId: p.targetRole.id,
                                        prerequisiteRoleIds: [],
                                        exclusionRoleIds: [],
                                    },
                                ],
                            },
                            publication: { channelId: f.ids.channel, content: { content: "Choose a color" } },
                        }
                        const grant: PublishingGrant = {
                            attemptId: "synthetic_dashboard_attempt",
                            postNo: 1,
                            generation: 1,
                            sourceId: `dashboard_${job.id}`,
                            actorId: f.ids.user,
                            botId: f.ids.bot,
                            action: "send",
                            channelId: f.ids.channel,
                            source: { type: "dashboard-role", jobId: job.id, createdAt: now },
                            provenance: {
                                type: "dashboard-role",
                                jobId: job.id,
                                panelName: "colors",
                                panelRevision: 1,
                            },
                            content: { content: "Choose a color" },
                            canonicalContent: { content: "Choose a color" },
                            dispatchExpiresAt: now + 180000,
                            nativeDeadlineMs: 5000,
                        }
                        const bound: RolesManageResult = {
                            duplicate: false,
                            type: "panel",
                            panel: {
                                name: "colors",
                                kind: "reaction",
                                revision: 1,
                                enabled: true,
                                exclusive: false,
                                mappings: job.operation.type === "panel-create" ? job.operation.mappings : [],
                                withdrawing: false,
                                published: {
                                    revision: 1,
                                    publishedAt: now,
                                    postNo: 1,
                                    postGeneration: 1,
                                    channelId: f.ids.channel,
                                    messageId,
                                    botId: f.ids.bot,
                                    content: grant.content,
                                    mappings: job.operation.type === "panel-create" ? job.operation.mappings : [],
                                    exclusive: false,
                                },
                            },
                        }
                        const routes: string[] = []
                        mockBackend(st, (call) => {
                            const { path } = call,
                                body = call.body as Record<string, unknown>
                            routes.push(path)
                            assert.equal(body.actorId ?? f.ids.user, f.ids.user)
                            if (path === "/dashboard-roles/reserve") {
                                assert.equal(body.managerAuthorized, true)
                                assert.equal(Object.hasOwn(body, "isAdministrator"), false)
                                return { grant: resume ? null : grant, attempt: null }
                            }
                            if (path === "/dashboard-roles/complete")
                                return { job: { ...job, state: "applied" }, result: bound }
                            throw new Error("Unexpected dashboard native fixture route")
                        })
                        p.replies.remove()
                        const send = bot.rest.respond("POST /channels/:id/messages", {
                            body: f.message({
                                id: messageId,
                                channel_id: f.ids.channel,
                                author: f.botUser(),
                                content: grant.content.content,
                            }),
                        })
                        const reactions = bot.rest.respond("PUT /channels/:id/messages/:id/reactions/:emoji/@me", {
                            status: 204,
                        })
                        const remote = publishingBoundary({
                            dispatch: (input) => {
                                assert.equal(
                                    (input as PublishingDispatchRequest).dashboardContext?.managerAuthorized,
                                    true,
                                )
                                assert.equal(input.dashboardContext?.jobId, job.id)
                                return Effect.succeed({
                                    claimed: true,
                                    dispatchExpiresAt: grant.dispatchExpiresAt,
                                    nativeDeadlineMs: 5000,
                                })
                            },
                        })
                        const config = {
                            token,
                            serverId: f.ids.guild,
                            backend: {
                                url: "https://synthetic-dashboard.convex.cloud",
                                secret: Redacted.make("synthetic-dashboard-service-secret"),
                            },
                        }
                        yield* createDashboardPanelPublisher(config, bot.client, remote.store)(job)
                        assert.deepEqual(routes, ["/dashboard-roles/reserve", "/dashboard-roles/complete"])
                        assert.equal(send.requests().length, resume ? 0 : 1)
                        // The reactions come beside the worker, so the next change of the server does not wait for them
                        yield* bot.idle()
                        assert.equal(
                            remote.calls.some((call) => call.method === "query"),
                            false,
                        )
                        assert.equal(reactions.requests().length, 1)
                        assert.equal(reactions.requests()[0]!.path.includes(messageId), true)
                    }),
                ),
            )
        })
})

test("A role message for a channel NeonFlux cannot write in fails with the missing permission", async (t) => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-dashboard-native-token" }),
                    f = bot.fixtures
                platform(bot, {
                    actorOwner: true,
                    botPermissions:
                        Permissions.ViewChannel |
                        Permissions.AddReactions |
                        Permissions.ReadMessageHistory |
                        Permissions.ManageRoles,
                })
                const now = yield* Clock.currentTimeMillis
                const job: DashboardRoleJob = {
                    id: "synthetic_dashboard_job",
                    actorId: f.ids.user,
                    section: "reaction",
                    expectedRevision: 0,
                    state: "configured",
                    createdAt: now,
                    expiresAt: now + 120000,
                    operation: {
                        type: "panel-create",
                        name: "colors",
                        kind: "reaction",
                        mappings: [],
                        exclusive: false,
                    },
                    publication: { channelId: f.ids.channel, content: { content: "Choose a color" } },
                }
                bot.rest.respond(`GET /users/${f.ids.user}`, { body: f.user({ id: f.ids.user }) })
                const failed = yield* Deferred.make<unknown>()
                let served = 0
                mockBackend(t, async (call) => {
                    if (call.path === "/dashboard-roles/ready") return { jobs: served++ ? [] : [job] }
                    if (call.path === "/dashboard-roles/fail") {
                        await Effect.runPromise(Deferred.succeed(failed, (call.body as { reason?: string }).reason))
                        return null
                    }
                    throw new Error(`Unexpected dashboard route ${call.path}`)
                })
                const config = {
                    token,
                    serverId: f.ids.guild,
                    backend: {
                        url: "https://synthetic-dashboard.convex.cloud",
                        secret: Redacted.make("synthetic-dashboard-service-secret"),
                    },
                }
                const worker = yield* startDashboardRolesWorker(
                    config,
                    bot.client,
                    createDashboardPanelPublisher(config, bot.client, publishingBoundary({}).store),
                )
                yield* worker.notify(["roles"])
                assert.equal(
                    yield* Deferred.await(failed),
                    `Grant Send messages to the NeonFlux role and allow it in <#${f.ids.channel}>`,
                )
            }),
        ),
    )
})

test("A website change of the autorole list goes on while the list still holds a deleted role", async (t) => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-dashboard-native-token" }),
                    p = platform(bot, { actorOwner: true }),
                    f = bot.fixtures,
                    now = yield* Clock.currentTimeMillis
                const job: DashboardRoleJob = {
                    id: "synthetic_dashboard_job",
                    actorId: f.ids.user,
                    section: "autorole",
                    expectedRevision: 0,
                    state: "queued",
                    createdAt: now,
                    expiresAt: now + 120000,
                    operation: { type: "settings", patch: { autoroleIds: [p.targetRole.id, f.nextId()] } },
                }
                bot.rest.respond(`GET /users/${f.ids.user}`, { body: f.user({ id: f.ids.user }) })
                const answered = yield* Deferred.make<string>()
                let served = 0
                mockBackend(t, async (call) => {
                    if (call.path === "/dashboard-roles/ready") return { jobs: served++ ? [] : [job] }
                    await Effect.runPromise(Deferred.succeed(answered, call.path))
                    return call.path === "/dashboard-roles/execute" ? { job: { ...job, state: "applied" } } : null
                })
                const worker = yield* startDashboardRolesWorker(
                    {
                        token,
                        serverId: f.ids.guild,
                        backend: {
                            url: "https://synthetic-dashboard.convex.cloud",
                            secret: Redacted.make("synthetic-dashboard-service-secret"),
                        },
                    },
                    bot.client,
                )
                yield* worker.notify(["roles"])
                // The backend decides about the deleted role, since it knows whether the list held it before
                assert.equal(yield* Deferred.await(answered), "/dashboard-roles/execute")
            }),
        ),
    )
})

test("A panel the website changed under its posted message updates its reactions once the change is saved", async (t) => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-dashboard-native-token" }),
                    p = platform(bot, { actorOwner: true })
                const f = bot.fixtures,
                    now = yield* Clock.currentTimeMillis
                const mappings = [
                    { emoji: "🔵", roleId: p.targetRole.id, prerequisiteRoleIds: [], exclusionRoleIds: [] },
                ]
                const job: DashboardRoleJob = {
                    id: "synthetic_dashboard_job",
                    actorId: f.ids.user,
                    section: "reaction",
                    expectedRevision: 0,
                    state: "queued",
                    createdAt: now,
                    expiresAt: now + 120000,
                    operation: {
                        type: "panel-update",
                        name: "colors",
                        expectedRevision: 1,
                        patch: { mappings },
                        inPlace: true,
                    },
                }
                const panel: RolesPanel = {
                    name: "colors",
                    kind: "reaction",
                    revision: 1,
                    enabled: true,
                    exclusive: false,
                    mappings,
                    withdrawing: false,
                    published: {
                        revision: 1,
                        publishedAt: now,
                        postNo: 1,
                        postGeneration: 1,
                        channelId: f.ids.channel,
                        messageId: f.nextId(),
                        botId: f.ids.bot,
                        content: { content: "Choose a color" },
                        mappings,
                        exclusive: false,
                        pendingClear: ["🔵"],
                    },
                }
                bot.rest.respond(`GET /users/${f.ids.user}`, { body: f.user({ id: f.ids.user }) })
                // The worker runs one pass at a time, so the second pass's read shows that the first one finished
                const passes = [yield* Deferred.make<void>(), yield* Deferred.make<void>()]
                let served = 0
                mockBackend(t, async (call) => {
                    if (call.path === "/dashboard-roles/ready") {
                        await Effect.runPromise(Deferred.succeed(passes[served]!, undefined))
                        return { jobs: served++ ? [] : [job] }
                    }
                    if (call.path === "/dashboard-roles/execute")
                        return {
                            job: { ...job, state: "applied" },
                            result: { duplicate: false, type: "panel", panel },
                        }
                    throw new Error(`Unexpected dashboard route ${call.path}`)
                })
                const synced: RolesPanel[] = []
                const config = {
                    token,
                    serverId: f.ids.guild,
                    backend: {
                        url: "https://synthetic-dashboard.convex.cloud",
                        secret: Redacted.make("synthetic-dashboard-service-secret"),
                    },
                }
                const worker = yield* startDashboardRolesWorker(
                    config,
                    bot.client,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    (value) => Effect.sync(() => synced.push(value)),
                )
                yield* worker.notify(["roles"])
                yield* Deferred.await(passes[0]!)
                yield* worker.notify(["roles"])
                yield* Deferred.await(passes[1]!)
                yield* bot.idle()
                assert.deepEqual(synced, [panel])
            }),
        ),
    )
})

test("Dashboard panel-retire refuses non-admin ManageGuild actors and runs withdrawal to completion for Administrators", async (t) => {
    // 1. Non-admin manager fails with Owner/Admin message before /dashboard-roles/execute
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: Redacted.value(token) }),
                    f = bot.fixtures
                platform(bot, { actorOwner: false, actorPermissions: Permissions.ManageGuild })
                bot.rest.respond(`GET /users/${f.ids.user}`, { body: f.user({ id: f.ids.user }) })
                const now = yield* Clock.currentTimeMillis
                const done = yield* Deferred.make<void>()
                const failures: unknown[] = []
                let executed = false
                const job: DashboardRoleJob = {
                    id: "job_retire_non_admin",
                    actorId: f.ids.user,
                    section: "reaction",
                    expectedRevision: 1,
                    state: "queued",
                    createdAt: now,
                    expiresAt: now + 120000,
                    operation: { type: "panel-retire", name: "colors" },
                }
                let served = false
                mockBackend(t, (call) => {
                    if (call.path === "/dashboard-roles/ready") {
                        const jobs = served ? [] : [job]
                        served = true
                        return { jobs }
                    }
                    if (call.path === "/dashboard-roles/execute") {
                        executed = true
                        return { job, result: null }
                    }
                    if (call.path === "/dashboard-roles/fail") {
                        failures.push(call.body)
                        Deferred.doneUnsafe(done, Effect.void)
                        return null
                    }
                    throw new Error(`Unexpected path: ${call.path}`)
                })
                yield* bot.ready()
                const worker = yield* startDashboardRolesWorker(
                    {
                        token,
                        serverId: f.ids.guild,
                        backend: { url: "https://synthetic-dashboard.convex.cloud", secret: Redacted.make("secret") },
                    },
                    bot.client,
                )
                yield* worker.notify(["roles"])
                yield* Deferred.await(done)
                assert.equal(executed, false)
                assert.equal(failures.length, 1)
                assert.match((failures[0] as { reason?: string }).reason ?? "", /owner or an Administrator/i)
            }),
        ),
    )

    // 2. Administrator executes panel-retire, withdraws revisions and calls /dashboard-roles/complete
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: Redacted.value(token) }),
                    f = bot.fixtures
                const p = platform(bot, { actorOwner: false, actorPermissions: Permissions.Administrator })
                bot.rest.respond(`GET /users/${f.ids.user}`, { body: f.user({ id: f.ids.user }) })
                const now = yield* Clock.currentTimeMillis
                const completed = yield* Deferred.make<string>()
                const executePayloads: unknown[] = []
                const managePayloads: Array<Record<string, unknown>> = []
                const job: DashboardRoleJob = {
                    id: "job_retire_admin",
                    actorId: f.ids.user,
                    section: "reaction",
                    expectedRevision: 1,
                    state: "queued",
                    createdAt: now,
                    expiresAt: now + 120000,
                    operation: { type: "panel-retire", name: "colors" },
                }
                const panel: RolesPanel = {
                    name: "colors",
                    kind: "reaction",
                    revision: 1,
                    enabled: true,
                    exclusive: false,
                    withdrawing: false,
                    mappings: [
                        {
                            emoji: "✅",
                            roleId: p.targetRole.id,
                            prerequisiteRoleIds: [],
                            exclusionRoleIds: [],
                        },
                    ],
                }
                let served = false
                mockBackend(t, (call) => {
                    if (call.path === "/dashboard-roles/ready") {
                        const jobs = served ? [] : [job]
                        served = true
                        return { jobs }
                    }
                    if (call.path === "/dashboard-roles/execute") {
                        executePayloads.push(call.body)
                        return { job: { ...job, state: "configured" }, result: null }
                    }
                    if (call.path === "/roles/query") {
                        const op = (call.body as { operation: { type: string } }).operation
                        if (op.type === "panel-show") return { type: "panel", panel }
                        if (op.type === "configuration-list") return { type: "configurations", references: [] }
                    }
                    if (call.path === "/roles/manage") {
                        managePayloads.push(call.body as Record<string, unknown>)
                        return {
                            duplicate: false,
                            type: "withdrawal",
                            withdrawal: {
                                withdrawalId: "w1",
                                consumerKey: "panel:colors:1",
                                step: 1,
                                status: "complete",
                                remainingAtLeast: 0,
                                hasMore: false,
                                deletePanel: false,
                                targets: [],
                            },
                        }
                    }
                    if (call.path === "/dashboard-roles/complete") {
                        Deferred.doneUnsafe(completed, Effect.succeed((call.body as { jobId: string }).jobId))
                        return { job: { ...job, state: "applied" }, result: null }
                    }
                    throw new Error(`Unexpected path: ${call.path}`)
                })
                yield* bot.ready()
                const worker = yield* startDashboardRolesWorker(
                    {
                        token,
                        serverId: f.ids.guild,
                        backend: { url: "https://synthetic-dashboard.convex.cloud", secret: Redacted.make("secret") },
                    },
                    bot.client,
                )
                yield* worker.notify(["roles"])
                const completedId = yield* Deferred.await(completed)
                assert.equal(completedId, "job_retire_admin")
                assert.equal((executePayloads[0] as { adminAuthorized?: boolean }).adminAuthorized, true)
                assert.equal(managePayloads[0]?.source, "dashboard")
            }),
        ),
    )
})

test("A website removal of more roles than one run takes goes on by itself and says how far it is", async (t) => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: Redacted.value(token) }),
                    f = bot.fixtures
                platform(bot, { actorOwner: false, actorPermissions: Permissions.Administrator })
                bot.rest.respond(`GET /users/${f.ids.user}`, { body: f.user({ id: f.ids.user }) })

                const now = yield* Clock.currentTimeMillis,
                    done = yield* Deferred.make<void>(),
                    progress: number[] = [],
                    left = Array.from({ length: 53 }, () => ({
                        userId: f.nextId(),
                        joinedAt: "2024-01-01T00:00:00.000Z",
                        roleId: "40",
                    }))
                // Everyone who had a role left the server
                for (const { userId } of left)
                    bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${userId}`, {
                        status: 404,
                        body: { code: "UNKNOWN_MEMBER", message: "Synthetic absent" },
                    })
                const job: DashboardRoleJob = {
                    id: "job_long_removal",
                    actorId: f.ids.user,
                    section: "autorole",
                    expectedRevision: 1,
                    state: "configured",
                    createdAt: now,
                    expiresAt: now + 120000,
                    operation: { type: "autorole-retire" },
                }
                const withdrawal = () => ({
                    type: "withdrawal",
                    withdrawal: {
                        withdrawalId: "w1",
                        consumerKey: "autorole:1",
                        step: 1,
                        status: left.length ? "pending" : "complete",
                        remainingAtLeast: Math.min(1, left.length),
                        hasMore: left.length > 1,
                        deletePanel: false,
                        targets: left.slice(0, 1),
                    },
                })
                let served = false
                mockBackend(t, (call) => {
                    const op = (call.body as { operation?: { type: string } }).operation
                    if (call.path === "/dashboard-roles/ready") {
                        const jobs = served ? [] : [job]
                        served = true
                        return { jobs }
                    }
                    if (call.path === "/roles/query" && op!.type === "configuration-list")
                        return { type: "configurations", references: [] }
                    if (call.path === "/roles/query" && op!.type === "settings")
                        return { type: "settings", settings: rolesBoundary().current, turnstile: false }
                    if (call.path === "/roles/query") return withdrawal()
                    if (call.path === "/roles/manage") {
                        if (op!.type === "withdraw-departed") left.shift()
                        return { duplicate: false, ...withdrawal() }
                    }
                    if (call.path === "/dashboard-roles/progress") {
                        progress.push((call.body as { done: number }).done)
                        return null
                    }
                    if (call.path === "/dashboard-roles/complete") {
                        Deferred.doneUnsafe(done, Effect.void)
                        return { job: { ...job, state: "applied" }, result: null }
                    }
                    throw new Error(`Unexpected path: ${call.path} ${JSON.stringify(call.body)}`)
                })
                yield* bot.ready()
                const worker = yield* startDashboardRolesWorker(
                    {
                        token,
                        serverId: f.ids.guild,
                        backend: { url: "https://synthetic-dashboard.convex.cloud", secret: Redacted.make("secret") },
                    },
                    bot.client,
                )
                yield* worker.notify(["roles"])
                yield* Deferred.await(done)
                assert.deepEqual([left.length, progress], [0, [0, 50]])
            }),
        ),
    )
})

test("Dashboard manager failures stay isolated and full pages yield to other passes", { timeout: 10000 }, async () => {
    const calls: string[] = []
    const client = fakeClient(({ path }) => {
        calls.push(path)
        if (path === "/dashboard-roles/ready") throw new Error("Offline")
        if (path === "/dashboard-configuration/ready") return { jobs: null }
        return { jobs: [] }
    })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const done = yield* Deferred.make<void>()
                let page = 0
                const worker = yield* startDashboardRolesWorker(
                    {
                        token,
                        serverId: "1",
                        backend: { url: "https://synthetic.invalid", secret: Redacted.make("synthetic"), client },
                    },
                    undefined as never,
                    undefined,
                    {} as never,
                    Effect.gen(function* () {
                        calls.push("member")
                        if (++page === 1) return "first"
                        yield* Deferred.succeed(done, undefined)
                    }),
                    Effect.sync(() => {
                        calls.push("setup")
                    }),
                )
                yield* worker.notify(["roles", "metadata", "configuration", "messages", "rolepicker", "setup"])
                yield* Deferred.await(done)
                assert.deepEqual(calls, [
                    "/dashboard-roles/ready",
                    "/dashboard-metadata/ready",
                    "/dashboard-configuration/ready",
                    "/dashboard-messages/ready",
                    "member",
                    "setup",
                    "member",
                ])
            }),
        ),
    )
})

test(
    "Unchanged and continuously full dashboard queues return control to the paced dispatcher",
    { timeout: 10000 },
    async () => {
        for (const stuck of [true, false]) {
            const notice = Promise.withResolvers<number>()
            let pages = 0
            await Effect.runPromise(
                Effect.scoped(
                    Effect.gen(function* () {
                        const start = yield* Clock.currentTimeMillis
                        const worker = yield* startDashboardRolesWorker(
                            {
                                token,
                                serverId: "1",
                                backend: {
                                    url: "https://synthetic.invalid",
                                    secret: Redacted.make("synthetic"),
                                    onWorkDue: notice.resolve,
                                },
                            },
                            undefined as never,
                            undefined,
                            undefined,
                            Effect.sync(() => {
                                pages++
                                return stuck ? "same" : String(pages)
                            }),
                        )
                        yield* worker.notify(["rolepicker"])
                        const at = yield* Effect.promise(() => notice.promise)
                        assert.ok(at > start)
                        assert.equal(pages, stuck ? 2 : 4)
                    }),
                ),
            )
        }
    },
)
