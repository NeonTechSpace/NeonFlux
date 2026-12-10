import assert from "node:assert/strict"
import test from "node:test"
import { ChannelType, MessageType, runBot, type Client } from "@neontechspace/fluxerly/effect"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Fiber, Logger, Queue, Redacted } from "effect"
import { createBotOptions, readBotHealth } from "../src/bot.ts"
import { botMetrics } from "../src/costs.ts"
import { parseServerScope } from "@neonflux/contracts/service"
import { fakeClient, quietSignal } from "./backend-fake.ts"
import { workKinds } from "../src/work-dispatcher.ts"

const token = Redacted.make("synthetic-neonflux-test-token")

test("ping replies in the configured server and scope closure stops the client", async () => {
    const fixtures = createFixtures()
    let client: Client | undefined

    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: fixtures.ids.guild }))
                client = bot.client
                const replies = bot.rest.respond("POST /channels/:id/messages", {
                    body: bot.fixtures.message({ content: "Pong!" }),
                })
                yield* bot.ready()
                assert.equal(bot.client.state, "Connected")

                const incoming = bot.fixtures.message({ content: "!ping" })
                yield* bot.emit("MESSAGE_CREATE", incoming)
                const reply = yield* replies.next()
                yield* bot.idle()

                assert.equal(reply.method, "POST")
                assert.equal(reply.path, `/channels/${incoming.channel_id}/messages`)
                assert.equal((reply.body as { content: string }).content, "Pong!")
                assert.equal(
                    (reply.body as { message_reference: { message_id: string } }).message_reference.message_id,
                    incoming.id,
                )
                assert.equal(replies.requests().length, 1)
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )

    assert.equal(client?.state, "Closed")
})

test("bot messages, other servers, and unrelated messages receive no reply", async () => {
    const fixtures = createFixtures()

    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: fixtures.ids.guild }))
                const replies = bot.rest.respond("POST /channels/:id/messages", {
                    body: bot.fixtures.message({ content: "Pong!" }),
                })
                yield* bot.ready()

                const messages = [
                    bot.fixtures.message({ content: "!ping", author: bot.fixtures.botUser() }),
                    bot.fixtures.message({ content: "!ping", guild_id: bot.fixtures.nextId() }),
                    bot.fixtures.message({ content: "hello" }),
                    bot.fixtures.message({ content: "!unknown" }),
                ]
                for (const message of messages) {
                    yield* bot.emit("MESSAGE_CREATE", message)
                }
                yield* bot.idle()

                assert.equal(replies.requests().length, 0)
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("a rejected reply is reported once and the bot can handle the next command", async () => {
    const fixtures = createFixtures()

    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: fixtures.ids.guild }))
                const denied = bot.rest.respond("POST /channels/:id/messages", {
                    status: 403,
                    body: { code: "MISSING_PERMISSIONS", message: "Missing permissions" },
                })
                yield* bot.ready()
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!ping" }))
                yield* denied.next()
                yield* bot.idle()

                assert.equal(denied.requests().length, 1)
                assert.equal(bot.failures().length, 1)
                assert.equal(bot.client.state, "Connected")
                denied.remove()

                const replies = bot.rest.respond("POST /channels/:id/messages", {
                    body: bot.fixtures.message({ content: "Pong!" }),
                })
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!ping" }))
                const reply = yield* replies.next()
                yield* bot.idle()
                assert.equal((reply.body as { content: string }).content, "Pong!")
                assert.equal(replies.requests().length, 1)
            }),
        ),
    )
})

test("a feature without its storage says it is not set up, named as !setup names it", async () => {
    const fixtures = createFixtures()

    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: fixtures.ids.guild }))
                const replies = bot.rest.respond("POST /channels/:id/messages", {
                    body: bot.fixtures.message({ content: "Synthetic reply" }),
                })
                yield* bot.ready()
                for (const [content, feature] of [
                    ["!ticket list", "Tickets"],
                    ["!verify status", "Rules verification"],
                    ["!auto list", "Autoresponders"],
                ] as const) {
                    yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content }))
                    yield* bot.idle()
                    assert.equal(
                        (replies.requests().at(-1)?.body as { content: string }).content,
                        `${feature} isn't available on this NeonFlux yet. The bot operator needs to finish setting it up`,
                    )
                }
                assert.equal(replies.requests().length, 3)
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("a stop requested before startup completes without registering process listeners", async () => {
    const fixtures = createFixtures()
    const before = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")]

    await Effect.runPromise(
        runBot({
            ...createBotOptions({ token, serverId: fixtures.ids.guild }),
            signal: AbortSignal.abort(),
            reportFailure: false,
        }),
    )

    assert.deepEqual([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")], before)
})

// Dispatch types that deliver the events NeonFlux handles, including GUILD_CREATE for multi-mode registration
const handledDispatches = [
    "MESSAGE_CREATE",
    "MESSAGE_UPDATE",
    "MESSAGE_DELETE",
    "MESSAGE_DELETE_BULK",
    "GUILD_MEMBER_ADD",
    "GUILD_MEMBER_UPDATE",
    "GUILD_MEMBER_REMOVE",
    "GUILD_BAN_ADD",
    "GUILD_BAN_REMOVE",
    "GUILD_ROLE_CREATE",
    "GUILD_ROLE_UPDATE",
    "GUILD_ROLE_DELETE",
    "GUILD_ROLE_UPDATE_BULK",
    "CHANNEL_CREATE",
    "CHANNEL_UPDATE",
    "CHANNEL_DELETE",
    "CHANNEL_UPDATE_BULK",
    "GUILD_CREATE",
    "GUILD_UPDATE",
    "GUILD_DELETE",
    "GUILD_AUDIT_LOG_ENTRY_CREATE",
    "MESSAGE_REACTION_ADD",
    "MESSAGE_REACTION_REMOVE",
    "MESSAGE_REACTION_REMOVE_ALL",
    "MESSAGE_REACTION_REMOVE_EMOJI",
    "VOICE_STATE_UPDATE",
    "THREAD_CREATE",
    "THREAD_UPDATE",
    "THREAD_DELETE",
    "THREAD_LIST_SYNC",
    "INVITE_CREATE",
    "INVITE_DELETE",
]

for (const mode of ["single", "multi"] as const) {
    test(`${mode} mode asks Fluxer to skip unhandled dispatches and keeps every handled one`, async () => {
        const fixtures = createFixtures()
        const client = fakeClient((call) => {
            if (call.path === "/service/scope") return { mode: "multi" }
            if (call.path === "/service/installations/list") return { serverIds: [], nextCursor: null }
            if (call.path === "/service/work")
                return {
                    kinds: Object.fromEntries(workKinds.map((kind) => [kind, []])),
                    cursor: null,
                    nextDueIn: null,
                }
            throw new Error(`Unexpected backend request ${call.path}`)
        }, quietSignal)
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const config =
                        mode === "single"
                            ? { token, serverId: fixtures.ids.guild }
                            : {
                                  token,
                                  scope: parseServerScope({ NEONFLUX_SERVER_MODE: "multi" }),
                                  backend: {
                                      url: "https://synthetic.invalid",
                                      secret: Redacted.make("synthetic-secret"),
                                      client,
                                  },
                              }
                    const bot = yield* createTestBot(createBotOptions(config))
                    bot.rest.respond("GET /users/@me/guilds", { body: [] })
                    yield* bot.ready()
                    const identify = bot.commands().find((command) => command.op === 2)!.d as {
                        ignored_events?: string[]
                    }
                    const ignored = identify.ignored_events ?? []
                    assert.ok(
                        ignored.includes("TYPING_START") &&
                            ignored.includes("PRESENCE_UPDATE") &&
                            ignored.includes("CHANNEL_PINS_UPDATE"),
                    )
                    assert.deepEqual(
                        handledDispatches.filter((type) => ignored.includes(type)),
                        [],
                    )
                    // The in-memory gateway refuses a dispatch that the session asked Fluxer not to send
                    const typing = yield* Effect.exit(
                        bot.emit("TYPING_START", {
                            guild_id: fixtures.ids.guild,
                            channel_id: fixtures.ids.channel,
                            user_id: fixtures.ids.user,
                            timestamp: 1,
                        }),
                    )
                    assert.equal(typing._tag, "Failure")
                    yield* bot.idle()
                }),
            ),
        )
    })
}

test("in single mode a server whose GUILD_CREATE frame is over 4 MiB keeps its guild and voice snapshot events", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: createFixtures().ids.guild }))
                yield* bot.ready()
                // The SDK counts each event of a frame at the whole frame, so each is bigger than its default queue limit
                yield* bot.emit("GUILD_CREATE", {
                    ...bot.fixtures.guildCreate({ channels: [], voice_states: [] }),
                    padding: "x".repeat(5000000),
                })
                assert.equal(bot.counters().eventsDropped.overflow, 0)
                yield* bot.idle({ timeoutMs: 30000 })
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

// Captures every log message of the bot, so a test can wait for one
const logCapture = () => {
    const messages = Effect.runSync(Queue.unbounded<string>()),
        all: string[] = []
    const layer = Logger.layer([
        Logger.make(({ message }) => {
            const text = String(Array.isArray(message) ? message[0] : message)
            all.push(text)
            Queue.offerUnsafe(messages, text)
        }),
    ])
    const next = (prefix: string): Effect.Effect<string> =>
        Queue.take(messages).pipe(
            Effect.flatMap((message) => (message.startsWith(prefix) ? Effect.succeed(message) : next(prefix))),
        )
    return { all, layer, next }
}

for (const [listed, backend] of [
    [true, false],
    [false, false],
    [false, true],
] as const) {
    test(`single mode logs its startup and warns ${listed ? "nothing when Fluxer lists" : "when Fluxer's complete list lacks"} its server${backend ? ", naming the Convex deployment with a backend" : ""}`, async () => {
        const fixtures = createFixtures()
        const logs = logCapture()
        // Setup must recover publishing and role attempts. Every other backend feature is unavailable, which the bot survives
        const client = fakeClient((call) => {
            if (call.path === "/publishing/observe" || call.path === "/roles/observe") return { uncertainAttempts: 0 }
            if (call.path === "/roles/reaction-jobs") return { type: "jobs", jobs: [] }
            if (call.path === "/service/work")
                return { kinds: Object.fromEntries(workKinds.map((kind) => [kind, []])), cursor: null, nextDueIn: null }
            return Response.json({ error: "Backend unavailable" }, { status: 503 })
        }, quietSignal)
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const bot = yield* createTestBot(
                        createBotOptions({
                            token,
                            serverId: fixtures.ids.guild,
                            websiteUrl: "https://synthetic-site.invalid",
                            ...(backend
                                ? {
                                      backend: {
                                          url: "https://synthetic.invalid",
                                          secret: Redacted.make("synthetic-secret"),
                                          client,
                                      },
                                  }
                                : {}),
                        }),
                    )
                    const guilds = bot.rest.respond("GET /users/@me/guilds", {
                        body: listed
                            ? [
                                  { id: "1000000000000000099", name: "Other" },
                                  { id: fixtures.ids.guild, name: "Server" },
                              ]
                            : [],
                    })
                    yield* bot.ready()
                    // Setup logs the summary before the gateway connects
                    const summary = logs.all.find((message) => message.startsWith("NeonFlux started"))
                    assert.equal(
                        summary,
                        `NeonFlux started in single mode for server ${fixtures.ids.guild}, website origin set, backup key not set`,
                    )
                    assert.ok(!summary?.includes("synthetic"))
                    // Both waits end with the guild list request's own 30 second default timeout, so a missing warning fails
                    // the test and closes the bot instead of hanging
                    yield* guilds.next({ timeoutMs: 30000 })
                    if (!listed)
                        assert.equal(
                            yield* logs.next("NeonFlux is not in server").pipe(Effect.timeout("30 seconds")),
                            `NeonFlux is not in server ${fixtures.ids.guild}. Invite the bot to that server or set NEONFLUX_SERVER_ID${backend ? " in the Convex deployment" : ""} to the right server`,
                        )
                    yield* bot.idle()
                    assert.equal(logs.all.filter((message) => message.startsWith("NeonFlux started")).length, 1)
                    assert.equal(
                        logs.all.filter((message) => message.startsWith("NeonFlux is not in server")).length,
                        listed ? 0 : 1,
                    )
                    assert.equal(guilds.requests().length, 1)
                }),
            ).pipe(Effect.provide(logs.layer)),
        )
    })
}

test("multi mode logs how many servers Fluxer lists at startup, without the backend's URL or secret", async () => {
    const logs = logCapture()
    const client = fakeClient((call) => {
        if (call.path === "/service/installations/list") return { serverIds: [], nextCursor: null }
        if (call.path === "/service/work")
            return { kinds: Object.fromEntries(workKinds.map((kind) => [kind, []])), cursor: null, nextDueIn: null }
        throw new Error(`Unexpected backend request ${call.path}`)
    }, quietSignal)
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                    createBotOptions({
                        token,
                        scope: parseServerScope({ NEONFLUX_SERVER_MODE: "multi" }),
                        backend: {
                            url: "https://synthetic.invalid",
                            secret: Redacted.make("synthetic-secret"),
                            client,
                        },
                    }),
                )
                bot.rest.respond("GET /users/@me/guilds", { body: [] })
                yield* bot.ready()
                const summary = logs.all.find((message) => message.startsWith("NeonFlux started"))
                assert.equal(
                    summary,
                    "NeonFlux started in multi mode for 0 servers, website origin not set, backup key not set",
                )
                assert.ok(!summary?.includes("synthetic"))
                yield* bot.idle()
            }),
        ).pipe(Effect.provide(logs.layer)),
    )
})

test("Stage channel messages route when guildId is omitted and Stage system messages are ignored", async () => {
    const fixtures = createFixtures()
    const cachedStageId = fixtures.nextId()
    const uncachedStageId = fixtures.nextId()

    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: fixtures.ids.guild }))
                const replies = bot.rest.respond("POST /channels/:id/messages", (request) => ({
                    body: bot.fixtures.message({
                        channel_id: request.path.split("/")[2]!,
                        content: "Pong!",
                    }),
                }))
                const channelReads = bot.rest.respond("GET /channels/:id", (request) => ({
                    body: bot.fixtures.channel({
                        id: request.path.split("/")[2]!,
                        guild_id: fixtures.ids.guild,
                        type: ChannelType.Stage,
                    }),
                }))
                yield* bot.ready()

                // Cache one Stage channel via CHANNEL_CREATE so guildId resolution uses the cache path
                yield* bot.emit(
                    "CHANNEL_CREATE",
                    bot.fixtures.channel({
                        id: cachedStageId,
                        guild_id: fixtures.ids.guild,
                        type: ChannelType.Stage,
                    }),
                )
                yield* bot.idle()

                const withoutGuild = (channelId: string, content: string, type: number = MessageType.Default) => {
                    const { guild_id: _, ...message } = bot.fixtures.message({
                        channel_id: channelId,
                        content,
                        type,
                    })
                    return message
                }

                // Cached Stage channel routes without a REST channel read
                yield* bot.emit("MESSAGE_CREATE", withoutGuild(cachedStageId, "!ping"))
                const cachedReply = yield* replies.next()
                yield* bot.idle()
                assert.equal(cachedReply.path, `/channels/${cachedStageId}/messages`)
                assert.equal(channelReads.requests().length, 0)

                // Uncached Stage channel resolves its server via REST GET /channels/:id
                yield* bot.emit("MESSAGE_CREATE", withoutGuild(uncachedStageId, "!ping"))
                const uncachedReply = yield* replies.next()
                yield* bot.idle()
                assert.equal(uncachedReply.path, `/channels/${uncachedStageId}/messages`)
                assert.equal(channelReads.requests().length, 1)

                // Stage system messages (27 through 31) are ignored even with command text
                for (const type of [
                    MessageType.StageStart,
                    MessageType.StageEnd,
                    MessageType.StageSpeaker,
                    MessageType.StageRaiseHand,
                    MessageType.StageTopic,
                ]) {
                    yield* bot.emit(
                        "MESSAGE_CREATE",
                        bot.fixtures.message({ channel_id: cachedStageId, content: "!ping", type }),
                    )
                }
                yield* bot.idle()

                assert.equal(replies.requests().length, 2)
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("createBotOptions handles commands over a zstd-stream compressed gateway", async () => {
    const fixtures = createFixtures()

    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const options = createBotOptions({ token, serverId: fixtures.ids.guild })
                const bot = yield* createTestBot({
                    ...options,
                    gateway: { ...options.gateway, compress: "zstd-stream" as const },
                })
                const replies = bot.rest.respond("POST /channels/:id/messages", {
                    body: bot.fixtures.message({ content: "Pong!" }),
                })
                yield* bot.ready()
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!ping" }))
                const reply = yield* replies.next()
                yield* bot.idle()
                assert.equal(reply.path, `/channels/${fixtures.ids.channel}/messages`)
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("readBotHealth, loopback healthProbe and botMetrics track liveness, readiness, diagnostics and Prometheus metrics cleanly", async () => {
    const fixtures = createFixtures()
    const logs = logCapture()
    let closedClient: Client | undefined
    let probeUrl: string | undefined

    const beforeRest = botMetrics.snapshot().rest.requests.reduce((total, entry) => total + entry.value, 0)

    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                    createBotOptions({ token, serverId: fixtures.ids.guild, healthPort: 0 }),
                )
                closedClient = bot.client

                // Before ready, the client is alive but not ready
                const initialHealth = yield* readBotHealth(bot.client)
                assert.equal(initialHealth.alive, true)
                assert.equal(initialHealth.ready, false)

                yield* bot.ready()

                // After ready, readBotHealth reports live Connected readiness and the HTTP health probe serves /livez and /readyz
                const readyHealth = yield* readBotHealth(bot.client)
                assert.equal(readyHealth.alive, true)
                assert.equal(readyHealth.ready, true)
                assert.equal(readyHealth.state, "Connected")
                assert.equal(readyHealth.connectedShards, 1)
                assert.equal(readyHealth.totalShards, 1)

                const probeLog = logs.all.find((entry) => entry.startsWith("Health probe listening at "))
                assert.ok(probeLog)
                probeUrl = probeLog.slice("Health probe listening at ".length)
                assert.equal(probeLog.includes(Redacted.value(token)), false)

                const liveRes = yield* Effect.promise(() => fetch(`${probeUrl}/livez`))
                const liveBody = yield* Effect.promise(() => liveRes.text())
                assert.equal(liveRes.status, 200)
                assert.equal(liveBody.includes(Redacted.value(token)), false)
                assert.equal((JSON.parse(liveBody) as { alive: boolean }).alive, true)

                const readyRes = yield* Effect.promise(() => fetch(`${probeUrl}/readyz`))
                const readyBody = yield* Effect.promise(() => readyRes.text())
                assert.equal(readyRes.status, 200)
                assert.equal((JSON.parse(readyBody) as { ready: boolean }).ready, true)

                // Handle a command while waiting with bot.waitForHandled and verify botMetrics records REST + diagnostics
                const handled = yield* Effect.forkScoped(
                    bot.waitForHandled("messageCreate", {
                        filter: (message) => message.content === "!ping",
                        timeoutMs: 5000,
                    }),
                )
                yield* Effect.yieldNow
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!ping" }))
                const observed = yield* Fiber.join(handled)
                assert.equal(observed.content, "!ping")

                const snapshot = botMetrics.snapshot()
                const afterRest = snapshot.rest.requests.reduce((total, entry) => total + entry.value, 0)
                assert.equal(afterRest > beforeRest, true)
                assert.equal(snapshot.diagnostics?.connectedShards, 1)
                assert.equal(snapshot.diagnostics?.totalShards, 1)
                const prometheus = botMetrics.toPrometheus()
                assert.match(prometheus, /neonflux_fluxerly_rest_requests_total/)
                assert.match(prometheus, /neonflux_fluxerly_gateway_shards_connected 1/)
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(logs.layer)),
    )

    // After scope closure, readBotHealth reports Closed, botMetrics detaches diagnostics and the probe stops listening
    assert.ok(closedClient)
    const closedHealth = await Effect.runPromise(readBotHealth(closedClient))
    assert.equal(closedHealth.alive, false)
    assert.equal(closedHealth.ready, false)
    assert.equal(closedHealth.state, "Closed")
    assert.equal(botMetrics.snapshot().diagnostics, undefined)
    assert.ok(probeUrl)
    await assert.rejects(() => fetch(`${probeUrl}/livez`))
})
