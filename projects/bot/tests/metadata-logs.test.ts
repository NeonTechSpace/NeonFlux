import type {
    MetadataLogsRecord,
    MetadataLogsGrant,
    MetadataLogsWorkRequest,
    MetadataLogsWorkResult,
    MetadataLogsEmbed,
    MetadataLogsContext,
    MetadataLogsEvent,
    MetadataLogsSettings,
    MetadataLogsQueryRequest,
    MetadataLogsAdmitRequest,
    MetadataLogsAdmitResult,
    MetadataLogsQueryOperation,
    MetadataLogsManageOperation,
    MetadataLogsQueryResult,
    MetadataLogsCounters,
} from "@neonflux/contracts/metadata-logs"
import { metadataLogContent, metadataMessageLink } from "@neonflux/contracts/metadata-logs"
import assert from "node:assert/strict"
import test from "node:test"

import { parseServerScope } from "@neonflux/contracts/service"
import { links, Permissions, type Message } from "@neontechspace/fluxerly/effect"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Deferred, Effect, Exit, Fiber, Redacted } from "effect"
import { TestClock } from "effect/testing"
import { createBotOptions } from "../src/bot.ts"
import { readChannelParent } from "../src/channel-parents.ts"
import { projectMetadataEvent } from "../src/metadata-log-projector.ts"
import {
    createMetadataLogsStore,
    MetadataLogsStoreError,
    metadataLogBinding,
    type MetadataLogsStore,
} from "../src/metadata-log-store.ts"
import {
    executeMetadataLogBatch,
    executeMetadataLogRecord,
    matchesMetadataLogMessage,
    observeMetadataLogRecord,
    packMetadataLogBatches,
} from "../src/metadata-logs.ts"
import { readMetadataLogContext } from "../src/metadata-log-permissions.ts"
import {
    metadataLogCategories,
    metadataLogGroupCategories,
    metadataLogEventSelectors,
} from "../src/metadata-log-command.ts"
import {
    METADATA_BATCH_WINDOW_MS,
    processMetadataLogsPass,
    startMetadataLogsWorker,
} from "../src/metadata-log-worker.ts"
import { createMetadataGatewayAdmission } from "../src/metadata-log-events.ts"
import { messageRevisionsOf } from "../src/message-revisions.ts"
import { platform, token } from "./moderation-fixture.ts"
import type { GeneralSettingsStore } from "../src/general-settings.ts"
import { fakeClient, mockBackend, prefixStore, quietSignal } from "./backend-fake.ts"

const now = Date.parse("2026-10-04T20:00:00Z"),
    f = createFixtures()
function state() {
    const event = projectMetadataEvent(
        "guildMemberRemove",
        { guildId: f.ids.guild, userId: f.ids.user },
        { serverId: f.ids.guild, observedAt: now, sessionId: "a".repeat(32), sequence: 1 },
    )!
    const embed: MetadataLogsEmbed = {
        title: "Metadata #1",
        description: metadataLogContent(1, event),
        color: 0x78909c,
    }
    const record: MetadataLogsRecord = {
        recordNo: 1,
        event,
        presentation: { format: "embed-v1", embed },
        admittedAt: now,
        expiresAt: now + 2592000000,
        delivery: {
            recordNo: 1,
            routeRevision: 1,
            moduleRevision: 1,
            generation: 1,
            channelId: f.ids.channel,
            ownerId: f.ids.user,
            state: "queued",
            nextCheckAt: now,
        },
    }
    const grant: MetadataLogsGrant = {
        ...metadataLogBinding(record.delivery!),
        botId: f.ids.bot,
        dispatchExpiresAt: now + 120000,
        nativeDeadlineMs: 5000,
        content: "",
        embed,
    }
    const calls: MetadataLogsWorkRequest[] = []
    const store: MetadataLogsStore = {
        admit: () => Effect.succeed({ admitted: false, duplicate: false, reason: "disabled" }),
        manage: () => Effect.succeed({ duplicate: true }),
        query: () => Effect.succeed({ type: "record", record }),
        work: (input) =>
            Effect.sync((): MetadataLogsWorkResult => {
                calls.push(input)
                if (input.operation.type === "discover") return { type: "work", records: [record] }
                if (input.operation.type === "reserve") return { type: "reserved", grant }
                if (input.operation.type === "claim") return { type: "claimed", claimed: true, grant }
                return { type: "record", record }
            }),
    }
    return { record, grant, calls, store }
}
function nativeSetup(bot: Effect.Success<ReturnType<typeof createTestBot>>, content: string, embed: MetadataLogsEmbed) {
    const p = platform(bot),
        f = bot.fixtures
    bot.rest.respond(`GET /users/${f.ids.user}`, { body: f.user({ bot: false, system: false }) })
    bot.rest.respond(`GET /users/${f.ids.bot}`, { body: f.botUser() })
    const message = f.message({ author: f.botUser(), content, attachments: [], embeds: [{ type: "rich", ...embed }] })
    const sends = bot.rest.respond("POST /channels/:id/messages", { body: message })
    const fetches = bot.rest.respond(`GET /channels/${f.ids.channel}/messages/${message.id}`, { body: message })
    return { p, message, sends, fetches }
}

test("Frozen backend embeds dispatch unchanged and suppress mentions", async () => {
    const r = state(),
        embed: MetadataLogsEmbed = {
            title: "Metadata #1",
            description: "Departure cause: Unknown\nActor: unknown",
            color: 0x78909c,
        }
    r.record.presentation = { format: "embed-v1", embed }
    r.record.delivery!.routeEventType = "member-remove"
    Object.assign(r.grant, { content: "", embed, routeEventType: "member-remove" })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: Redacted.value(token) }),
                    p = nativeSetup(bot, "", embed)
                const result = yield* executeMetadataLogRecord(r.store, f.ids.guild, bot.client, r.record)
                assert.deepEqual(result, { attempted: true, sent: true })
                const body = p.sends.requests()[0]!.body as {
                    content: string
                    embeds: unknown[]
                    allowed_mentions: unknown
                }
                assert.equal(body.content, "")
                assert.deepEqual(body.embeds, [embed])
                assert.deepEqual(body.allowed_mentions, { parse: [], users: [], roles: [], replied_user: false })
                assert(
                    r.calls.every(
                        (call) =>
                            call.operation.type === "discover" ||
                            ("binding" in call.operation && call.operation.binding.routeEventType === "member-remove"),
                    ),
                )
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("Embed snapshot comparison refuses changed colors, extra media, fields, attachments and webhook identities", () => {
    const embed = { title: "Metadata #1", description: "Departure cause: Unknown", color: 0x78909c },
        messageId = f.nextId()
    const expected = {
        messageId,
        channelId: f.ids.channel,
        botId: f.ids.bot,
        content: "",
        embed,
        serverId: f.ids.guild,
    }
    const typed = {
        id: messageId,
        guildId: f.ids.guild,
        channelId: f.ids.channel,
        author: { id: f.ids.bot, username: "neonflux", isBot: true },
        content: "",
        embeds: [{ type: "rich", ...embed }],
        attachments: [],
        stickers: [],
    } as unknown as Message
    assert.equal(matchesMetadataLogMessage(typed, expected), true)
    for (const patch of [
        { color: embed.color + 1 },
        { title: "Changed" },
        { description: "Changed" },
        { url: "https://synthetic.invalid" },
        { image: { url: "https://synthetic.invalid" } },
        { fields: [] },
        { footer: {} },
        { type: "image" },
    ])
        assert.equal(
            matchesMetadataLogMessage(
                { ...typed, embeds: [{ type: "rich", ...embed, ...patch }] } as unknown as Message,
                expected,
            ),
            false,
        )
    for (const patch of [
        { content: "extra" },
        { attachments: [{ id: f.nextId() }] },
        { webhookId: f.nextId() },
        { embeds: [...typed.embeds, ...typed.embeds] },
    ])
        assert.equal(matchesMetadataLogMessage({ ...typed, ...patch } as unknown as Message, expected), false)
    assert.equal(matchesMetadataLogMessage({ ...typed, author: { ...typed.author, isSystem: true } }, expected), false)
})

test("Exact known embed reconciliation carries its original payload without sending again", async () => {
    const r = state(),
        embed = { title: "Metadata #1", description: "Departure cause: Unknown", color: 0x78909c }
    r.record.presentation = { format: "embed-v1", embed }
    Object.assign(r.grant, { content: "", embed })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: Redacted.value(token) }),
                    p = nativeSetup(bot, "", embed)
                r.record.delivery = {
                    ...r.record.delivery!,
                    grant: r.grant,
                    state: "uncertain",
                    claimedAt: now,
                    messageId: p.message.id,
                }
                const observation = yield* observeMetadataLogRecord(bot.client, f.ids.guild, f.ids.user, r.record)
                assert.equal(observation.status, "match")
                assert.equal(observation.content, "")
                assert.deepEqual(observation.embed, embed)
                assert.equal(p.sends.requests().length, 0)
                assert.equal(p.fetches.requests().length, 1)
            }),
        ),
    )
})

test("Adapter requires a presentation, an unchanged embed and matching audit selector bindings", async (t) => {
    const r = state(),
        event = projectMetadataEvent(
            "guildAuditLogEntryCreate",
            { guildId: f.ids.guild, id: f.nextId(), userId: f.ids.user, targetId: f.nextId(), actionType: 20 },
            { serverId: f.ids.guild, observedAt: now, sessionId: "a".repeat(32), sequence: 3 },
        )!
    assert(event)
    const embed = {
        title: "Metadata #1: Member kicked",
        description: "Actor observed from current audit entry",
        color: 0x991b1b,
    }
    const original: MetadataLogsRecord = {
        ...r.record,
        event,
        presentation: { format: "embed-v1", embed },
        delivery: {
            ...r.record.delivery!,
            routeEventType: "audit-entry:20",
            grant: { ...r.grant, routeEventType: "audit-entry:20", content: "", embed },
        },
    }
    let payload: unknown = { type: "record", record: original }
    mockBackend(t, () => payload)
    const store = createMetadataLogsStore({ url: "https://synthetic.invalid", secret: Redacted.make("synthetic") })
    const member = {
        userId: f.ids.user,
        roleIds: [],
        joinedAt: "2020-01-01T00:00:00Z",
        isBot: false,
        timeoutUntil: null,
        canView: true,
        canReadHistory: true,
    }
    const context: MetadataLogsContext = {
        observedAt: now,
        actor: {
            userId: f.ids.user,
            roleIds: [],
            isOwner: true,
            isAdministrator: false,
            nativePermissionAuthorized: true,
        },
        member,
        botMember: { ...member, userId: f.ids.bot, isBot: true },
        channelId: f.ids.channel,
        channelType: 0,
        botId: f.ids.bot,
        botAuthorized: true,
        actorAuthorized: true,
        actorKind: "human",
        botKind: "bot",
    }
    const request = { serverId: f.ids.guild, context, operation: { type: "show" as const, recordNo: 1 } }
    assert.equal((await Effect.runPromise(store.query(request))).type, "record")
    payload = { type: "record", record: { ...original, presentation: undefined } }
    await assert.rejects(Effect.runPromise(store.query(request)), /MetadataLogsStoreError/)
    for (const grant of [
        { ...original.delivery!.grant!, embed: { ...embed, color: embed.color + 1 } },
        { ...original.delivery!.grant!, content: metadataLogContent(1, event), embed: undefined },
        { ...original.delivery!.grant!, routeEventType: "audit-entry:22" },
    ]) {
        payload = { type: "record", record: { ...original, delivery: { ...original.delivery, grant } } }
        await assert.rejects(Effect.runPromise(store.query(request)), /MetadataLogsStoreError/)
    }
})

test("Adapter reads exact dashboard settings sources and rejects malformed or unrelated job sources", async (t) => {
    const r = state(),
        event: MetadataLogsEvent = {
            category: "settings",
            type: "settings-change",
            source: { kind: "dashboard", jobId: "synthetic_job-1", scope: "metadata" },
            observedAt: now,
            actor: { kind: "configuration", userId: f.ids.user },
            resourceIds: [],
            changedFields: ["enabled"],
            count: 1,
        }
    let payload: unknown = { type: "record", record: { ...r.record, event, delivery: null } }
    mockBackend(t, () => payload)
    const store = createMetadataLogsStore({ url: "https://synthetic.invalid", secret: Redacted.make("synthetic") })
    const member = {
        userId: f.ids.user,
        roleIds: [],
        joinedAt: "2020-01-01T00:00:00Z",
        isBot: false,
        timeoutUntil: null,
        canView: true,
        canReadHistory: true,
    }
    const context: MetadataLogsContext = {
        observedAt: now,
        actor: {
            userId: f.ids.user,
            roleIds: [],
            isOwner: true,
            isAdministrator: false,
            nativePermissionAuthorized: true,
        },
        member,
        botMember: { ...member, userId: f.ids.bot, isBot: true },
        channelId: f.ids.channel,
        channelType: 0,
        botId: f.ids.bot,
        botAuthorized: true,
        actorAuthorized: true,
        actorKind: "human",
        botKind: "bot",
    }
    const request = { serverId: f.ids.guild, context, operation: { type: "show" as const, recordNo: 1 } }
    assert.equal((await Effect.runPromise(store.query(request))).type, "record")
    for (const scope of [
        "roles",
        "responses",
        "moderation",
        "publishing",
        "greetings",
        "tickets",
        "leveling",
        "milestones",
        "suggestions",
        "cleanup",
        "events",
        "schedules",
    ]) {
        payload = {
            type: "record",
            record: { ...r.record, event: { ...event, source: { ...event.source, scope } }, delivery: null },
        }
        const restored = await Effect.runPromise(store.query(request))
        assert.equal(restored.type, "record")
        if (restored.type === "record")
            assert.equal(restored.record.event.source.kind === "dashboard" && restored.record.event.source.scope, scope)
    }
    for (const scope of ["general", "responses"] as const) {
        const source = { kind: "dashboard-setting" as const, scope, revision: 2 }
        payload = {
            type: "record",
            record: { ...r.record, event: { ...event, source, changedFields: ["configuration"] }, delivery: null },
        }
        const restored = await Effect.runPromise(store.query(request))
        assert.equal(restored.type, "record")
        if (restored.type === "record") assert.deepEqual(restored.record.event.source, source)
    }
    for (const source of [
        { kind: "dashboard-setting", scope: "general", revision: 0 },
        { kind: "dashboard-setting", scope: "general", revision: Number.MAX_SAFE_INTEGER + 1 },
        { kind: "dashboard-setting", scope: "events", revision: 1 },
    ]) {
        payload = {
            type: "record",
            record: { ...r.record, event: { ...event, source, changedFields: ["configuration"] }, delivery: null },
        }
        await assert.rejects(Effect.runPromise(store.query(request)), /MetadataLogsStoreError/)
    }
    for (const source of [
        { ...event.source, jobId: "private value" },
        { ...event.source, jobId: "x".repeat(129) },
        { ...event.source, scope: "security" },
        { ...event.source, messageId: f.nextId() },
    ]) {
        payload = { type: "record", record: { ...r.record, event: { ...event, source }, delivery: null } }
        await assert.rejects(Effect.runPromise(store.query(request)), /MetadataLogsStoreError/)
    }
    payload = {
        type: "record",
        record: { ...r.record, event: { ...r.record.event, source: event.source }, delivery: null },
    }
    await assert.rejects(Effect.runPromise(store.query(request)), /MetadataLogsStoreError/)
})

test("Adapter preserves disabled event destinations and rejects incomplete destination pairs", async (t) => {
    const route = {
        eventType: "audit-entry:20" as const,
        revision: 1,
        enabled: false,
        channelId: f.ids.channel,
        ownerId: f.ids.user,
    }
    const settings: MetadataLogsSettings = {
        enabled: false,
        revision: 1,
        configRevision: 1,
        routes: metadataLogGroupCategories.map((category) => ({ category, revision: 1, enabled: false })),
        eventRoutes: [route],
        allChannels: false,
        webhookPosts: false,
        messageChannelIds: [],
        excludedChannelIds: [],
        retained: 0,
        capacity: 10000,
        retentionMs: 2592000000,
        suppressed: 0,
    }
    let payload: unknown = { type: "settings", settings }
    mockBackend(t, () => payload)
    const store = createMetadataLogsStore({ url: "https://synthetic.invalid", secret: Redacted.make("synthetic") })
    const member = {
        userId: f.ids.user,
        roleIds: [],
        joinedAt: "2020-01-01T00:00:00Z",
        isBot: false,
        timeoutUntil: null,
        canView: true,
        canReadHistory: true,
    }
    const context: MetadataLogsContext = {
        observedAt: now,
        actor: {
            userId: f.ids.user,
            roleIds: [],
            isOwner: true,
            isAdministrator: false,
            nativePermissionAuthorized: true,
        },
        member,
        botMember: { ...member, userId: f.ids.bot, isBot: true },
        channelId: f.ids.channel,
        channelType: 0,
        botId: f.ids.bot,
        botAuthorized: true,
        actorAuthorized: true,
        actorKind: "human",
        botKind: "bot",
    }
    const request = { serverId: f.ids.guild, context, operation: { type: "settings" as const } }
    const result = await Effect.runPromise(store.query(request))
    assert.equal(result.type, "settings")
    if (result.type === "settings") assert.deepEqual(result.settings.eventRoutes, [route])
    for (const eventRoute of [
        { ...route, ownerId: undefined },
        { ...route, channelId: undefined },
        { ...route, enabled: true, channelId: undefined, ownerId: undefined },
    ]) {
        payload = { type: "settings", settings: { ...settings, eventRoutes: [eventRoute] } }
        await assert.rejects(Effect.runPromise(store.query(request)), /MetadataLogsStoreError/)
    }
    // A channel change is confirmed only by an answer with the same every-channel choice
    const change = {
        serverId: f.ids.guild,
        messageId: f.nextId(),
        createdAt: now,
        context,
        operation: {
            type: "channels" as const,
            expectedRevision: 1,
            allChannels: true,
            messageChannelIds: [],
            excludedChannelIds: [],
        },
    }
    payload = { duplicate: false, type: "settings", settings: { ...settings, revision: 2, allChannels: true } }
    assert.equal((await Effect.runPromise(store.manage(change))).duplicate, false)
    payload = { duplicate: false, type: "settings", settings: { ...settings, revision: 2 } }
    await assert.rejects(Effect.runPromise(store.manage(change)), /MetadataLogsStoreError/)
})

test("Metadata owner evidence accepts documented false-flag omission and rejects bot, system or malformed account flags", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: Redacted.value(token) }),
                    p = platform(bot)
                p.self.remove()
                const selfReads = bot.rest.respond("GET /users/@me", {
                    body: { ...bot.fixtures.botUser(), system: undefined },
                })
                let actorFlags: object = {}
                bot.rest.respond(`GET /users/${f.ids.user}`, () => ({
                    body: { ...bot.fixtures.user(), bot: undefined, system: undefined, ...actorFlags },
                }))
                const accepted = yield* readMetadataLogContext(bot.client, f.ids.guild, f.ids.user, f.ids.channel)
                assert.equal(accepted.context.actorKind, "human")
                assert.equal(accepted.context.botKind, "bot")
                // A human actor's account and the bot's own are read separately, while automation reads the bot once
                const humanSelfReads = selfReads.requests().length
                const botReads = bot.rest.respond(`GET /users/${f.ids.bot}`, { body: bot.fixtures.botUser() })
                const automated = yield* readMetadataLogContext(
                    bot.client,
                    f.ids.guild,
                    f.ids.bot,
                    f.ids.channel,
                    false,
                    true,
                )
                assert.equal(automated.context.actorKind, "bot")
                assert.equal(botReads.requests().length, 1)
                assert.equal(selfReads.requests().length - humanSelfReads, humanSelfReads - 1)
                for (const flags of [{ bot: true }, { system: true }, { bot: null }, { system: "false" }, { bot: 0 }]) {
                    actorFlags = flags
                    assert(
                        Exit.isFailure(
                            yield* Effect.exit(
                                readMetadataLogContext(bot.client, f.ids.guild, f.ids.user, f.ids.channel),
                            ),
                        ),
                    )
                }
            }),
        ),
    )
})
test("serial production pass sends exact metadata snapshot with one claim and suppressed mentions", async () => {
    const r = state()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: Redacted.value(token) }),
                    p = nativeSetup(bot, r.grant.content, r.grant.embed)
                const result = yield* processMetadataLogsPass(r.store, f.ids.guild, bot.client)
                assert.equal(result.sent, 1)
                assert.equal(result.attempted, 1)
                assert.equal(p.sends.requests().length, 1)
                assert.deepEqual((p.sends.requests()[0]!.body as { allowed_mentions: unknown }).allowed_mentions, {
                    parse: [],
                    users: [],
                    roles: [],
                    replied_user: false,
                })
                const outcome = r.calls.at(-1)!.operation
                assert.equal(outcome.type, "outcome")
                if (outcome.type === "outcome") {
                    assert.equal(outcome.outcome, "sent")
                    assert.equal(outcome.messageId, p.message.id)
                }
                r.record.delivery = { ...r.record.delivery!, state: "uncertain", claimedAt: now }
                yield* executeMetadataLogRecord(r.store, f.ids.guild, bot.client, r.record)
                assert.equal(p.sends.requests().length, 1)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
test("a post stopped by a rate limit is reported unsent, while a refusal or a cut-off stays unconfirmed", async () => {
    for (const failure of ["rate-limit", "refused", "cut-off"] as const) {
        const r = state()
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    yield* TestClock.setTime(now)
                    const bot = yield* createTestBot({ token: Redacted.value(token) }),
                        p = nativeSetup(bot, r.grant.content, r.grant.embed)
                    p.sends.remove()
                    bot.rest.respond(
                        "POST /channels/:id/messages",
                        failure === "rate-limit"
                            ? { status: 429, body: { message: "Synthetic limit", retry_after: 120, global: false } }
                            : failure === "refused"
                              ? { status: 403, body: { code: "MISSING_PERMISSIONS", message: "Synthetic refusal" } }
                              : { status: 200, body: { unusable: true } },
                    )
                    yield* executeMetadataLogRecord(r.store, f.ids.guild, bot.client, r.record)
                    const outcome = r.calls.at(-1)!.operation
                    assert.equal(outcome.type, "outcome")
                    if (outcome.type === "outcome") {
                        assert.equal(outcome.outcome, failure === "rate-limit" ? "failed" : "uncertain")
                        assert.equal(outcome.unsent, failure === "rate-limit" ? true : undefined)
                    }
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        )
    }
})
test("claim response clock fence prevents delayed first dispatch", async () => {
    const r = state()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: Redacted.value(token) }),
                    p = nativeSetup(bot, r.grant.content, r.grant.embed)
                const entered = yield* Deferred.make<void>(),
                    resume = yield* Deferred.make<void>(),
                    original = r.store.work
                r.store.work = (input) =>
                    input.operation.type === "claim"
                        ? Deferred.succeed(entered, undefined).pipe(
                              Effect.andThen(Deferred.await(resume)),
                              Effect.andThen(original(input)),
                          )
                        : original(input)
                const fiber = yield* executeMetadataLogRecord(r.store, f.ids.guild, bot.client, r.record).pipe(
                    Effect.forkChild,
                )
                yield* Deferred.await(entered)
                yield* TestClock.setTime(now + 120001)
                yield* Deferred.succeed(resume, undefined)
                const result = yield* Fiber.join(fiber)
                assert.equal(result.attempted, false)
                assert.equal(p.sends.requests().length, 0)
                const outcome = r.calls.at(-1)!.operation
                assert.equal(outcome.type, "outcome")
                if (outcome.type === "outcome") assert.equal(outcome.outcome, "failed")
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
test("lost claim response leaves no native send or falsely proven no-dispatch outcome", async () => {
    const r = state()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: Redacted.value(token) }),
                    p = nativeSetup(bot, r.grant.content, r.grant.embed),
                    original = r.store.work
                r.store.work = (input) =>
                    input.operation.type === "claim"
                        ? Effect.fail(new MetadataLogsStoreError({ operation: "work", status: null }))
                        : original(input)
                assert(
                    Exit.isFailure(
                        yield* Effect.exit(executeMetadataLogRecord(r.store, f.ids.guild, bot.client, r.record)),
                    ),
                )
                assert.equal(p.sends.requests().length, 0)
                assert(!r.calls.some((c) => c.operation.type === "outcome"))
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
test("a log channel that Fluxer says is gone fails its post for good, while a server error waits for the next try", async () => {
    for (const variation of ["gone", "server"] as const) {
        const r = state()
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    yield* TestClock.setTime(now)
                    const bot = yield* createTestBot({ token: Redacted.value(token) }),
                        p = nativeSetup(bot, r.grant.content, r.grant.embed),
                        channelId = bot.fixtures.nextId(),
                        reports: string[] = []
                    r.record.delivery = { ...r.record.delivery!, channelId }
                    const read = bot.rest.respond(
                        `GET /channels/${channelId}`,
                        variation === "gone"
                            ? { status: 404, body: { code: "UNKNOWN_CHANNEL", message: "Unknown Channel" } }
                            : // A retry wait past the read's deadline makes the SDK return the failure at once instead of retrying
                              { status: 503, body: { message: "Synthetic unavailable", retry_after: 120 } },
                    )
                    const result = yield* processMetadataLogsPass(r.store, f.ids.guild, bot.client, undefined, (type) =>
                        Effect.sync(() => void reports.push(type)),
                    )
                    assert.deepEqual(result, { considered: 1, attempted: 0, sent: 0, nextCursor: undefined })
                    assert.equal(read.requests().length, 1)
                    assert.equal(p.sends.requests().length, 0)
                    const binding = metadataLogBinding(r.record.delivery)
                    // A missing channel settles the post at once. Any other failed read keeps it for the next minute's try
                    assert.deepEqual(
                        r.calls.map((call) => call.operation),
                        [
                            { type: "discover" },
                            variation === "gone"
                                ? { type: "destination-missing", binding }
                                : { type: "defer", binding },
                        ],
                    )
                    assert.deepEqual(reports, variation === "gone" ? [] : ["delivery-failure"])
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        )
    }
})
test("private reports use fresh DM and Owner/Admin checks without metadata self-admission", async () => {
    const r = state(),
        reads: MetadataLogsQueryRequest[] = [],
        admissions: MetadataLogsAdmitRequest[] = []
    r.store.work = () => Effect.succeed({ type: "work", records: [] })
    r.store.admit = (input) =>
        Effect.sync(() => {
            admissions.push(input)
            return { admitted: false, duplicate: false, reason: "disabled" } as const
        })
    r.store.query = (input) =>
        Effect.sync(() => {
            reads.push(input)
            return { type: "records", records: [] } as const
        })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store }),
                    ),
                    p = platform(bot)
                bot.rest.respond(`GET /users/${f.ids.user}`, { body: bot.fixtures.user({ bot: false, system: false }) })
                yield* bot.ready()
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!logs events list" }))
                const reply = yield* p.replies.next()
                const confirm = yield* p.replies.next()
                yield* bot.idle()
                assert.equal(reply.path, `/channels/${p.dmId}/messages`)
                assert.equal((confirm.body as { content: string }).content, "Details sent by DM")
                assert.deepEqual((reply.body as { embeds: unknown[] }).embeds, [
                    { color: 0x5560e6, title: "Metadata events", description: "No events recorded yet" },
                ])
                assert.equal(reads.length, 1)
                assert.equal(reads[0]!.context.channelType, 1)
                assert.equal(reads[0]!.context.actorAuthorized, false)
                assert.equal(reads[0]!.context.botAuthorized, false)
                assert.deepEqual(new Set(reads[0]!.privateRead!.recipientIds), new Set([f.ids.user, f.ids.bot]))
                assert.equal(admissions.length, 0)
                p.privateFetch.remove()
                bot.rest.respond(`GET /channels/${p.dmId}`, {
                    body: {
                        id: p.dmId,
                        type: 3,
                        recipients: [bot.fixtures.user(), bot.fixtures.user({ id: f.nextId() })],
                    },
                })
                yield* bot.emit(
                    "MESSAGE_CREATE",
                    bot.fixtures.message({ guild_id: undefined, channel_id: p.dmId, content: "!logs events list" }),
                )
                yield* bot.idle()
                assert.equal(reads.length, 1)
                assert.equal(p.replies.requests().length, 2)
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
test("runtime adapter structurally binds actual bulk projection and rejects leaked fields and changed grants", async (t) => {
    const r = state(),
        event = projectMetadataEvent(
            "messageDeleteBulk",
            { guildId: f.ids.guild, channelId: f.ids.channel, ids: [f.nextId(), f.nextId()] },
            { serverId: f.ids.guild, observedAt: now, sessionId: "a".repeat(32), sequence: 2 },
        )!
    let result: unknown = { admitted: true, duplicate: false, record: { ...r.record, event, delivery: null } }
    mockBackend(t, () => result)
    const store = createMetadataLogsStore({ url: "https://synthetic.invalid", secret: Redacted.make("synthetic") })
    assert.equal((await Effect.runPromise(store.admit({ serverId: f.ids.guild, event }))).admitted, true)
    const { originServerId: _origin, ...storedEvent } = event
    result = { admitted: true, duplicate: false, record: { ...r.record, event: storedEvent, delivery: null } }
    assert.equal((await Effect.runPromise(store.admit({ serverId: f.ids.guild, event }))).admitted, true)
    result = {
        admitted: true,
        duplicate: false,
        record: { ...r.record, event: { ...storedEvent, originServerId: f.nextId() }, delivery: null },
    }
    await assert.rejects(Effect.runPromise(store.admit({ serverId: f.ids.guild, event })), /MetadataLogsStoreError/)
    result = {
        admitted: true,
        duplicate: false,
        record: { ...r.record, event: { ...event, content: "private" }, delivery: null },
    }
    await assert.rejects(Effect.runPromise(store.admit({ serverId: f.ids.guild, event })), /MetadataLogsStoreError/)
    const member = {
        userId: f.ids.user,
        roleIds: [],
        joinedAt: "2020-01-01T00:00:00Z",
        isBot: false,
        timeoutUntil: null,
        canView: true,
        canReadHistory: true,
    }
    const context: MetadataLogsContext = {
        observedAt: now,
        actor: {
            userId: f.ids.user,
            roleIds: [],
            isOwner: true,
            isAdministrator: false,
            nativePermissionAuthorized: true,
        },
        member,
        botMember: { ...member, userId: f.ids.bot, isBot: true },
        channelId: f.ids.channel,
        channelType: 0,
        botId: f.ids.bot,
        botAuthorized: true,
        actorAuthorized: true,
        actorKind: "human",
        botKind: "bot",
    }
    result = { type: "reserved", grant: { ...r.grant, moduleRevision: 3, generation: 2 } }
    assert.equal(
        (
            await Effect.runPromise(
                store.work({
                    serverId: f.ids.guild,
                    operation: { type: "reserve", binding: metadataLogBinding(r.grant), context },
                }),
            )
        ).type,
        "reserved",
    )
    result = { type: "claimed", claimed: true, grant: { ...r.grant, generation: 2 } }
    await assert.rejects(
        Effect.runPromise(
            store.work({
                serverId: f.ids.guild,
                operation: { type: "claim", binding: metadataLogBinding(r.grant), context, claimToken: "b".repeat(32) },
            }),
        ),
        /MetadataLogsStoreError/,
    )
})
test("metadata commands say why a record, a DM change or a post without a message cannot be handled", async () => {
    const r = state()
    r.store.work = () => Effect.succeed({ type: "work", records: [] })
    // The lookup of record 999999 finds nothing, and record 16 is a post whose send never returned a message
    const { messageId: _messageId, ...delivery } = r.record.delivery!
    r.store.query = (input) =>
        input.operation.type === "show" && input.operation.recordNo === 16
            ? Effect.succeed({ type: "record", record: { ...r.record, delivery: { ...delivery, state: "uncertain" } } })
            : Effect.fail(new MetadataLogsStoreError({ operation: "query", status: 404 }))
    r.store.manage = () =>
        Effect.fail(
            new MetadataLogsStoreError({
                operation: "manage",
                status: 409,
                code: "REFUSED",
                reason: "A post that is not confirmed yet cannot be forgotten",
            }),
        )
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store }),
                    ),
                    p = platform(bot)
                bot.rest.respond(`GET /users/${f.ids.user}`, { body: bot.fixtures.user({ bot: false, system: false }) })
                yield* bot.ready()
                const say = (content: string, dm = false) =>
                    Effect.gen(function* () {
                        yield* bot.emit(
                            "MESSAGE_CREATE",
                            bot.fixtures.message(
                                dm ? { guild_id: undefined, channel_id: p.dmId, content } : { content },
                            ),
                        )
                        const reply = yield* p.replies.next()
                        yield* bot.idle()
                        return (reply.body as { content: string }).content
                    })
                assert.equal(yield* say("!logs events show 999999"), "That record was not found. Check its number")
                assert.match(yield* say("!logs delivery reconcile 16"), /Record #16 has no message to check/)
                assert.equal(
                    yield* say("!logs metadata forget 16 confirm"),
                    "A post that is not confirmed yet cannot be forgotten",
                )
                assert.match(yield* say("!logs metadata module off", true), /configured in a server channel/)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
test("a metadata log change sent in a thread says which channels it works in and changes nothing", async () => {
    const r = state(),
        manage: MetadataLogsManageOperation[] = []
    r.store.manage = (input) => {
        manage.push(input.operation)
        return Effect.succeed({ duplicate: true })
    }
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store }),
                    ),
                    p = platform(bot),
                    thread = bot.fixtures.thread({ type: 11, parent_id: f.ids.channel })
                bot.rest.respond(`GET /users/${f.ids.user}`, { body: bot.fixtures.user({ bot: false, system: false }) })
                bot.rest.respond(`GET /channels/${thread.id}`, { body: thread })
                yield* bot.ready()
                yield* bot.emit(
                    "MESSAGE_CREATE",
                    bot.fixtures.message({ content: "!logs metadata module on", channel_id: thread.id }),
                )
                const reply = yield* p.replies.next()
                yield* bot.idle()
                assert.equal(
                    (reply.body as { content: string }).content,
                    "Use a text or announcement channel for this command. A thread, forum post or voice channel does not work. Nothing was changed",
                )
                assert.deepEqual(manage, [])
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
test("private report continuations page with next and print the fixed ! the DM accepts when the server uses another prefix", async () => {
    const r = state(),
        reads: MetadataLogsQueryOperation[] = []
    r.store.work = () => Effect.succeed({ type: "work", records: [] })
    r.store.query = (input) =>
        Effect.sync(() => {
            reads.push(input.operation)
            return input.operation.type === "list" && input.operation.beforeRecordNo === undefined
                ? ({ type: "records", records: [], nextBeforeRecordNo: 7 } as const)
                : ({ type: "records", records: [] } as const)
        })
    const general = prefixStore("?")
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store, general }),
                    ),
                    p = platform(bot)
                bot.rest.respond(`GET /users/${f.ids.user}`, { body: bot.fixtures.user({ bot: false, system: false }) })
                yield* bot.ready()
                const send = (content: string, dm = false) =>
                    Effect.gen(function* () {
                        yield* bot.emit(
                            "MESSAGE_CREATE",
                            bot.fixtures.message(
                                dm ? { guild_id: undefined, channel_id: p.dmId, content } : { content },
                            ),
                        )
                        const response = yield* p.replies.next()
                        if (!dm) {
                            const confirm = yield* p.replies.next()
                            assert.equal((confirm.body as { content: string }).content, "Details sent by DM")
                        }
                        yield* bot.idle()
                        assert.equal(response.path, `/channels/${p.dmId}/messages`)
                        return response.body as { content?: string; embeds?: { fields?: unknown[] }[] }
                    })
                assert.deepEqual((yield* send("?logs events list")).embeds![0]!.fields, [
                    { name: "Next", value: "`!logs events list next`" },
                ])
                assert.equal((yield* send("?logs events list next")).embeds![0]!.fields, undefined)
                assert.equal(
                    (yield* send("?logs events list next")).content,
                    "There is no next page to show. Send !logs events list to start the list again",
                )
                assert.deepEqual(reads, [{ type: "list" }, { type: "list", beforeRecordNo: 7 }])
                // The Next command is printed in the DM, so a list started in the server continues there
                assert.deepEqual((yield* send("?logs events list")).embeds![0]!.fields, [
                    { name: "Next", value: "`!logs events list next`" },
                ])
                assert.equal((yield* send("!logs events list next", true)).embeds![0]!.fields, undefined)
                assert.deepEqual(reads.at(-1), { type: "list", beforeRecordNo: 7 })
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
test("metadata changes read the current revisions right before the write", async () => {
    const r = state(),
        reads: MetadataLogsQueryOperation[] = [],
        writes: MetadataLogsManageOperation[] = []
    const settings: MetadataLogsSettings = {
        enabled: false,
        revision: 20,
        configRevision: 9,
        routes: metadataLogCategories.map((category, index) => ({ category, revision: index + 1, enabled: false })),
        eventRoutes: [],
        allChannels: false,
        webhookPosts: false,
        messageChannelIds: [],
        excludedChannelIds: [],
        retained: 0,
        capacity: 10000,
        retentionMs: 2592000000,
        suppressed: 0,
    }
    r.store.work = () => Effect.succeed({ type: "work", records: [] })
    r.store.query = (input) =>
        Effect.sync(() => {
            reads.push(input.operation)
            return { type: "settings", settings } as const
        })
    r.store.manage = (input) =>
        Effect.sync(() => {
            writes.push(input.operation)
            return { duplicate: true } as const
        })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store }),
                    ),
                    p = platform(bot)
                bot.rest.respond(`GET /users/${f.ids.user}`, { body: bot.fixtures.user({ bot: false, system: false }) })
                yield* bot.ready()
                for (const content of [
                    "!logs metadata module on",
                    `!logs metadata route security <#${f.ids.channel}> <@${f.ids.user}> on`,
                    "!logs metadata clear security",
                    `!logs metadata event member-add ${f.ids.channel} ${f.ids.user} on`,
                    "!logs metadata event member-remove off",
                    "!logs metadata inherit member-remove",
                    `!logs metadata channels ${f.ids.channel} none`,
                    // Without an owner the sender owns the route, and legacy audit maps to audit-entry override
                    `!logs metadata route audit <#${f.ids.channel}> on`,
                    `!logs metadata event member-add ${f.ids.channel} on`,
                    `!logs metadata channels all none`,
                ]) {
                    yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content }))
                    yield* p.replies.next()
                    yield* bot.idle()
                }
                assert.equal(reads.length, 10)
                assert(reads.every((read) => read.type === "settings"))
                const securityRevision = settings.routes.find((route) => route.category === "security")!.revision
                // Module and channel changes use the module revision, routes their own revision and event overrides the configuration revision
                assert.deepEqual(
                    writes.map((write) => {
                        const { recipientOwner: _owner, ...operation } = write as { recipientOwner?: unknown }
                        return operation
                    }),
                    [
                        { type: "module", enabled: true, expectedRevision: 20 },
                        {
                            type: "route",
                            category: "security",
                            channelId: f.ids.channel,
                            ownerId: f.ids.user,
                            enabled: true,
                            expectedRevision: securityRevision,
                        },
                        { type: "clear", category: "security", expectedRevision: securityRevision },
                        {
                            type: "event-route",
                            eventType: "member-add",
                            enabled: true,
                            channelId: f.ids.channel,
                            ownerId: f.ids.user,
                            expectedRevision: 9,
                        },
                        { type: "event-route", eventType: "member-remove", enabled: false, expectedRevision: 9 },
                        { type: "event-clear", eventType: "member-remove", expectedRevision: 9 },
                        {
                            type: "channels",
                            messageChannelIds: [f.ids.channel],
                            excludedChannelIds: [],
                            expectedRevision: 20,
                        },
                        {
                            type: "event-route",
                            eventType: "audit-entry",
                            channelId: f.ids.channel,
                            ownerId: f.ids.user,
                            enabled: true,
                            expectedRevision: 9,
                        },
                        {
                            type: "event-route",
                            eventType: "member-add",
                            enabled: true,
                            channelId: f.ids.channel,
                            ownerId: f.ids.user,
                            expectedRevision: 9,
                        },
                        {
                            type: "channels",
                            allChannels: true,
                            messageChannelIds: [],
                            excludedChannelIds: [],
                            expectedRevision: 20,
                        },
                    ],
                )
                assert.deepEqual(
                    writes.map((write) => "recipientOwner" in write),
                    [false, true, false, true, false, false, false, true, true, false],
                )
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
test("channel lists take one channel added or removed in chat, applied to the lists read right before the write", async () => {
    const r = state(),
        writes: MetadataLogsManageOperation[] = []
    const settings: MetadataLogsSettings = {
        enabled: true,
        revision: 20,
        configRevision: 9,
        routes: metadataLogCategories.map((category, index) => ({ category, revision: index + 1, enabled: false })),
        eventRoutes: [],
        allChannels: true,
        webhookPosts: false,
        messageChannelIds: [],
        excludedChannelIds: ["901"],
        retained: 0,
        capacity: 10000,
        retentionMs: 2592000000,
        suppressed: 0,
    }
    r.store.work = () => Effect.succeed({ type: "work", records: [] })
    r.store.query = () => Effect.sync(() => ({ type: "settings", settings: structuredClone(settings) }) as const)
    r.store.manage = (input) =>
        Effect.sync(() => {
            writes.push(input.operation)
            const op = input.operation
            if (op.type === "channels")
                Object.assign(settings, {
                    allChannels: op.allChannels ?? false,
                    messageChannelIds: op.messageChannelIds,
                    excludedChannelIds: op.excludedChannelIds,
                })
            return { duplicate: false, type: "settings", settings: structuredClone(settings) } as const
        })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store }),
                    ),
                    p = platform(bot)
                bot.rest.respond(`GET /users/${f.ids.user}`, { body: bot.fixtures.user({ bot: false, system: false }) })
                yield* bot.ready()
                const send = (content: string) =>
                    bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content })).pipe(
                        Effect.andThen(p.replies.next()),
                        Effect.tap(() => bot.idle()),
                        Effect.map((reply) => (reply.body as { content: string }).content),
                    )
                yield* send("!logs metadata exclude add 902,901")
                yield* send("!logs metadata exclude remove 901")
                assert.match(
                    yield* send("!logs metadata channels add 903"),
                    /^Message events come from every channel now, so there is no list to change/,
                )
                yield* send("!logs metadata channels 904 none")
                yield* send("!logs metadata channels add 905,904")
                yield* send("!logs metadata channels remove 904")
                assert.deepEqual(
                    writes.map((write) => {
                        const { expectedRevision: _revision, ...operation } = write as { expectedRevision?: number }
                        return operation
                    }),
                    [
                        {
                            type: "channels",
                            allChannels: true,
                            messageChannelIds: [],
                            excludedChannelIds: ["901", "902"],
                        },
                        { type: "channels", allChannels: true, messageChannelIds: [], excludedChannelIds: ["902"] },
                        { type: "channels", messageChannelIds: ["904"], excludedChannelIds: [] },
                        { type: "channels", messageChannelIds: ["904", "905"], excludedChannelIds: [] },
                        { type: "channels", messageChannelIds: ["905"], excludedChannelIds: [] },
                    ],
                )
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
test("a metadata change whose write fails gets a reply that says what to do", async () => {
    const r = state(),
        statuses: (number | null)[] = [409, 403, null]
    const settings: MetadataLogsSettings = {
        enabled: false,
        revision: 20,
        configRevision: 9,
        routes: metadataLogCategories.map((category, index) => ({ category, revision: index + 1, enabled: false })),
        eventRoutes: [],
        allChannels: false,
        webhookPosts: false,
        messageChannelIds: [],
        excludedChannelIds: [],
        retained: 0,
        capacity: 10000,
        retentionMs: 2592000000,
        suppressed: 0,
    }
    r.store.work = () => Effect.succeed({ type: "work", records: [] })
    r.store.query = () => Effect.succeed({ type: "settings", settings } as const)
    // A change between the read and the write answers 409, as do the other refusals this reply covers
    r.store.manage = () => Effect.fail(new MetadataLogsStoreError({ operation: "manage", status: statuses.shift()! }))
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store }),
                    ),
                    p = platform(bot)
                bot.rest.respond(`GET /users/${f.ids.user}`, { body: bot.fixtures.user({ bot: false, system: false }) })
                yield* bot.ready()
                const say = (content: string) =>
                    Effect.gen(function* () {
                        yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content }))
                        const response = yield* p.replies.next()
                        yield* bot.idle()
                        return (response.body as { content: string }).content
                    })
                assert.equal(
                    yield* say("!logs metadata module on"),
                    "Metadata log settings changed while this command ran. Check !logs metadata status, then send the command again",
                )
                assert.equal(
                    yield* say("!logs metadata module on"),
                    "Current permissions or server restrictions do not allow this metadata log change",
                )
                assert.equal(
                    yield* say("!logs metadata module on"),
                    "The metadata log change was not confirmed. Check !logs metadata status before another change",
                )
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
test("gateway admission pauses for a minute after the backend answers that logs are off, and a logs change resumes it", async () => {
    const r = state(),
        admissions: MetadataLogsAdmitRequest[] = []
    r.store.admit = (input) =>
        Effect.sync(() => {
            admissions.push(input)
            return { admitted: false, duplicate: false, reason: "disabled" } as const
        })
    r.store.work = () => Effect.succeed({ type: "work", records: [] })
    r.store.query = () => Effect.succeed({ type: "records", records: [] } as const)
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store }),
                    ),
                    p = platform(bot)
                bot.rest.respond(`GET /users/${f.ids.user}`, { body: bot.fixtures.user({ bot: false, system: false }) })
                yield* bot.ready()
                const role = () =>
                    bot
                        .emit("GUILD_ROLE_CREATE", { guild_id: f.ids.guild, role: bot.fixtures.role() })
                        .pipe(Effect.andThen(bot.idle()))
                yield* role()
                yield* role()
                assert.equal(admissions.length, 1)
                yield* TestClock.adjust("60 seconds")
                yield* role()
                assert.equal(admissions.length, 2)
                // Reading logs changes nothing, so the pause holds
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!logs events list" }))
                yield* p.replies.next()
                yield* p.replies.next()
                yield* bot.idle()
                yield* role()
                assert.equal(admissions.length, 2)
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!logs metadata module on" }))
                yield* p.replies.next()
                yield* bot.idle()
                yield* role()
                assert.equal(admissions.length, 3)
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
test("a disabled answer to an admission sent before a logs change does not pause admission again", async () => {
    const r = state(),
        admissions: MetadataLogsAdmitRequest[] = []
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const entered = yield* Deferred.make<void>(),
                    release = yield* Deferred.make<void>()
                r.store.admit = (input) =>
                    Effect.gen(function* () {
                        if (admissions.push(input) === 1) {
                            yield* Deferred.succeed(entered, undefined)
                            yield* Deferred.await(release)
                        }
                        return { admitted: false, duplicate: false, reason: "disabled" } as const
                    })
                const bot = yield* createTestBot({ token: "synthetic-metadata-recheck-token" })
                bot.rest.respond("GET /users/@me", { body: bot.fixtures.botUser() })
                yield* bot.ready()
                const admit = createMetadataGatewayAdmission(r.store, f.ids.guild, () => Effect.void)
                const leave = () => admit("guildMemberRemove", { guildId: f.ids.guild, userId: f.ids.user }, bot.client)
                const first = yield* leave().pipe(Effect.forkScoped({ startImmediately: true }))
                yield* Deferred.await(entered)
                // Logs are turned on while the older admission is still waiting for its answer
                yield* admit.recheck()
                yield* Deferred.succeed(release, undefined)
                yield* Fiber.join(first)
                yield* leave()
                assert.equal(admissions.length, 2)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
test("gateway admission pauses message events for a minute after the backend answers that no channel logs them", async () => {
    const r = state(),
        admissions: MetadataLogsAdmitRequest[] = []
    r.store.admit = (input) =>
        Effect.sync(() => {
            admissions.push(input)
            return { admitted: false, duplicate: false, reason: "messages-off" } as const
        })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: "synthetic-metadata-messages-token" })
                bot.rest.respond("GET /users/@me", { body: bot.fixtures.botUser() })
                bot.rest.respond(`GET /channels/${f.ids.channel}`, { body: bot.fixtures.channel() })
                yield* bot.ready()
                const admit = createMetadataGatewayAdmission(r.store, f.ids.guild, () => Effect.void)
                const edit = () =>
                    admit(
                        "messageUpdate",
                        {
                            guildId: f.ids.guild,
                            channelId: f.ids.channel,
                            id: f.nextId(),
                            author: { id: f.ids.user, isBot: false, isSystem: false },
                        },
                        bot.client,
                    )
                const leave = () => admit("guildMemberRemove", { guildId: f.ids.guild, userId: f.ids.user }, bot.client)
                yield* edit()
                yield* edit()
                // Other events still ask, because only message logging is off
                yield* leave()
                yield* leave()
                assert.equal(admissions.length, 3)
                yield* TestClock.adjust("60 seconds")
                yield* edit()
                assert.equal(admissions.length, 4)
                yield* admit.recheck()
                yield* edit()
                assert.equal(admissions.length, 5)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
test("thread creation, changes and deletion reach metadata logs, and a deleted forum counts the threads it took", async () => {
    const r = state(),
        admissions: MetadataLogsAdmitRequest[] = []
    // An answer other than disabled keeps every later event admitted
    r.store.admit = (input) =>
        Effect.sync(() => {
            admissions.push(input)
            return { admitted: false, duplicate: false, reason: "excluded" } as const
        })
    r.store.work = () => Effect.succeed({ type: "work", records: [] })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot(
                    createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store }),
                )
                const forum = bot.fixtures.forumChannel()
                const post = bot.fixtures.thread({ parent_id: forum.id, applied_tags: [] }),
                    joined = bot.fixtures.thread({ parent_id: forum.id }),
                    unseen = bot.fixtures.thread({ parent_id: forum.id })
                yield* bot.ready()
                // Each event type has its own handler queue, so the test waits for each event before the next
                yield* bot.emit("THREAD_CREATE", { ...post, newly_created: true })
                yield* bot.idle()
                // The bot joining an existing thread is not a creation
                yield* bot.emit("THREAD_CREATE", joined)
                yield* bot.idle()
                yield* bot.emit("THREAD_UPDATE", {
                    ...post,
                    name: "renamed",
                    applied_tags: [bot.fixtures.nextId()],
                    thread_metadata: { ...post.thread_metadata, archived: true, locked: true },
                })
                yield* bot.idle()
                // Without an earlier observation an update names no fields
                yield* bot.emit("THREAD_UPDATE", { ...unseen, name: "renamed" })
                yield* bot.idle()
                yield* bot.emit("THREAD_DELETE", {
                    id: joined.id,
                    guild_id: f.ids.guild,
                    parent_id: forum.id,
                    type: 11,
                })
                yield* bot.idle()
                yield* bot.emit("CHANNEL_DELETE", forum)
                yield* bot.idle()
                assert.deepEqual(
                    admissions.map(({ event: e }) => [
                        e.type,
                        e.resourceIds,
                        e.changedFields,
                        e.parentChannelId,
                        e.count,
                    ]),
                    [
                        ["thread-create", [post.id], [], forum.id, 1],
                        ["thread-update", [post.id], ["name", "archived", "locked", "tags"], forum.id, 1],
                        ["thread-update", [unseen.id], [], forum.id, 1],
                        ["thread-delete", [joined.id], [], forum.id, 1],
                        ["channel-delete", [forum.id], [], undefined, 1],
                        ["thread-delete", [post.id, unseen.id], [], forum.id, 2],
                    ],
                )
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
test("a thread update names no fields after the server became unavailable, a category changed or the connection dropped", async () => {
    const r = state(),
        admissions: MetadataLogsAdmitRequest[] = []
    r.store.admit = (input) =>
        Effect.sync(() => {
            admissions.push(input)
            return { admitted: false, duplicate: false, reason: "excluded" } as const
        })
    r.store.work = () => Effect.succeed({ type: "work", records: [] })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot(
                    createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store }),
                )
                const forum = bot.fixtures.forumChannel(),
                    post = bot.fixtures.thread({ parent_id: forum.id })
                yield* bot.ready()
                const rename = (name: string) =>
                    Effect.gen(function* () {
                        yield* bot.emit("THREAD_UPDATE", { ...post, name })
                        yield* bot.idle()
                    })
                yield* bot.emit("THREAD_CREATE", post)
                yield* bot.idle()
                yield* rename("first")
                // The doubt that forgets the threads: A server that went away, a changed category and a lost connection
                yield* bot.emit("GUILD_DELETE", { id: f.ids.guild, unavailable: true })
                yield* bot.idle()
                yield* rename("second")
                yield* bot.emit("CHANNEL_UPDATE", bot.fixtures.channel({ id: bot.fixtures.nextId(), type: 4 }))
                yield* bot.idle()
                yield* rename("third")
                yield* bot.disconnect()
                yield* TestClock.adjust("2 minutes")
                yield* bot.idle()
                yield* rename("fourth")
                yield* rename("fifth")
                assert.deepEqual(
                    admissions
                        .filter(({ event }) => event.type === "thread-update")
                        .map(({ event }) => event.changedFields),
                    [["name"], [], [], [], ["name"]],
                )
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
test("a thread the bot only read from Fluxer still names what its next update changed", async () => {
    const r = state(),
        admissions: MetadataLogsAdmitRequest[] = []
    r.store.admit = (input) =>
        Effect.sync(() => {
            admissions.push(input)
            return { admitted: false, duplicate: false, reason: "excluded" } as const
        })
    r.store.work = () => Effect.succeed({ type: "work", records: [] })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot(
                    createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store }),
                )
                const forum = bot.fixtures.forumChannel(),
                    post = bot.fixtures.thread({ parent_id: forum.id })
                bot.rest.respond(`GET /channels/${post.id}`, { body: post })
                yield* bot.ready()
                assert.equal(yield* readChannelParent(bot.client, post.id), forum.id)
                yield* bot.emit("THREAD_UPDATE", { ...post, name: "renamed" })
                yield* bot.idle()
                assert.deepEqual(
                    admissions.map(({ event }) => [event.type, event.changedFields]),
                    [["thread-update", ["name"]]],
                )
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
test("threads a server starts with are learned when the bot reads them, so an update and a deleted forum are fully accounted", async () => {
    const r = state(),
        admissions: MetadataLogsAdmitRequest[] = []
    r.store.admit = (input) =>
        Effect.sync(() => {
            admissions.push(input)
            return { admitted: false, duplicate: false, reason: "excluded" } as const
        })
    r.store.work = () => Effect.succeed({ type: "work", records: [] })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot(
                    createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store }),
                )
                const forum = bot.fixtures.forumChannel(),
                    first = bot.fixtures.thread({ parent_id: forum.id }),
                    second = bot.fixtures.thread({ parent_id: forum.id })
                yield* bot.ready()
                yield* bot.emit(
                    "GUILD_CREATE",
                    bot.fixtures.guildCreate({ channels: [forum], threads: [first, second] }),
                )
                yield* bot.idle()
                // Both come from the SDK's cache, which the server's own thread list filled
                for (const thread of [first, second])
                    assert.equal(yield* readChannelParent(bot.client, thread.id), forum.id)
                yield* bot.emit("THREAD_UPDATE", { ...first, name: "renamed" })
                yield* bot.idle()
                yield* bot.emit("CHANNEL_DELETE", forum)
                yield* bot.idle()
                assert.deepEqual(
                    admissions.map(({ event }) => [event.type, event.changedFields, event.count]),
                    [
                        ["thread-update", ["name"], 1],
                        ["channel-delete", [], 1],
                        ["thread-delete", [], 2],
                    ],
                )
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
test("a thread read that overlapped a forget is used but not remembered", async () => {
    const r = state(),
        admissions: MetadataLogsAdmitRequest[] = []
    r.store.admit = (input) =>
        Effect.sync(() => {
            admissions.push(input)
            return { admitted: false, duplicate: false, reason: "excluded" } as const
        })
    r.store.work = () => Effect.succeed({ type: "work", records: [] })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot(
                    createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store }),
                )
                const forum = bot.fixtures.forumChannel(),
                    post = bot.fixtures.thread({ parent_id: forum.id })
                let release!: () => void
                const gate = new Promise<void>((resolve) => {
                    release = resolve
                })
                const route = bot.rest.respond(`GET /channels/${post.id}`, async () => {
                    await gate
                    return { body: post }
                })
                yield* bot.ready()
                const read = yield* Effect.forkChild(readChannelParent(bot.client, post.id))
                yield* route.next()
                yield* bot.emit("GUILD_DELETE", { id: f.ids.guild, unavailable: true })
                release()
                assert.equal(yield* Fiber.join(read), forum.id)
                yield* bot.emit("THREAD_UPDATE", { ...post, name: "renamed" })
                yield* bot.idle()
                assert.deepEqual(
                    admissions.map(({ event }) => [event.type, event.changedFields]),
                    [["thread-update", []]],
                )
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
test("message events from a thread carry its parent channel, read once per thread and never for bot messages", async () => {
    const r = state(),
        admissions: MetadataLogsAdmitRequest[] = []
    r.store.admit = (input) =>
        Effect.sync(() => {
            admissions.push(input)
            return { admitted: false, duplicate: false, reason: "excluded" } as const
        })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({
                    token: "synthetic-metadata-thread-token",
                    cache: { channels: true },
                })
                const thread = bot.fixtures.thread(),
                    other = bot.fixtures.thread()
                const reads = bot.rest.respond(`GET /channels/${thread.id}`, { body: thread }),
                    otherReads = bot.rest.respond(`GET /channels/${other.id}`, { body: other })
                bot.rest.respond("GET /users/@me", { body: bot.fixtures.botUser() })
                yield* bot.ready()
                const admit = createMetadataGatewayAdmission(r.store, f.ids.guild, () => Effect.void)
                for (const id of [f.nextId(), f.nextId()])
                    yield* admit("messageDelete", { id, channelId: thread.id, guildId: f.ids.guild }, bot.client)
                yield* admit(
                    "messageUpdate",
                    {
                        id: f.nextId(),
                        channelId: other.id,
                        guildId: f.ids.guild,
                        author: { id: f.ids.bot, isBot: true },
                    },
                    bot.client,
                )
                assert.deepEqual(
                    admissions.map((a) => [a.event.channelId, a.event.parentChannelId]),
                    [
                        [thread.id, bot.fixtures.ids.channel],
                        [thread.id, bot.fixtures.ids.channel],
                    ],
                )
                assert.equal(reads.requests().length, 1)
                assert.equal(otherReads.requests().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

type Embed = { title?: string; description?: string; fields?: { name: string; value: string }[] }
type Body = { content?: string; embeds?: Embed[] }
/** The owner's limits for one reply: About 10 rendered lines, at most 8 fields and 3 commands, and no event codes, internal words or ISO times. A list page may add its hint and Next */
function assertShort(body: Body, lines = 10) {
    const embed = body.embeds?.[0],
        text =
            body.content ??
            [embed?.description, ...(embed?.fields ?? []).map((field) => `${field.name}: ${field.value}`)]
                .filter(Boolean)
                .join("\n")
    assert((embed?.fields?.length ?? 0) <= 8, text)
    assert((body.content ? 0 : 1) + text.split("\n").length <= lines, text)
    assert((text.match(/`[^`]+`/g) ?? []).length <= 3, text)
    assert.doesNotMatch(text, /\d{4}-\d\d-\d\dT|audit-entry|member-|backend|revision|Refused|Skipped|Ticket slots/)
    return text
}
const mentions = (ids: readonly string[]) => ids.map((id) => `<#${id}>`).join(", ")
/** Every category and every second event override routed to its own channel, with full message channel lists and a nearly full store */
function crowdedSettings() {
    // IDs far above every fixture counter, so no test bot's own channels, users or messages can share one of them
    let next = BigInt(f.ids.guild) + 1_000_000n
    const id = () => String(next++),
        destinations = Array.from({ length: 31 }, id),
        ids = (count: number) => Array.from({ length: count }, id)
    const settings: MetadataLogsSettings = {
        enabled: true,
        revision: 1,
        configRevision: 1,
        routes: metadataLogGroupCategories.map((category, i) => ({
            category,
            revision: 1,
            enabled: true,
            channelId: destinations[i]!,
            ownerId: f.ids.user,
        })),
        eventRoutes: metadataLogEventSelectors.map((eventType, i) =>
            i % 2
                ? { eventType, revision: 1, enabled: false }
                : { eventType, revision: 1, enabled: true, channelId: destinations[8 + i / 2]!, ownerId: f.ids.user },
        ),
        allChannels: false,
        webhookPosts: false,
        messageChannelIds: ids(50),
        excludedChannelIds: ids(50),
        retained: 9500,
        capacity: 10000,
        retentionMs: 2592000000,
        suppressed: 900,
    }
    return { settings, destinations }
}
/**
 * A bot that answers metadata reads from fixed results. NeonFlux may only view channels. The first 20 log channels exist, the next 5
 * belong to another server and Fluxer answers that the rest do not exist
 */
function reportBot(
    results: (operation: MetadataLogsQueryOperation) => MetadataLogsQueryResult,
    destinations: readonly string[],
    style: "embed" | "text" = "embed",
    botPermissions: bigint = Permissions.ViewChannel,
) {
    const r = state()
    r.store.work = () => Effect.succeed({ type: "work", records: [] })
    r.store.query = (input) => Effect.sync(() => results(input.operation))
    const general: GeneralSettingsStore = {
        get: () => Effect.succeed({ prefix: "!", replyStyle: style, revision: 1 }),
        set: () => Effect.die("unused"),
        nickname: () => Effect.die("unused"),
        setNickname: () => Effect.die("unused"),
        recordNickname: () => Effect.die("unused"),
    }
    return Effect.gen(function* () {
        yield* TestClock.setTime(now)
        const bot = yield* createTestBot(
                createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store, general }),
            ),
            p = platform(bot, { botPermissions })
        bot.rest.respond(`GET /users/${f.ids.user}`, { body: bot.fixtures.user({ bot: false, system: false }) })
        for (const id of destinations.slice(0, 20))
            bot.rest.respond(`GET /channels/${id}`, { body: bot.fixtures.channel({ id }) })
        const elsewhere = bot.fixtures.nextId()
        for (const id of destinations.slice(20, 25))
            bot.rest.respond(`GET /channels/${id}`, { body: bot.fixtures.channel({ id, guild_id: elsewhere }) })
        for (const id of destinations.slice(25))
            bot.rest.respond(`GET /channels/${id}`, {
                status: 404,
                body: { code: "UNKNOWN_CHANNEL", message: "Unknown Channel" },
            })
        yield* bot.ready()
        // Status, categories, overrides and counters sent in a server channel answer there, and the rest by DM
        const send = (content: string, dm = false) =>
            Effect.gen(function* () {
                const before = p.replies.requests().length
                const message = bot.fixtures.message(
                    dm ? { guild_id: undefined, channel_id: p.dmId, content } : { content },
                )
                yield* bot.emit("MESSAGE_CREATE", message)
                const response = yield* p.replies.next()
                const here = !dm && /^!logs (metadata (status|categories|overrides)|counters)/.test(content)
                if (!here && !dm) {
                    const confirm = yield* p.replies.next()
                    assert.equal(confirm.path, `/channels/${message.channel_id}/messages`)
                    assert.equal((confirm.body as { content: string }).content, "Details sent by DM")
                }
                yield* bot.idle()
                assert.equal(response.path, `/channels/${here ? message.channel_id : p.dmId}/messages`)
                assert.equal(p.replies.requests().length, before + (!here && !dm ? 2 : 1))
                return response.body as Body
            })
        return { bot, send }
    })
}

test("metadata status stays a short summary with every category and override routed and most log channels failing", async () => {
    for (const style of ["embed", "text"] as const) {
        const { settings, destinations } = crowdedSettings()
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const { bot, send } = yield* reportBot(() => ({ type: "settings", settings }), destinations, style)
                    const body = yield* send("!logs metadata status"),
                        text = assertShort(body)
                    const summary =
                        "On. 8 of 8 categories post to a channel. 6 log channels no longer exist. 20 log channels lack permissions"
                    const note =
                        "Send `!logs metadata categories` for each category and `!logs metadata overrides` for event overrides"
                    const fields = [
                        [
                            "Event overrides",
                            `${metadataLogEventSelectors.length}, ${Math.floor(metadataLogEventSelectors.length / 2)} turned off`,
                        ],
                        ["Message events", "From 50 channels, 50 excluded"],
                        ["Channels that no longer exist", `${mentions(destinations.slice(25, 30))} and 1 more`],
                        ["NeonFlux lacks permissions in", `${mentions(destinations.slice(0, 5))} and 15 more`],
                        ["Could not check permissions in", mentions(destinations.slice(20, 25))],
                        ["Stored events", "9500 of 10000. The oldest are removed when full"],
                    ] as const
                    if (style === "embed")
                        assert.deepEqual(body.embeds, [
                            {
                                color: 0x5560e6,
                                title: "Metadata logs",
                                description: `${summary}\n${note}`,
                                fields: fields.map(([name, value]) => ({ name, value })),
                            },
                        ])
                    else
                        assert.equal(
                            body.content,
                            [
                                "**Metadata logs**",
                                summary,
                                note,
                                ...fields.map(([name, value]) => `**${name}:** ${value}`),
                            ].join("\n"),
                        )
                    assert.doesNotMatch(text, /Recent events/)
                    assert.equal(bot.failures().length, 0)
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        )
    }
})

test("metadata status of a quiet server shows only the state, message events and the details command", async () => {
    const settings: MetadataLogsSettings = {
        ...crowdedSettings().settings,
        enabled: false,
        routes: metadataLogGroupCategories.map((category) => ({ category, revision: 1, enabled: false })),
        eventRoutes: [],
        allChannels: false,
        webhookPosts: false,
        messageChannelIds: [],
        excludedChannelIds: [],
        retained: 7999,
    }
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const { send } = yield* reportBot(() => ({ type: "settings", settings }), [])
                assert.deepEqual((yield* send("!logs metadata status")).embeds, [
                    {
                        color: 0x5560e6,
                        title: "Metadata logs",
                        description:
                            "Off. When on, 0 of 8 categories post to a channel\nSend `!logs metadata categories` for each category",
                        fields: [{ name: "Message events", value: "From no channels yet" }],
                    },
                ])
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("metadata categories and event overrides show plain labels in their own reports, and overrides page at 10", async () => {
    const { settings, destinations } = crowdedSettings()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const { bot, send } = yield* reportBot(() => ({ type: "settings", settings }), destinations)
                const categories = yield* send("!logs metadata categories")
                assertShort(categories)
                assert.deepEqual(categories.embeds, [
                    {
                        color: 0x5560e6,
                        title: "Metadata log categories",
                        description: [
                            ...metadataLogGroupCategories.map(
                                (category, i) =>
                                    `**${category[0]!.toUpperCase()}${category.slice(1)}**: On in <#${destinations[i]}>, owner <@${f.ids.user}>. NeonFlux lacks Send messages, Embed links, Read message history`,
                            ),
                            "Change one with `!logs metadata route <category> <channel> [owner] on|off`",
                        ].join("\n"),
                    },
                ])
                const pages: Body[] = [yield* send("!logs metadata overrides")]
                // A list started in a server channel continues there
                const pageCount = Math.ceil(metadataLogEventSelectors.length / 10)
                for (let i = 1; i < pageCount; i++) pages.push(yield* send("!logs metadata overrides next"))
                const lines = pages.map((page) => page.embeds![0]!.description!.split("\n").slice(0, -1))
                // A list page shows 10 entries, the hint to remove one and Next
                for (const page of pages) assertShort(page, 13)
                assert.deepEqual(
                    lines.map((page) => page.length),
                    Array.from({ length: pageCount }, (_, i) =>
                        i < pageCount - 1 ? 10 : metadataLogEventSelectors.length - 10 * (pageCount - 1),
                    ),
                )
                assert.deepEqual(lines[0]!.slice(0, 2), [
                    `**Member joined**: On in <#${destinations[8]}>, owner <@${f.ids.user}>`,
                    "**Member changed**: Off, so it never posts",
                ])
                for (const label of ["Security alert action", "Audit: Server changed", "Webhook message edited"])
                    assert.ok(
                        lines.flat().some((line) => line.startsWith(`**${label}**: `)),
                        label,
                    )
                assert.equal(
                    pages[0]!.embeds![0]!.description!.split("\n").at(-1),
                    "Send `!logs metadata inherit <event>` to remove one",
                )
                assert.deepEqual(
                    pages.map((page) => page.embeds![0]!.fields),
                    [
                        ...Array(pageCount - 1).fill([{ name: "Next", value: "`!logs metadata overrides next`" }]),
                        undefined,
                    ],
                )
                assert.equal(
                    (yield* send("!logs metadata overrides next")).content,
                    "There is no next page to show. Send !logs metadata overrides to start the list again",
                )
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("metadata reports name Read message history, which delivery needs, when it is the only permission missing", async () => {
    const { settings, destinations } = crowdedSettings(),
        postOnly = Permissions.ViewChannel | Permissions.SendMessages | Permissions.EmbedLinks
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const { send } = yield* reportBot(
                    () => ({ type: "settings", settings }),
                    destinations,
                    "embed",
                    postOnly,
                )
                const categories = yield* send("!logs metadata categories")
                assert.match(categories.embeds![0]!.description!, /NeonFlux lacks Read message history\n/)
                assert.doesNotMatch(categories.embeds![0]!.description!, /NeonFlux can post/)
                const status = yield* send("!logs metadata status")
                assert.match(JSON.stringify(status.embeds), /20 log channels lack permissions/)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("event lists, a record and the counters use plain labels and short replies", async () => {
    const r = state(),
        when = `<t:${Math.floor(now / 1000)}:R>`
    const audit = projectMetadataEvent(
        "guildAuditLogEntryCreate",
        { guildId: f.ids.guild, id: f.nextId(), userId: f.ids.user, targetId: f.nextId(), actionType: 22 },
        { serverId: f.ids.guild, observedAt: now, sessionId: "a".repeat(32), sequence: 4 },
    )!
    const records = Array.from({ length: 10 }, (_, i): MetadataLogsRecord => ({
        ...r.record,
        recordNo: 20 - i,
        event: i % 2 ? audit : r.record.event,
    }))
    const uncertain: MetadataLogsRecord = {
        ...records[1]!,
        delivery: { ...r.record.delivery!, recordNo: 19, state: "uncertain" },
    }
    const gone: MetadataLogsRecord = {
        ...records[2]!,
        delivery: { ...r.record.delivery!, recordNo: 18, state: "failed", noDispatch: true, problem: "channel" },
    }
    const counters: MetadataLogsCounters = {
        activeTicketSlots: 3,
        retainedModerationCases: 12,
        retainedMetadataRecords: 9500,
        categories: {
            membership: 9000,
            resources: 100,
            messages: 100,
            audit: 100,
            moderation: 0,
            settings: 100,
            operations: 50,
            security: 50,
            voice: 0,
        },
        queued: 4,
        reserved: 1,
        failed: 2,
        uncertain: 3,
        suppressed: 900,
        definitions: {
            tickets: "Active slots including reserved and recovery work",
            moderation: "Retained manual, event and critical cases",
            metadata: "Retained admitted records, not unique causal actions",
            deliveries: "Current delivery states, independent of event admission",
        },
    }
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const { bot, send } = yield* reportBot(
                    (operation) =>
                        operation.type === "list"
                            ? { type: "records", records, nextBeforeRecordNo: 11 }
                            : operation.type === "counters"
                              ? { type: "counters", counters }
                              : {
                                    type: "record",
                                    record: operation.type === "show" && operation.recordNo === 18 ? gone : uncertain,
                                },
                    [],
                )
                const list = yield* send("!logs events list")
                assertShort(list, 13)
                assert.deepEqual(list.embeds, [
                    {
                        color: 0x5560e6,
                        title: "Metadata events",
                        description: records
                            .map(
                                (record, i) =>
                                    `**#${record.recordNo}** ${i % 2 ? `Audit: Member banned by <@${f.ids.user}>` : "Member departed"}, ${when}`,
                            )
                            .join("\n"),
                        fields: [
                            { name: "Details", value: "`!logs events show <record>`" },
                            { name: "Next", value: "`!logs events list next`" },
                        ],
                    },
                ])
                const record = yield* send("!logs events show 19")
                assertShort(record)
                assert.deepEqual(record.embeds![0]!.fields, [
                    { name: "Event", value: "Audit: Member banned" },
                    { name: "By", value: `<@${f.ids.user}>` },
                    { name: "When", value: when },
                    {
                        name: "Log post",
                        value: `Not confirmed yet in <#${f.ids.channel}>. Run \`!logs delivery reconcile 19\` to check it`,
                    },
                ])
                // A post whose log channel no longer exists is never tried again and names where to choose another channel
                const missing = yield* send("!logs events show 18")
                assertShort(missing)
                assert.deepEqual(missing.embeds![0]!.fields!.at(-1), {
                    name: "Log post",
                    value: `Not sent, because <#${f.ids.channel}> no longer exists. Send \`!logs metadata categories\` to choose another channel`,
                })
                const report = yield* send("!logs counters")
                assertShort(report)
                assert.deepEqual(report.embeds, [
                    {
                        color: 0x5560e6,
                        title: "Log counters",
                        description: "`!logs metadata status` names log channels NeonFlux cannot post in",
                        fields: [
                            { name: "Open tickets", value: "3" },
                            { name: "Moderation cases stored", value: "12" },
                            {
                                name: "Metadata events stored",
                                value: "9500: Membership 9000, Resources 100, Messages 100, Audit 100, Settings 100, Operations 50, Security 50",
                            },
                            { name: "Log posts", value: "4 waiting, 1 posting, 2 failed, 3 not confirmed" },
                        ],
                    },
                ])
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("event override changes name the event in plain words", async () => {
    const r = state(),
        settings: MetadataLogsSettings = { ...crowdedSettings().settings, eventRoutes: [] }
    r.store.work = () => Effect.succeed({ type: "work", records: [] })
    r.store.query = () => Effect.succeed({ type: "settings", settings } as const)
    r.store.manage = () => Effect.succeed({ duplicate: false, type: "settings", settings } as const)
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store }),
                    ),
                    p = platform(bot)
                bot.rest.respond(`GET /users/${f.ids.user}`, { body: bot.fixtures.user({ bot: false, system: false }) })
                yield* bot.ready()
                const say = (content: string) =>
                    Effect.gen(function* () {
                        yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content }))
                        const response = yield* p.replies.next()
                        yield* bot.idle()
                        return (response.body as { content: string }).content
                    })
                assert.equal(
                    yield* say(`!logs metadata event audit-entry:20 ${f.ids.channel} ${f.ids.user} on`),
                    `**Audit: Member kicked** events now post in <#${f.ids.channel}>, owner <@${f.ids.user}>`,
                )
                assert.equal(
                    yield* say("!logs metadata event member-remove off"),
                    "**Member departed** events are now off",
                )
                assert.equal(
                    yield* say("!logs metadata inherit member-remove"),
                    "**Member departed** events now follow their category again",
                )
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("a created then edited message and a changed member admit their earlier values once message events reach a log channel", async () => {
    const r = state(),
        admissions: MetadataLogsAdmitRequest[] = []
    r.store.admit = (input) =>
        Effect.sync(() => {
            admissions.push(input)
            return { admitted: true, duplicate: false, record: r.record } as const
        })
    r.store.work = () => Effect.succeed({ type: "work", records: [] })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot(
                    createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store }),
                )
                yield* bot.ready()
                const author = bot.fixtures.user({ bot: false, system: false })
                const message = bot.fixtures.message({ author, content: "first text" })
                // Message events read their channel's parent once
                bot.rest.respond(`GET /channels/${message.channel_id}`, {
                    body: bot.fixtures.channel({ id: message.channel_id }),
                })
                bot.rest.respond("GET /users/@me", { body: bot.fixtures.botUser() })
                const edited = (content: string, at: string) => ({
                    ...message,
                    content,
                    edited_timestamp: at,
                })
                // Before any admitted message event the process keeps no text
                yield* bot.emit("MESSAGE_CREATE", message)
                yield* bot.idle()
                yield* bot.emit("MESSAGE_UPDATE", edited("second text", "2026-10-04T20:00:01.000Z"))
                yield* bot.idle()
                yield* bot.emit("MESSAGE_UPDATE", edited("third text", "2026-10-04T20:00:02.000Z"))
                yield* bot.idle()
                yield* bot.emit("MESSAGE_DELETE", {
                    id: message.id,
                    channel_id: message.channel_id,
                    guild_id: f.ids.guild,
                })
                yield* bot.idle()
                const messages = admissions.filter(({ event }) => event.category === "messages")
                assert.deepEqual(
                    admissions.map(({ event }) => event.type),
                    ["message-update", "message-update", "message-delete"],
                )
                assert.deepEqual(
                    messages.map(({ event }) => event.details),
                    [
                        { authorId: author.id, earlierUnknown: true, text: "second text" },
                        { authorId: author.id, before: "second text", text: "third text" },
                        { authorId: author.id, text: "third text" },
                    ],
                )
                // A member NeonFlux saw join names what changed, and the bot never borrows an actor
                const joined = bot.fixtures.member({ user: author, nick: "Old" })
                yield* bot.emit("GUILD_MEMBER_ADD", { ...joined, guild_id: f.ids.guild })
                yield* bot.idle()
                yield* bot.emit("GUILD_MEMBER_UPDATE", { ...joined, nick: "New", guild_id: f.ids.guild })
                yield* bot.idle()
                const update = admissions.find(({ event }) => event.type === "member-update")!.event
                assert.deepEqual(update.changedFields, ["nickname"])
                assert.deepEqual(update.details, { changes: [{ field: "nickname", before: "Old", after: "New" }] })
                assert.deepEqual(update.actor, { kind: "unknown" })
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("a server that logs message events keeps message text from its start, so the first edit after a restart shows the earlier text", async () => {
    for (const logged of [true, false]) {
        const r = state(),
            admissions: MetadataLogsAdmitRequest[] = [],
            asked: string[] = []
        r.store.admit = (input) =>
            Effect.sync(() => {
                admissions.push(input)
                return { admitted: true, duplicate: false, record: r.record } as const
            })
        r.store.work = (input) =>
            Effect.sync(() => {
                asked.push(input.operation.type)
                return input.operation.type === "messages"
                    ? ({ type: "messages", logged, webhookPosts: false } as const)
                    : ({ type: "work", records: [] } as const)
            })
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    yield* TestClock.setTime(now)
                    const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store }),
                    )
                    yield* bot.ready()
                    const author = bot.fixtures.user({ bot: false, system: false })
                    const message = bot.fixtures.message({ author, content: "first text" })
                    bot.rest.respond(`GET /channels/${message.channel_id}`, {
                        body: bot.fixtures.channel({ id: message.channel_id }),
                    })
                    bot.rest.respond("GET /users/@me", { body: bot.fixtures.botUser() })
                    yield* bot.emit("MESSAGE_CREATE", message)
                    yield* bot.idle()
                    yield* bot.emit("MESSAGE_UPDATE", {
                        ...message,
                        content: "second text",
                        edited_timestamp: "2026-10-04T20:00:01.000Z",
                    })
                    yield* bot.idle()
                    // One read at the server's start, before any message event
                    assert.deepEqual(
                        asked.filter((type) => type === "messages"),
                        ["messages"],
                    )
                    assert.deepEqual(
                        admissions
                            .filter(({ event }) => event.category === "messages")
                            .map(({ event }) => event.details),
                        [
                            logged
                                ? { authorId: author.id, before: "first text", text: "second text" }
                                : { authorId: author.id, earlierUnknown: true, text: "second text" },
                        ],
                        `logged ${logged}`,
                    )
                    assert.equal(bot.failures().length, 0)
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        )
    }
})

test("reading logs keeps the message text, and a logs change keeps it only while message events are still logged", async () => {
    const r = state(),
        admissions: MetadataLogsAdmitRequest[] = [],
        asked: string[] = []
    let logged = true
    const settings: MetadataLogsSettings = {
        enabled: true,
        revision: 20,
        configRevision: 9,
        routes: metadataLogCategories.map((category, index) => ({ category, revision: index + 1, enabled: false })),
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
    r.store.query = () => Effect.sync(() => ({ type: "settings", settings: structuredClone(settings) }) as const)
    r.store.manage = () => Effect.succeed({ duplicate: true })
    r.store.admit = (input) =>
        Effect.sync(() => {
            admissions.push(input)
            return { admitted: true, duplicate: false, record: r.record } as const
        })
    r.store.work = (input) =>
        Effect.sync(() => {
            asked.push(input.operation.type)
            return input.operation.type === "messages"
                ? ({ type: "messages", logged, webhookPosts: false } as const)
                : ({ type: "work", records: [] } as const)
        })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store }),
                    ),
                    p = platform(bot)
                bot.rest.respond(`GET /users/${f.ids.user}`, { body: bot.fixtures.user({ bot: false, system: false }) })
                bot.rest.respond("GET /users/@me", { body: bot.fixtures.botUser() })
                yield* bot.ready()
                const author = bot.fixtures.user({ bot: false, system: false })
                const message = bot.fixtures.message({ author, content: "first text" })
                bot.rest.respond(`GET /channels/${message.channel_id}`, {
                    body: bot.fixtures.channel({ id: message.channel_id }),
                })
                const say = (content: string) =>
                    bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content })).pipe(
                        Effect.andThen(p.replies.next()),
                        Effect.tap(() => bot.idle()),
                    )
                const edit = (content: string, at: string) =>
                    bot
                        .emit("MESSAGE_UPDATE", { ...message, content, edited_timestamp: at })
                        .pipe(Effect.andThen(bot.idle()))
                yield* bot.emit("MESSAGE_CREATE", message)
                yield* bot.idle()
                for (const read of [
                    "!logs metadata status",
                    "!logs metadata categories",
                    "!logs metadata help",
                    "!logs metadata nothing",
                ])
                    yield* say(read)
                yield* edit("second text", "2026-10-04T20:00:01.000Z")
                // Message events are no longer logged once the change is made, so its recheck forgets the text
                logged = false
                yield* say("!logs metadata module on")
                yield* edit("third text", "2026-10-04T20:00:02.000Z")
                assert.deepEqual(
                    asked.filter((type) => type === "messages"),
                    ["messages", "messages"],
                )
                assert.deepEqual(
                    admissions.map(({ event }) => event.details),
                    [
                        { authorId: author.id, before: "first text", text: "second text" },
                        { authorId: author.id, earlierUnknown: true, text: "third text" },
                    ],
                )
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("only the latest messages read decides, a failed read at a start keeps nothing and one after a change keeps what was kept", async () => {
    const r = state()
    const answers: Effect.Effect<MetadataLogsWorkResult, MetadataLogsStoreError>[] = []
    r.store.work = () => answers.shift()!
    const failed = Effect.fail(new MetadataLogsStoreError({ operation: "work", status: 503 }))
    const answer = (logged: boolean) => Effect.succeed({ type: "messages", logged, webhookPosts: false } as const)
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: "synthetic-metadata-read-token" })
                bot.rest.respond("GET /users/@me", { body: bot.fixtures.botUser() })
                yield* bot.ready()
                const memory = messageRevisionsOf(bot.client)
                let sequence = 0
                // Whether the memory keeps the text of a message it sees now
                const keeps = () => {
                    const id = f.nextId(),
                        seen = {
                            id,
                            channelId: f.ids.channel,
                            guildId: f.ids.guild,
                            content: "synthetic text",
                            embeds: [],
                            attachments: [],
                            stickers: [],
                            author: { id: f.ids.user, username: "Synthetic author", isBot: false },
                            editedAt: null,
                            pinned: false,
                            flags: 0,
                        } as unknown as Message
                    memory.created(seen)
                    return (
                        memory.changed({ ...seen, editedAt: `2026-10-04T20:00:0${++sequence}.000Z` } as Message)
                            .previous?.text !== undefined
                    )
                }
                const admit = createMetadataGatewayAdmission(r.store, f.ids.guild, () => Effect.void)
                memory.keepText(f.ids.guild, true)
                answers.push(failed)
                yield* admit.start(bot.client)
                assert.equal(keeps(), false, "a failed read at a start keeps nothing")
                answers.push(answer(true))
                yield* admit.start(bot.client)
                assert.equal(keeps(), true)
                answers.push(failed)
                yield* admit.recheck()
                assert.equal(keeps(), true, "a failed read after a change keeps what was kept")
                answers.push(answer(false))
                yield* admit.recheck()
                assert.equal(keeps(), false)
                // A change made while the start read waits is answered by its own read, which wins
                const entered = yield* Deferred.make<void>(),
                    release = yield* Deferred.make<void>()
                answers.push(
                    Deferred.succeed(entered, undefined).pipe(
                        Effect.andThen(Deferred.await(release)),
                        Effect.andThen(answer(true)),
                    ),
                    answer(false),
                )
                const starting = yield* admit.start(bot.client).pipe(Effect.forkScoped({ startImmediately: true }))
                yield* Deferred.await(entered)
                yield* admit.recheck()
                yield* Deferred.succeed(release, undefined)
                yield* Fiber.join(starting)
                assert.equal(keeps(), false, "the start read answered after the change")
                // An admission answering that message events are off forgets the text at once
                answers.push(answer(true))
                yield* admit.start(bot.client)
                assert.equal(keeps(), true)
                r.store.admit = () => Effect.succeed({ admitted: false, duplicate: false, reason: "messages-off" })
                bot.rest.respond(`GET /channels/${f.ids.channel}`, { body: bot.fixtures.channel() })
                yield* admit(
                    "messageUpdate",
                    {
                        guildId: f.ids.guild,
                        channelId: f.ids.channel,
                        id: f.nextId(),
                        author: { id: f.ids.user, isBot: false, isSystem: false },
                    },
                    bot.client,
                )
                assert.equal(keeps(), false, "messages-off forgets")
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("an admission answered after a recheck leaves the message text setting to the recheck, in both orders", async () => {
    const r = state()
    const reads: boolean[] = []
    r.store.work = () => Effect.succeed({ type: "messages", logged: reads.shift()!, webhookPosts: false } as const)
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: "synthetic-metadata-admission-race-token" })
                bot.rest.respond("GET /users/@me", { body: bot.fixtures.botUser() })
                bot.rest.respond(`GET /channels/${f.ids.channel}`, { body: bot.fixtures.channel() })
                yield* bot.ready()
                const memory = messageRevisionsOf(bot.client)
                let sequence = 0
                // Whether the memory keeps the text of a message it sees now
                const keeps = () => {
                    const seen = {
                        id: f.nextId(),
                        channelId: f.ids.channel,
                        guildId: f.ids.guild,
                        content: "synthetic text",
                        embeds: [],
                        attachments: [],
                        stickers: [],
                        author: { id: f.ids.user, username: "Synthetic author", isBot: false },
                        editedAt: null,
                        pinned: false,
                        flags: 0,
                    } as unknown as Message
                    memory.created(seen)
                    return (
                        memory.changed({ ...seen, editedAt: `2026-10-04T20:00:0${++sequence}.000Z` } as Message)
                            .previous?.text !== undefined
                    )
                }
                const admit = createMetadataGatewayAdmission(r.store, f.ids.guild, () => Effect.void)
                const deletion = () => ({ guildId: f.ids.guild, channelId: f.ids.channel, id: f.nextId() })
                // Holds one admission's answer until the recheck after a logs change has answered
                const held = (answer: MetadataLogsAdmitResult) =>
                    Effect.gen(function* () {
                        const entered = yield* Deferred.make<void>(),
                            release = yield* Deferred.make<void>()
                        r.store.admit = () =>
                            Deferred.succeed(entered, undefined).pipe(
                                Effect.andThen(Deferred.await(release)),
                                Effect.as(answer),
                            )
                        const admitting = yield* admit("messageDelete", deletion(), bot.client).pipe(
                            Effect.forkScoped({ startImmediately: true }),
                        )
                        yield* Deferred.await(entered)
                        return { release: Deferred.succeed(release, undefined), admitting }
                    })
                reads.push(true)
                yield* admit.start(bot.client)
                assert.equal(keeps(), true)
                // Message logging is turned off while an admitted message event waits for its answer
                const admitted = yield* held({ admitted: true, duplicate: false, record: r.record })
                reads.push(false)
                yield* admit.recheck()
                assert.equal(keeps(), false)
                yield* admitted.release
                yield* Fiber.join(admitted.admitting)
                assert.equal(keeps(), false, "an older admitted answer keeps no text after logging was turned off")
                // Message logging is turned on again while an admission answered as off waits
                const refused = yield* held({ admitted: false, duplicate: false, reason: "messages-off" })
                reads.push(true)
                yield* admit.recheck()
                assert.equal(keeps(), true)
                yield* refused.release
                yield* Fiber.join(refused.admitting)
                assert.equal(keeps(), true, "an older answer as off forgets nothing after logging was turned on")
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("a deleted message of another bot stays out of message logs, while a member's deletion is logged", async () => {
    const r = state(),
        admissions: MetadataLogsAdmitRequest[] = []
    r.store.admit = (input) =>
        Effect.sync(() => {
            admissions.push(input)
            return { admitted: true, duplicate: false, record: r.record } as const
        })
    r.store.work = (input) =>
        Effect.succeed(
            input.operation.type === "messages"
                ? ({ type: "messages", logged: true, webhookPosts: false } as const)
                : ({ type: "work", records: [] } as const),
        )
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot(
                    createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store }),
                )
                bot.rest.respond("GET /users/@me", { body: bot.fixtures.botUser() })
                yield* bot.ready()
                const other = bot.fixtures.user({ id: f.nextId(), bot: true, system: false })
                const member = bot.fixtures.user({ bot: false, system: false })
                const robot = bot.fixtures.message({ id: f.nextId(), author: other, content: "synthetic bot text" })
                const human = bot.fixtures.message({ id: f.nextId(), author: member, content: "synthetic member text" })
                bot.rest.respond(`GET /channels/${human.channel_id}`, {
                    body: bot.fixtures.channel({ id: human.channel_id }),
                })
                for (const message of [robot, human]) {
                    yield* bot.emit("MESSAGE_CREATE", message)
                    yield* bot.idle()
                }
                // Fluxer sends a deletion's text and author, but no bot flag
                for (const message of [robot, human]) {
                    yield* bot.emit("MESSAGE_DELETE", {
                        id: message.id,
                        channel_id: message.channel_id,
                        guild_id: f.ids.guild,
                        content: message.content,
                        author_id: message.author.id,
                    })
                    yield* bot.idle()
                }
                assert.deepEqual(
                    admissions.map(({ event }) => [event.type, event.details?.text]),
                    [["message-delete", "synthetic member text"]],
                )
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("a message log's jump link is the SDK's message link", () => {
    const serverId = f.ids.guild,
        channelId = f.ids.channel,
        messageId = f.nextId()
    assert.equal(
        metadataMessageLink(serverId, channelId, messageId),
        links.message({ id: messageId, channelId }, { id: channelId, guildId: serverId }),
    )
})

test("Fluxer log delivery always sends zero-ping allowed_mentions", async () => {
    const r = state()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: Redacted.value(token) })
                const p = platform(bot, {
                    botPermissions:
                        Permissions.ViewChannel |
                        Permissions.SendMessages |
                        Permissions.EmbedLinks |
                        Permissions.ReadMessageHistory,
                })
                bot.rest.respond(`GET /users/${bot.fixtures.ids.bot}`, { body: bot.fixtures.botUser() })
                r.store.work = (input) =>
                    Effect.succeed(
                        input.operation.type === "reserve"
                            ? ({ type: "reserved", grant: r.grant } as const)
                            : input.operation.type === "claim"
                              ? ({ type: "claimed", claimed: true, grant: r.grant } as const)
                              : ({ type: "record", record: r.record } as const),
                    )
                const result = yield* executeMetadataLogRecord(r.store, f.ids.guild, bot.client, r.record)
                assert.equal(result.sent, true)
                const posted = p.replies.requests()
                assert.equal(posted.length, 1)
                assert.deepEqual((posted[0]?.body as Record<string, unknown>)?.allowed_mentions, {
                    parse: [],
                    users: [],
                    roles: [],
                    replied_user: false,
                })
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("Layer 2 gateway gating drops unrouted events in RAM with zero admit calls and routes opt-in voice when enabled", async () => {
    const r = state(),
        admissions: MetadataLogsAdmitRequest[] = []
    let voiceActive = false
    r.store.admit = (input) =>
        Effect.sync(() => {
            admissions.push(input)
            return { admitted: true, duplicate: false, record: r.record } as const
        })
    r.store.work = (input) =>
        Effect.succeed(
            input.operation.type === "messages"
                ? ({
                      type: "messages",
                      logged: false,
                      webhookPosts: false,
                      enabled: true,
                      configRevision: voiceActive ? 2 : 1,
                      activeCategories: voiceActive ? ["settings", "voice"] : ["settings"],
                      enabledEvents: [],
                      disabledEvents: [],
                  } as const)
                : ({ type: "work", records: [] } as const),
        )
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot(
                    createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store }),
                )
                const restCalls: string[] = []
                bot.rest.respond("GET /users/@me", { body: bot.fixtures.botUser() })
                bot.rest.respond("GET /channels/:id", (req) => {
                    restCalls.push(req.path)
                    return { body: bot.fixtures.channel({ id: f.ids.channel }) }
                })
                yield* bot.ready()
                // Only Bot Config (settings) is active: gateway traffic makes zero admit and zero channel REST calls
                yield* bot.emit("GUILD_MEMBER_ADD", bot.fixtures.member({ user: bot.fixtures.user() }))
                yield* bot.emit("VOICE_STATE_UPDATE", {
                    guild_id: f.ids.guild,
                    channel_id: f.ids.channel,
                    user_id: f.ids.user,
                    session_id: "sess1",
                    mute: false,
                    deaf: false,
                    self_mute: false,
                    self_deaf: false,
                })
                yield* bot.idle()
                assert.equal(admissions.length, 0)
                assert.equal(restCalls.length, 0)

                // Opting into Voice immediately tracks voice-join, voice-move, voice-state and voice-leave
                voiceActive = true
                const voiceAdmit = createMetadataGatewayAdmission(r.store, f.ids.guild, () => Effect.void)
                yield* voiceAdmit.start(bot.client)
                const v1 = f.nextId(),
                    v2 = f.nextId()
                const makeVoice = (channelId: string | null, isMuted: boolean) => ({
                    guildId: f.ids.guild,
                    channelId,
                    userId: f.ids.user,
                    connectionId: "c1",
                    isMuted,
                    isDeafened: false,
                    isSelfMuted: false,
                    isSelfDeafened: false,
                })
                yield* voiceAdmit.voiceState(makeVoice(v1, false) as never, bot.client)
                yield* voiceAdmit.voiceState(makeVoice(v2, false) as never, bot.client)
                yield* voiceAdmit.voiceState(makeVoice(v2, true) as never, bot.client)
                yield* voiceAdmit.voiceState(makeVoice(null, true) as never, bot.client)
                assert.deepEqual(
                    admissions.map((a) => a.event.type),
                    ["voice-join", "voice-move", "voice-state", "voice-leave"],
                )
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

function batchRecord(
    recordNo: number,
    description: string,
    overrides: Partial<MetadataLogsRecord> = {},
): MetadataLogsRecord {
    const event = projectMetadataEvent(
        "guildMemberRemove",
        { guildId: f.ids.guild, userId: f.ids.user },
        { serverId: f.ids.guild, observedAt: now, sessionId: "b".repeat(32), sequence: recordNo },
    )!
    const embed: MetadataLogsEmbed = { title: `Event #${recordNo}`, description, color: 0x78909c }
    return {
        recordNo,
        event,
        presentation: { format: "embed-v1", embed },
        admittedAt: now,
        expiresAt: now + 2592000000,
        delivery: {
            recordNo,
            routeRevision: 1,
            moduleRevision: 1,
            generation: 1,
            channelId: f.ids.channel,
            ownerId: f.ids.user,
            state: "queued",
            nextCheckAt: now,
        },
        ...overrides,
    }
}

test("Micro-batching packs 12 same-channel events into 10 + 2 zero-ping POSTs and splits 4 x 1,600-char embeds into 3 + 1", async () => {
    // Pure packing test for 4 x 1,600-char embeds (<= 5,800 chars -> 3 + 1)
    const bigFour = Array.from({ length: 4 }, (_, i) => batchRecord(i + 1, "x".repeat(1600)))
    const packedBig = packMetadataLogBatches(bigFour)
    assert.deepEqual(
        packedBig.map((g) => (g.kind === "batch" ? g.records.map((r) => r.recordNo) : [g.record.recordNo])),
        [[1, 2, 3], [4]],
    )

    // End-to-end 12-event burst through processMetadataLogsPass -> 1 POST of 10 embeds + 1 POST of 2 embeds
    const twelve = Array.from({ length: 12 }, (_, i) => batchRecord(i + 1, `Burst item #${i + 1}`))
    const workOps: MetadataLogsWorkRequest["operation"][] = []
    const store: MetadataLogsStore = {
        admit: () => Effect.succeed({ admitted: false, duplicate: false, reason: "disabled" }),
        manage: () => Effect.succeed({ duplicate: true }),
        query: () => Effect.succeed({ type: "record", record: twelve[0]! }),
        work: (input) =>
            Effect.sync((): MetadataLogsWorkResult => {
                const op = input.operation
                workOps.push(op)
                if (op.type === "discover") return { type: "work", records: twelve }
                if (op.type === "reserve-batch") {
                    const batchId = `batch-${workOps.length}`
                    const grants: MetadataLogsGrant[] = op.bindings.map((b, idx) => {
                        const rec = twelve.find((r) => r.recordNo === b.recordNo)!
                        return {
                            ...b,
                            botId: f.ids.bot,
                            dispatchExpiresAt: now + 120000,
                            nativeDeadlineMs: 5000 as const,
                            content: "",
                            embed: rec.presentation!.embed,
                            batchId,
                            embedIndex: idx,
                            batchSize: op.bindings.length,
                        }
                    })
                    return { type: "reserved-batch", batchId, grants, skipped: [] }
                }
                if (op.type === "claim-batch") {
                    const grants: MetadataLogsGrant[] = op.bindings.map((b, idx) => {
                        const rec = twelve.find((r) => r.recordNo === b.recordNo)!
                        return {
                            ...b,
                            botId: f.ids.bot,
                            dispatchExpiresAt: now + 120000,
                            nativeDeadlineMs: 5000 as const,
                            content: "",
                            embed: rec.presentation!.embed,
                            batchId: "batch",
                            embedIndex: idx,
                            batchSize: op.bindings.length,
                        }
                    })
                    return { type: "claimed-batch", batchId: "batch", claimed: true, grants, staleRecordNos: [] }
                }
                if (op.type === "outcome-batch") {
                    const recs = op.bindings.map((b) => twelve.find((r) => r.recordNo === b.recordNo)!)
                    return { type: "outcome-batch", batchId: "batch", records: recs }
                }
                return { type: "record", record: twelve[0]! }
            }),
    }

    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: Redacted.value(token) })
                const p = platform(bot, {
                    botPermissions:
                        Permissions.ViewChannel |
                        Permissions.SendMessages |
                        Permissions.EmbedLinks |
                        Permissions.ReadMessageHistory,
                })
                bot.rest.respond(`GET /users/${bot.fixtures.ids.user}`, {
                    body: bot.fixtures.user({ bot: false, system: false }),
                })
                bot.rest.respond(`GET /users/${bot.fixtures.ids.bot}`, { body: bot.fixtures.botUser() })
                const res = yield* processMetadataLogsPass(store, f.ids.guild, bot.client)
                assert.equal(res.sent, 12)
                const posted = p.replies.requests()
                assert.equal(posted.length, 2)
                assert.equal((posted[0]!.body as { embeds: unknown[] }).embeds.length, 10)
                assert.equal((posted[1]!.body as { embeds: unknown[] }).embeds.length, 2)
                for (const req of posted) {
                    assert.deepEqual((req.body as Record<string, unknown>).allowed_mentions, {
                        parse: [],
                        users: [],
                        roles: [],
                        replied_user: false,
                    })
                }
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("Adaptive 1.5s batch window coalesces arriving events under TestClock and flushes immediately at 10 embeds", async () => {
    let queued = [batchRecord(1, "First arriving event")]
    let discoverCount = 0
    const store: MetadataLogsStore = {
        admit: () => Effect.succeed({ admitted: false, duplicate: false, reason: "disabled" }),
        manage: () => Effect.succeed({ duplicate: true }),
        query: () => Effect.succeed({ type: "record", record: queued[0]! }),
        work: (input) =>
            Effect.sync((): MetadataLogsWorkResult => {
                const op = input.operation
                if (op.type === "discover") {
                    discoverCount++
                    // On the second discover (after the 1.5s batch window), a second event has arrived
                    if (discoverCount === 2) queued = [queued[0]!, batchRecord(2, "Second arriving event")]
                    return { type: "work", records: queued }
                }
                if (op.type === "reserve-batch") {
                    const grants: MetadataLogsGrant[] = op.bindings.map((b, idx) => ({
                        ...b,
                        botId: f.ids.bot,
                        dispatchExpiresAt: now + 120000,
                        nativeDeadlineMs: 5000 as const,
                        content: "",
                        embed: queued.find((r) => r.recordNo === b.recordNo)!.presentation!.embed,
                        batchId: "win-batch",
                        embedIndex: idx,
                        batchSize: op.bindings.length,
                    }))
                    return { type: "reserved-batch", batchId: "win-batch", grants, skipped: [] }
                }
                if (op.type === "claim-batch") {
                    const grants: MetadataLogsGrant[] = op.bindings.map((b, idx) => ({
                        ...b,
                        botId: f.ids.bot,
                        dispatchExpiresAt: now + 120000,
                        nativeDeadlineMs: 5000 as const,
                        content: "",
                        embed: queued.find((r) => r.recordNo === b.recordNo)!.presentation!.embed,
                        batchId: "win-batch",
                        embedIndex: idx,
                        batchSize: op.bindings.length,
                    }))
                    return { type: "claimed-batch", batchId: "win-batch", claimed: true, grants, staleRecordNos: [] }
                }
                if (op.type === "outcome-batch") {
                    const sent = op.bindings.map((b) => queued.find((r) => r.recordNo === b.recordNo)!)
                    queued = []
                    return { type: "outcome-batch", batchId: "win-batch", records: sent }
                }
                return { type: "record", record: queued[0]! }
            }),
    }

    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: Redacted.value(token) })
                const p = platform(bot, {
                    botPermissions:
                        Permissions.ViewChannel |
                        Permissions.SendMessages |
                        Permissions.EmbedLinks |
                        Permissions.ReadMessageHistory,
                })
                bot.rest.respond(`GET /users/${bot.fixtures.ids.user}`, {
                    body: bot.fixtures.user({ bot: false, system: false }),
                })
                bot.rest.respond(`GET /users/${bot.fixtures.ids.bot}`, { body: bot.fixtures.botUser() })
                const worker = yield* startMetadataLogsWorker(store, f.ids.guild, bot.client, METADATA_BATCH_WINDOW_MS)
                yield* worker.notify()
                // Before the 1.5s window elapses, nothing has been sent yet
                yield* TestClock.adjust("500 millis")
                assert.equal(p.replies.requests().length, 0)
                // Advancing past 1.5s triggers re-discover and sends BOTH events in 1 batched POST
                yield* TestClock.adjust("1100 millis")
                const posted = yield* p.replies.next()
                yield* bot.idle()
                assert.equal(p.replies.requests().length, 1)
                assert.equal((posted.body as { embeds: unknown[] }).embeds.length, 2)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("Batch failures handle drift abort with 0 POSTs, 400 invalidFormBody batchInvalid, 429 retryAfterMs, and 5xx uncertain", async () => {
    const pair = [batchRecord(1, "Alpha"), batchRecord(2, "Beta")]
    const makeGrants = (bindings: readonly { recordNo: number }[]): MetadataLogsGrant[] =>
        bindings.map((b, idx) => {
            const rec = pair.find((r) => r.recordNo === b.recordNo)!
            return {
                ...metadataLogBinding(rec.delivery!),
                botId: f.ids.bot,
                dispatchExpiresAt: now + 120000,
                nativeDeadlineMs: 5000 as const,
                content: "",
                embed: rec.presentation!.embed,
                batchId: "err-batch",
                embedIndex: idx,
                batchSize: bindings.length,
            }
        })

    // 1. Drift abort at claim-batch -> 0 Fluxer POSTs
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: Redacted.value(token) })
                platform(bot, {
                    botPermissions:
                        Permissions.ViewChannel |
                        Permissions.SendMessages |
                        Permissions.EmbedLinks |
                        Permissions.ReadMessageHistory,
                })
                bot.rest.respond(`GET /users/${bot.fixtures.ids.user}`, { body: bot.fixtures.user() })
                bot.rest.respond(`GET /users/${bot.fixtures.ids.bot}`, { body: bot.fixtures.botUser() })
                const sends = bot.rest.respond("POST /channels/:id/messages", { body: bot.fixtures.message() })
                const store: MetadataLogsStore = {
                    admit: () => Effect.succeed({ admitted: false, duplicate: false, reason: "disabled" }),
                    manage: () => Effect.succeed({ duplicate: true }),
                    query: () => Effect.succeed({ type: "record", record: pair[0]! }),
                    work: (input): Effect.Effect<MetadataLogsWorkResult, MetadataLogsStoreError> => {
                        const op = input.operation
                        return Effect.succeed(
                            op.type === "reserve-batch"
                                ? {
                                      type: "reserved-batch" as const,
                                      batchId: "err-batch",
                                      grants: makeGrants(op.bindings),
                                      skipped: [],
                                  }
                                : {
                                      type: "claimed-batch" as const,
                                      batchId: "err-batch",
                                      claimed: false,
                                      grants: [],
                                      staleRecordNos: [2],
                                  },
                        )
                    },
                }
                const res = yield* executeMetadataLogBatch(store, f.ids.guild, bot.client, f.ids.channel, pair)
                assert.equal(res.sent, 0)
                assert.equal(sends.requests().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )

    // 2. Fluxer 400 invalidFormBody -> batchInvalid: true; 429 -> retryAfterMs; 500 -> uncertain
    for (const scenario of [
        {
            name: "400 invalidFormBody",
            response: { status: 400, body: { code: "INVALID_FORM_BODY", message: "Invalid form body" } },
            check: (op: Extract<MetadataLogsWorkRequest["operation"], { type: "outcome-batch" }>) => {
                assert.equal(op.outcome, "failed")
                assert.equal(op.unsent, true)
                assert.equal(op.batchInvalid, true)
            },
        },
        {
            name: "429 rate limit",
            response: { status: 429, body: { message: "Rate limited", retry_after: 90, global: false } },
            check: (op: Extract<MetadataLogsWorkRequest["operation"], { type: "outcome-batch" }>) => {
                assert.equal(op.outcome, "failed")
                assert.equal(op.unsent, true)
                assert.equal(op.retryAfterMs, 90000)
            },
        },
        {
            name: "500 server error",
            response: { status: 500, body: { message: "Internal error" } },
            check: (op: Extract<MetadataLogsWorkRequest["operation"], { type: "outcome-batch" }>) => {
                assert.equal(op.outcome, "uncertain")
            },
        },
    ] as const) {
        const outcomes: Extract<MetadataLogsWorkRequest["operation"], { type: "outcome-batch" }>[] = []
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    yield* TestClock.setTime(now)
                    const bot = yield* createTestBot({ token: Redacted.value(token) })
                    platform(bot, {
                        botPermissions:
                            Permissions.ViewChannel |
                            Permissions.SendMessages |
                            Permissions.EmbedLinks |
                            Permissions.ReadMessageHistory,
                    })
                    bot.rest.respond(`GET /users/${bot.fixtures.ids.user}`, { body: bot.fixtures.user() })
                    bot.rest.respond(`GET /users/${bot.fixtures.ids.bot}`, { body: bot.fixtures.botUser() })
                    bot.rest.respond("POST /channels/:id/messages", scenario.response)
                    const store: MetadataLogsStore = {
                        admit: () => Effect.succeed({ admitted: false, duplicate: false, reason: "disabled" }),
                        manage: () => Effect.succeed({ duplicate: true }),
                        query: () => Effect.succeed({ type: "record", record: pair[0]! }),
                        work: (input) =>
                            Effect.sync((): MetadataLogsWorkResult => {
                                const op = input.operation
                                if (op.type === "reserve-batch")
                                    return {
                                        type: "reserved-batch",
                                        batchId: "err-batch",
                                        grants: makeGrants(op.bindings),
                                        skipped: [],
                                    }
                                if (op.type === "claim-batch")
                                    return {
                                        type: "claimed-batch",
                                        batchId: "err-batch",
                                        claimed: true,
                                        grants: makeGrants(op.bindings),
                                        staleRecordNos: [],
                                    }
                                if (op.type === "outcome-batch") {
                                    outcomes.push(op)
                                    return { type: "outcome-batch", batchId: "err-batch", records: pair }
                                }
                                return { type: "record", record: pair[0]! }
                            }),
                    }
                    yield* executeMetadataLogBatch(store, f.ids.guild, bot.client, f.ids.channel, pair)
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        )
        assert.equal(outcomes.length, 1, scenario.name)
        scenario.check(outcomes[0]!)
    }
})

test("embedIndex-aware matching and reconcile observation verify each batched embed slot independently", async () => {
    const e0: MetadataLogsEmbed = { title: "Slot 0", description: "First batched embed", color: 0x111111 }
    const e1: MetadataLogsEmbed = { title: "Slot 1", description: "Second batched embed", color: 0x222222 }
    const e2: MetadataLogsEmbed = { title: "Slot 2", description: "Third batched embed", color: 0x333333 }
    const multiRaw = f.message({
        author: f.botUser(),
        content: "",
        attachments: [],
        embeds: [
            { type: "rich", ...e0 },
            { type: "rich", ...e1 },
            { type: "rich", ...e2 },
        ],
    })
    const typedMulti = {
        id: multiRaw.id,
        guildId: f.ids.guild,
        channelId: f.ids.channel,
        author: { id: f.ids.bot, username: "neonflux", isBot: true },
        content: "",
        embeds: [
            { type: "rich", ...e0 },
            { type: "rich", ...e1 },
            { type: "rich", ...e2 },
        ],
        attachments: [],
        stickers: [],
    } as unknown as Message
    // Single-embed expectation (no embedIndex) rejects a multi-embed message
    assert.equal(
        matchesMetadataLogMessage(typedMulti, {
            serverId: f.ids.guild,
            channelId: f.ids.channel,
            messageId: multiRaw.id,
            botId: f.ids.bot,
            content: "",
            embed: e0,
        }),
        false,
    )
    // Exact embedIndex slots match independently, while wrong slots mismatch
    assert.equal(
        matchesMetadataLogMessage(typedMulti, {
            serverId: f.ids.guild,
            channelId: f.ids.channel,
            messageId: multiRaw.id,
            botId: f.ids.bot,
            content: "",
            embed: e1,
            embedIndex: 1,
        }),
        true,
    )
    assert.equal(
        matchesMetadataLogMessage(typedMulti, {
            serverId: f.ids.guild,
            channelId: f.ids.channel,
            messageId: multiRaw.id,
            botId: f.ids.bot,
            content: "",
            embed: e1,
            embedIndex: 0,
        }),
        false,
    )
    // observeMetadataLogRecord emits embedIndex on matched batched deliveries
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: Redacted.value(token) })
                platform(bot, {
                    botPermissions:
                        Permissions.ViewChannel |
                        Permissions.SendMessages |
                        Permissions.EmbedLinks |
                        Permissions.ReadMessageHistory,
                })
                bot.rest.respond(`GET /users/${bot.fixtures.ids.user}`, {
                    body: bot.fixtures.user({ bot: false, system: false }),
                })
                bot.rest.respond(`GET /users/${bot.fixtures.ids.bot}`, { body: bot.fixtures.botUser() })
                bot.rest.respond(`GET /channels/${f.ids.channel}/messages/${multiRaw.id}`, { body: multiRaw })
                const rec = batchRecord(2, e1.description)
                const batched: MetadataLogsRecord = {
                    ...rec,
                    presentation: { format: "embed-v1", embed: e1 },
                    delivery: {
                        ...rec.delivery!,
                        state: "uncertain",
                        claimedAt: now,
                        messageId: multiRaw.id,
                        batchId: "b1",
                        embedIndex: 1,
                        batchSize: 3,
                        grant: {
                            ...metadataLogBinding(rec.delivery!),
                            botId: f.ids.bot,
                            dispatchExpiresAt: now + 120000,
                            nativeDeadlineMs: 5000 as const,
                            content: "",
                            embed: e1,
                            batchId: "b1",
                            embedIndex: 1,
                            batchSize: 3,
                        },
                    },
                }
                const obs = yield* observeMetadataLogRecord(bot.client, f.ids.guild, f.ids.user, batched)
                assert.equal(obs.status, "match")
                assert.equal(obs.embedIndex, 1)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("executeMetadataLogBatch and processMetadataLogsPass use fresh claim-batch records on drift abort and immediately retry singly on batchInvalid", async () => {
    const pair = [batchRecord(1, "Alpha"), batchRecord(2, "Beta")]
    const makeGrants = (bindings: readonly { recordNo: number }[], gen = 3): MetadataLogsGrant[] =>
        bindings.map((b, idx) => {
            const rec = pair.find((r) => r.recordNo === b.recordNo)!
            return {
                ...metadataLogBinding(rec.delivery!),
                generation: gen,
                moduleRevision: 2,
                botId: f.ids.bot,
                dispatchExpiresAt: now + 120000,
                nativeDeadlineMs: 5000 as const,
                content: "",
                embed: rec.presentation!.embed,
                batchId: "fb-batch",
                embedIndex: idx,
                batchSize: bindings.length,
            }
        })

    // 1. Drift abort returns fresh records from claim-batch so single-record fallback uses up-to-date generation/moduleRevision
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: Redacted.value(token) })
                platform(bot, {
                    botPermissions:
                        Permissions.ViewChannel |
                        Permissions.SendMessages |
                        Permissions.EmbedLinks |
                        Permissions.ReadMessageHistory,
                })
                bot.rest.respond(`GET /users/${bot.fixtures.ids.user}`, { body: bot.fixtures.user() })
                bot.rest.respond(`GET /users/${bot.fixtures.ids.bot}`, { body: bot.fixtures.botUser() })
                const sends = bot.rest.respond("POST /channels/:id/messages", { body: bot.fixtures.message() })
                const freshSibling: MetadataLogsRecord = {
                    ...pair[0]!,
                    delivery: { ...pair[0]!.delivery!, generation: 3, moduleRevision: 2, state: "queued" },
                }
                const singleReserves: MetadataLogsWorkRequest["operation"][] = []
                const store: MetadataLogsStore = {
                    admit: () => Effect.succeed({ admitted: false, duplicate: false, reason: "disabled" }),
                    manage: () => Effect.succeed({ duplicate: true }),
                    query: () => Effect.succeed({ type: "record", record: pair[0]! }),
                    work: (input): Effect.Effect<MetadataLogsWorkResult, MetadataLogsStoreError> => {
                        const op = input.operation
                        if (op.type === "discover") return Effect.succeed({ type: "work", records: pair })
                        if (op.type === "reserve-batch")
                            return Effect.succeed({
                                type: "reserved-batch",
                                batchId: "fb-batch",
                                grants: makeGrants(op.bindings),
                                skipped: [],
                            })
                        if (op.type === "claim-batch")
                            return Effect.succeed({
                                type: "claimed-batch",
                                batchId: "fb-batch",
                                claimed: false,
                                grants: [],
                                staleRecordNos: [2],
                                records: [freshSibling],
                            })
                        if (op.type === "reserve") {
                            singleReserves.push(op)
                            return Effect.succeed({
                                type: "reserved",
                                grant: {
                                    ...op.binding,
                                    botId: f.ids.bot,
                                    dispatchExpiresAt: now + 120000,
                                    nativeDeadlineMs: 5000 as const,
                                    content: "",
                                    embed: freshSibling.presentation.embed,
                                },
                            })
                        }
                        if (op.type === "claim")
                            return Effect.succeed({
                                type: "claimed",
                                claimed: true,
                                grant: {
                                    ...op.binding,
                                    botId: f.ids.bot,
                                    dispatchExpiresAt: now + 120000,
                                    nativeDeadlineMs: 5000 as const,
                                    content: "",
                                    embed: freshSibling.presentation.embed,
                                },
                            })
                        return Effect.succeed({ type: "record", record: freshSibling })
                    },
                }
                const pass = yield* processMetadataLogsPass(store, f.ids.guild, bot.client)
                assert.equal(pass.sent, 1)
                assert.equal(sends.requests().length, 1)
                assert.equal(singleReserves.length, 1)
                assert.equal(
                    (singleReserves[0] as Extract<MetadataLogsWorkRequest["operation"], { type: "reserve" }>).binding
                        .generation,
                    3,
                )
                assert.equal(
                    (singleReserves[0] as Extract<MetadataLogsWorkRequest["operation"], { type: "reserve" }>).binding
                        .moduleRevision,
                    2,
                )
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )

    // 2. Fluxer 400 invalidFormBody (batchInvalid) immediately retries each returned record singly in the same pass
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: Redacted.value(token) })
                platform(bot, {
                    botPermissions:
                        Permissions.ViewChannel |
                        Permissions.SendMessages |
                        Permissions.EmbedLinks |
                        Permissions.ReadMessageHistory,
                })
                bot.rest.respond(`GET /users/${bot.fixtures.ids.user}`, { body: bot.fixtures.user() })
                bot.rest.respond(`GET /users/${bot.fixtures.ids.bot}`, { body: bot.fixtures.botUser() })
                let postCalls = 0
                bot.rest.respond("POST /channels/:id/messages", () => {
                    postCalls++
                    if (postCalls === 1)
                        return { status: 400, body: { code: "INVALID_FORM_BODY", message: "Invalid form body" } }
                    return { body: bot.fixtures.message({ id: bot.fixtures.nextId() }) }
                })
                const resetPair: MetadataLogsRecord[] = pair.map((r) => ({
                    ...r,
                    delivery: {
                        ...r.delivery!,
                        generation: 3,
                        moduleRevision: 2,
                        state: "queued",
                        batchDisabled: true,
                    },
                }))
                const store: MetadataLogsStore = {
                    admit: () => Effect.succeed({ admitted: false, duplicate: false, reason: "disabled" }),
                    manage: () => Effect.succeed({ duplicate: true }),
                    query: () => Effect.succeed({ type: "record", record: pair[0]! }),
                    work: (input): Effect.Effect<MetadataLogsWorkResult, MetadataLogsStoreError> => {
                        const op = input.operation
                        if (op.type === "discover") return Effect.succeed({ type: "work", records: pair })
                        if (op.type === "reserve-batch")
                            return Effect.succeed({
                                type: "reserved-batch",
                                batchId: "fb-batch",
                                grants: makeGrants(op.bindings),
                                skipped: [],
                            })
                        if (op.type === "claim-batch")
                            return Effect.succeed({
                                type: "claimed-batch",
                                batchId: "fb-batch",
                                claimed: true,
                                grants: makeGrants(op.bindings),
                                staleRecordNos: [],
                            })
                        if (op.type === "outcome-batch")
                            return Effect.succeed({
                                type: "outcome-batch",
                                batchId: "fb-batch",
                                records: resetPair,
                            })
                        if (op.type === "reserve") {
                            const rec = resetPair.find((r) => r.recordNo === op.binding.recordNo)!
                            return Effect.succeed({
                                type: "reserved",
                                grant: {
                                    ...op.binding,
                                    botId: f.ids.bot,
                                    dispatchExpiresAt: now + 120000,
                                    nativeDeadlineMs: 5000 as const,
                                    content: "",
                                    embed: rec.presentation.embed,
                                },
                            })
                        }
                        if (op.type === "claim") {
                            const rec = resetPair.find((r) => r.recordNo === op.binding.recordNo)!
                            return Effect.succeed({
                                type: "claimed",
                                claimed: true,
                                grant: {
                                    ...op.binding,
                                    botId: f.ids.bot,
                                    dispatchExpiresAt: now + 120000,
                                    nativeDeadlineMs: 5000 as const,
                                    content: "",
                                    embed: rec.presentation.embed,
                                },
                            })
                        }
                        return Effect.succeed({ type: "record", record: resetPair[0]! })
                    },
                }
                const pass = yield* processMetadataLogsPass(store, f.ids.guild, bot.client)
                // 1 failed batch POST + 2 immediate single-embed fallback POSTs
                assert.equal(postCalls, 3)
                assert.equal(pass.sent, 2)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )

    // 3. Aged batchInvalid records that outcome-batch settled as "uncertain" are NOT forwarded into single-embed fallback
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: Redacted.value(token) })
                platform(bot, {
                    botPermissions:
                        Permissions.ViewChannel |
                        Permissions.SendMessages |
                        Permissions.EmbedLinks |
                        Permissions.ReadMessageHistory,
                })
                bot.rest.respond(`GET /users/${bot.fixtures.ids.user}`, { body: bot.fixtures.user() })
                bot.rest.respond(`GET /users/${bot.fixtures.ids.bot}`, { body: bot.fixtures.botUser() })
                let postCalls = 0
                bot.rest.respond("POST /channels/:id/messages", () => {
                    postCalls++
                    return { status: 400, body: { code: "INVALID_FORM_BODY", message: "Invalid form body" } }
                })
                const agedUncertain: MetadataLogsRecord[] = pair.map((r) => ({
                    ...r,
                    delivery: {
                        ...r.delivery!,
                        state: "uncertain",
                        claimedAt: now,
                        finishedAt: now,
                    },
                }))
                let singleReserveCalls = 0
                const store: MetadataLogsStore = {
                    admit: () => Effect.succeed({ admitted: false, duplicate: false, reason: "disabled" }),
                    manage: () => Effect.succeed({ duplicate: true }),
                    query: () => Effect.succeed({ type: "record", record: pair[0]! }),
                    work: (input): Effect.Effect<MetadataLogsWorkResult, MetadataLogsStoreError> => {
                        const op = input.operation
                        if (op.type === "discover") return Effect.succeed({ type: "work", records: pair })
                        if (op.type === "reserve-batch")
                            return Effect.succeed({
                                type: "reserved-batch",
                                batchId: "aged-batch",
                                grants: makeGrants(op.bindings),
                                skipped: [],
                            })
                        if (op.type === "claim-batch")
                            return Effect.succeed({
                                type: "claimed-batch",
                                batchId: "aged-batch",
                                claimed: true,
                                grants: makeGrants(op.bindings),
                                staleRecordNos: [],
                            })
                        if (op.type === "outcome-batch")
                            return Effect.succeed({
                                type: "outcome-batch",
                                batchId: "aged-batch",
                                records: agedUncertain,
                            })
                        if (op.type === "reserve") {
                            singleReserveCalls++
                            return Effect.fail(new MetadataLogsStoreError({ operation: "work", status: 409 }))
                        }
                        return Effect.succeed({ type: "record", record: agedUncertain[0]! })
                    },
                }
                const batchResult = yield* executeMetadataLogBatch(store, f.ids.guild, bot.client, f.ids.channel, pair)
                assert.equal(postCalls, 1)
                assert.deepEqual(batchResult.fallback, [], "Uncertain aged records must be filtered out of fallback")
                assert.equal(singleReserveCalls, 0, "Uncertain aged records must not enter single-embed fallback")
                assert.equal(batchResult.sent, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("metadata voice tracking ignores stale snapshots, clears and updates arriving out of receipt order", async () => {
    const r = state(),
        admissions: MetadataLogsAdmitRequest[] = []
    r.store.work = (input) =>
        Effect.succeed(
            input.operation.type === "messages"
                ? ({
                      type: "messages",
                      logged: false,
                      webhookPosts: false,
                      enabled: true,
                      configRevision: 1,
                      activeCategories: ["voice"],
                      enabledEvents: [],
                      disabledEvents: [],
                  } as const)
                : ({ type: "work", records: [] } as const),
        )
    r.store.admit = (input) =>
        Effect.sync(() => {
            admissions.push(input)
            return { admitted: false, duplicate: false, reason: "excluded" } as const
        })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: "synthetic-voice-receipt-token" })
                yield* bot.ready()
                const admit = createMetadataGatewayAdmission(r.store, f.ids.guild, () => Effect.void)
                yield* admit.start(bot.client)
                const channelA = f.nextId(),
                    channelB = f.nextId(),
                    userA = f.nextId(),
                    userB = f.nextId()
                // Newer voice state for userB runs before an older snapshot carrying userA and userB
                yield* admit.voiceState(
                    {
                        guildId: f.ids.guild,
                        channelId: channelB,
                        userId: userB,
                        connectionId: "conn-b",
                        isMuted: false,
                        isDeafened: false,
                        isSelfMuted: false,
                        isSelfDeafened: false,
                        isSelfVideoOn: false,
                        isSelfStreaming: false,
                        isMobile: false,
                        isSuppressed: false,
                        requestToSpeakTimestamp: null,
                        isE2eeCapable: false,
                        isPeerToPeer: false,
                        viewerStreamKeys: [],
                    },
                    bot.client,
                    15,
                )
                yield* admit.voiceSnapshot(
                    {
                        guildId: f.ids.guild,
                        voiceStates: [
                            {
                                guildId: f.ids.guild,
                                channelId: channelA,
                                userId: userA,
                                connectionId: "conn-a",
                                isMuted: false,
                                isDeafened: false,
                                isSelfMuted: false,
                                isSelfDeafened: false,
                                isSelfVideoOn: false,
                                isSelfStreaming: false,
                                isMobile: false,
                                isSuppressed: false,
                                requestToSpeakTimestamp: null,
                                isE2eeCapable: false,
                                isPeerToPeer: false,
                                viewerStreamKeys: [],
                            },
                            {
                                guildId: f.ids.guild,
                                channelId: channelA,
                                userId: userB,
                                connectionId: "conn-b",
                                isMuted: false,
                                isDeafened: false,
                                isSelfMuted: false,
                                isSelfDeafened: false,
                                isSelfVideoOn: false,
                                isSelfStreaming: false,
                                isMobile: false,
                                isSuppressed: false,
                                requestToSpeakTimestamp: null,
                                isE2eeCapable: false,
                                isPeerToPeer: false,
                                viewerStreamKeys: [],
                            },
                        ],
                    },
                    bot.client,
                    10,
                )
                // Stale guildDelete (receipt 5) and stale voiceState (receipt 8) must not wipe or emit after receipt 10
                yield* admit.voiceClear(5)
                yield* admit.voiceState(
                    {
                        guildId: f.ids.guild,
                        channelId: null,
                        userId: userA,
                        connectionId: "conn-a",
                        isMuted: false,
                        isDeafened: false,
                        isSelfMuted: false,
                        isSelfDeafened: false,
                        isSelfVideoOn: false,
                        isSelfStreaming: false,
                        isMobile: false,
                        isSuppressed: false,
                        requestToSpeakTimestamp: null,
                        isE2eeCapable: false,
                        isPeerToPeer: false,
                        viewerStreamKeys: [],
                    },
                    bot.client,
                    8,
                )
                // Leaving at receipt 20 should see userA still in channelA and userB still in channelB (not overwritten to channelA)
                yield* admit.voiceState(
                    {
                        guildId: f.ids.guild,
                        channelId: null,
                        userId: userA,
                        connectionId: "conn-a",
                        isMuted: false,
                        isDeafened: false,
                        isSelfMuted: false,
                        isSelfDeafened: false,
                        isSelfVideoOn: false,
                        isSelfStreaming: false,
                        isMobile: false,
                        isSuppressed: false,
                        requestToSpeakTimestamp: null,
                        isE2eeCapable: false,
                        isPeerToPeer: false,
                        viewerStreamKeys: [],
                    },
                    bot.client,
                    20,
                )
                yield* admit.voiceState(
                    {
                        guildId: f.ids.guild,
                        channelId: null,
                        userId: userB,
                        connectionId: "conn-b",
                        isMuted: false,
                        isDeafened: false,
                        isSelfMuted: false,
                        isSelfDeafened: false,
                        isSelfVideoOn: false,
                        isSelfStreaming: false,
                        isMobile: false,
                        isSuppressed: false,
                        requestToSpeakTimestamp: null,
                        isE2eeCapable: false,
                        isPeerToPeer: false,
                        viewerStreamKeys: [],
                    },
                    bot.client,
                    21,
                )
                assert.deepEqual(
                    admissions.map((entry) => [entry.event.type, entry.event.channelId, entry.event.resourceIds]),
                    [
                        ["voice-join", channelB, [userB]],
                        ["voice-leave", channelA, [userA]],
                        ["voice-leave", channelB, [userB]],
                    ],
                )
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("metadata stage gateway admission tracks stage diffs in receipt order and drops unrouted stage events in RAM", async () => {
    const r = state(),
        admissions: MetadataLogsAdmitRequest[] = []
    let routingReply: {
        activeCategories: ("resources" | "membership")[]
        enabledEvents: "stage-update"[]
        disabledEvents: "stage-delete"[]
    } = {
        activeCategories: ["resources"],
        enabledEvents: [],
        disabledEvents: [],
    }
    r.store.work = (input) =>
        Effect.succeed(
            input.operation.type === "messages"
                ? ({
                      type: "messages",
                      logged: false,
                      webhookPosts: false,
                      enabled: true,
                      configRevision: 1,
                      ...routingReply,
                  } as const)
                : ({ type: "work", records: [] } as const),
        )
    r.store.admit = (input) =>
        Effect.sync(() => {
            admissions.push(input)
            return { admitted: false, duplicate: false, reason: "excluded" } as const
        })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: "synthetic-stage-admission-token" })
                bot.rest.respond("GET /users/@me", { body: bot.fixtures.botUser() })
                yield* bot.ready()
                const admit = createMetadataGatewayAdmission(r.store, f.ids.guild, () => Effect.void)
                yield* admit.start(bot.client)
                const stageId = f.nextId(),
                    stageChannelId = f.nextId(),
                    otherStageId = f.nextId()
                const stage = (topic: string, privacyLevel = 2, id = stageId) => ({
                    id,
                    guildId: f.ids.guild,
                    channelId: stageChannelId,
                    topic,
                    privacyLevel,
                    discoverableDisabled: true,
                    guildScheduledEventId: null,
                })
                // Create -> Update -> Delete diffs topic and privacyLevel automatically via tracked state
                yield* admit("stageInstanceCreate", stage("Town hall", 2), bot.client, undefined, 10)
                yield* admit("stageInstanceUpdate", stage("Community Q&A", 1), bot.client, undefined, 11)
                // Stale create arriving out of receipt order does not clobber receipt 11's snapshot
                yield* admit("stageInstanceCreate", stage("Stale", 2), bot.client, undefined, 9)
                yield* admit("stageInstanceUpdate", stage("Final Q&A", 1), bot.client, undefined, 12)
                yield* admit("stageInstanceDelete", stage("Final Q&A", 1), bot.client, undefined, 13)
                // Clearing on outage drops earlier snapshots so a later update marks earlierUnknown
                yield* admit("stageInstanceCreate", stage("Before outage", 2, otherStageId), bot.client, undefined, 14)
                yield* admit.stageClear(15)
                yield* admit("stageInstanceUpdate", stage("After outage", 2, otherStageId), bot.client, undefined, 16)
                assert.deepEqual(
                    admissions.map((entry) => [entry.event.type, entry.event.details]),
                    [
                        [
                            "stage-create",
                            {
                                changes: [
                                    { field: "topic", after: "Town hall" },
                                    { field: "privacyLevel", after: "Guild only" },
                                ],
                            },
                        ],
                        [
                            "stage-update",
                            {
                                changes: [
                                    { field: "topic", before: "Town hall", after: "Community Q&A" },
                                    { field: "privacyLevel", before: "Guild only", after: "Public" },
                                ],
                            },
                        ],
                        [
                            "stage-create",
                            {
                                changes: [
                                    { field: "topic", after: "Stale" },
                                    { field: "privacyLevel", after: "Guild only" },
                                ],
                            },
                        ],
                        [
                            "stage-update",
                            {
                                changes: [{ field: "topic", before: "Community Q&A", after: "Final Q&A" }],
                            },
                        ],
                        [
                            "stage-delete",
                            {
                                changes: [{ field: "topic", after: "Final Q&A" }],
                            },
                        ],
                        [
                            "stage-create",
                            {
                                changes: [
                                    { field: "topic", after: "Before outage" },
                                    { field: "privacyLevel", after: "Guild only" },
                                ],
                            },
                        ],
                        [
                            "stage-update",
                            {
                                changes: [{ field: "topic", after: "After outage" }],
                                earlierUnknown: true,
                            },
                        ],
                    ],
                )
                // Layer 2 RAM gating drops stage events when resources is unrouted, and allows only enabled overrides
                admissions.length = 0
                routingReply = { activeCategories: ["membership"], enabledEvents: ["stage-update"], disabledEvents: [] }
                yield* admit.recheck()
                yield* admit("stageInstanceCreate", stage("Skipped create"), bot.client, undefined, 20)
                yield* admit("stageInstanceUpdate", stage("Allowed update"), bot.client, undefined, 21)
                yield* admit("stageInstanceDelete", stage("Skipped delete"), bot.client, undefined, 22)
                assert.deepEqual(
                    admissions.map((entry) => entry.event.type),
                    ["stage-update"],
                )
                // Disabling stage-delete while resources is active drops only stage-delete
                admissions.length = 0
                routingReply = { activeCategories: ["resources"], enabledEvents: [], disabledEvents: ["stage-delete"] }
                yield* admit.recheck()
                yield* admit("stageInstanceCreate", stage("Allowed create"), bot.client, undefined, 23)
                yield* admit("stageInstanceDelete", stage("Disabled delete"), bot.client, undefined, 24)
                assert.deepEqual(
                    admissions.map((entry) => entry.event.type),
                    ["stage-create"],
                )
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("bot.ts routes wire STAGE_INSTANCE_CREATE, UPDATE and DELETE dispatches into metadata logs", async () => {
    const r = state(),
        admissions: { event: MetadataLogsEvent }[] = []
    r.store.work = (input) =>
        Effect.succeed(
            input.operation.type === "messages"
                ? ({
                      type: "messages",
                      logged: false,
                      webhookPosts: false,
                      enabled: true,
                      configRevision: 1,
                      activeCategories: ["resources"],
                      enabledEvents: [],
                      disabledEvents: [],
                  } as const)
                : ({ type: "work", records: [] } as const),
        )
    r.store.admit = (input) =>
        Effect.sync(() => {
            admissions.push({ event: input.event })
            return { admitted: false, duplicate: false, reason: "excluded" } as const
        })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot(
                    createBotOptions({ token, serverId: f.ids.guild }, { metadata: r.store }),
                )
                yield* bot.ready()
                yield* bot.idle()
                const stageId = f.nextId(),
                    stageChannelId = f.nextId()
                const wireStage = (topic: string) => ({
                    id: stageId,
                    guild_id: f.ids.guild,
                    channel_id: stageChannelId,
                    topic,
                    privacy_level: 2,
                    discoverable_disabled: true,
                    guild_scheduled_event_id: null,
                })
                yield* bot.emit("STAGE_INSTANCE_CREATE", wireStage("Opening keynote"))
                yield* bot.emit("STAGE_INSTANCE_UPDATE", wireStage("Live Q&A"))
                yield* bot.emit("STAGE_INSTANCE_DELETE", wireStage("Live Q&A"))
                yield* bot.idle()
                assert.deepEqual(
                    admissions.map((entry) => [entry.event.type, entry.event.channelId, entry.event.details]),
                    [
                        [
                            "stage-create",
                            stageChannelId,
                            {
                                changes: [
                                    { field: "topic", after: "Opening keynote" },
                                    { field: "privacyLevel", after: "Guild only" },
                                ],
                            },
                        ],
                        [
                            "stage-update",
                            stageChannelId,
                            {
                                changes: [{ field: "topic", before: "Opening keynote", after: "Live Q&A" }],
                            },
                        ],
                        [
                            "stage-delete",
                            stageChannelId,
                            {
                                changes: [{ field: "topic", after: "Live Q&A" }],
                            },
                        ],
                    ],
                )
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("in-channel metadata reports omit server stamp and --server, DM overrides note server channel, and failures reply cleanly", async () => {
    const settings: MetadataLogsSettings = {
        enabled: true,
        revision: 1,
        configRevision: 1,
        routes: metadataLogCategories.map((category) => ({
            category,
            revision: 1,
            enabled: false,
        })),
        eventRoutes: [{ eventType: "member-remove", revision: 1, enabled: false }],
        allChannels: false,
        webhookPosts: false,
        messageChannelIds: [],
        excludedChannelIds: [],
        retained: 1,
        capacity: 10000,
        retentionMs: 2592000000,
        suppressed: 0,
    }
    const counters: MetadataLogsCounters = {
        activeTicketSlots: 0,
        retainedModerationCases: 0,
        retainedMetadataRecords: 1,
        categories: {
            membership: 1,
            resources: 0,
            messages: 0,
            audit: 0,
            settings: 0,
            operations: 0,
            security: 0,
            moderation: 0,
            voice: 0,
        },
        queued: 0,
        reserved: 0,
        failed: 1,
        uncertain: 0,
        suppressed: 0,
        definitions: {
            tickets: "Active slots including reserved and recovery work",
            moderation: "Retained manual, event and critical cases",
            metadata: "Retained admitted records, not unique causal actions",
            deliveries: "Current delivery states, independent of event admission",
        },
    }
    const client = fakeClient((call) => {
        if (call.path === "/service/scope") return { mode: "multi" }
        if (call.path === "/service/installations/list") return { serverIds: [f.ids.guild], nextCursor: null }
        if (call.path === "/moderation/gate")
            return {
                allowed: true,
                defcon: 3,
                messageProtectionEnabled: false,
                joinProtectionEnabled: false,
                botMessageProtectionEnabled: false,
            }
        if (call.path === "/afk/observe") return { cleared: false, statuses: [] }
        if (call.path === "/general/get")
            return {
                prefix: "?",
                replyStyle: "embed",
                revision: 1,
                nickname: { nickname: null, revision: 0, result: null },
            }
        if (call.path === "/metadata-logs/query") {
            const op = (call.body as { operation: MetadataLogsQueryOperation }).operation
            return op.type === "counters" ? { type: "counters", counters } : { type: "settings", settings }
        }
        return Response.json({ error: "Backend unavailable" }, { status: 503 })
    }, quietSignal)
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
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
                const p = platform(bot)
                bot.rest.respond("GET /users/@me/guilds", (request) => ({
                    body: request.query.after ? [] : [bot.fixtures.guild({ id: bot.fixtures.ids.guild })],
                }))
                bot.rest.respond(`GET /users/${f.ids.user}`, { body: bot.fixtures.user({ bot: false, system: false }) })
                yield* bot.ready()
                yield* bot.idle()
                // In-channel multi-mode report uses server prefix, omits --server and omits server footer stamp
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "?logs counters" }))
                const inChannel = yield* p.replies.next()
                yield* bot.idle()
                assert.equal(inChannel.path, `/channels/${f.ids.channel}/messages`)
                const embed = (inChannel.body as { embeds: { description?: string; footer?: { text: string } }[] })
                    .embeds[0]!
                assert.equal(embed.description, "`?logs metadata status` names log channels NeonFlux cannot post in")
                assert.equal(embed.footer, undefined)
                // DM overrides report notes metadata inherit runs in a server channel, with server prefix and no --server
                yield* bot.emit(
                    "MESSAGE_CREATE",
                    bot.fixtures.message({
                        guild_id: undefined,
                        channel_id: p.dmId,
                        content: `!logs --server ${f.ids.guild} metadata overrides`,
                    }),
                )
                const dmOverrides = yield* p.replies.next()
                yield* bot.idle()
                assert.equal(dmOverrides.path, `/channels/${p.dmId}/messages`)
                const dmDesc = (dmOverrides.body as { embeds: { description?: string }[] }).embeds[0]!.description!
                assert.match(dmDesc, /Send `\?logs metadata inherit <event>` in a server channel to remove one/)
                assert.doesNotMatch(dmDesc, /--server/)
                // DM open failure replies in-channel cleanly instead of throwing
                bot.rest.respond("POST /users/@me/channels", { status: 403, body: { message: "DMs closed" } })
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "?logs events list" }))
                const dmErr = yield* p.replies.next()
                yield* bot.idle()
                assert.equal(dmErr.path, `/channels/${f.ids.channel}/messages`)
                assert.match((dmErr.body as { content: string }).content, /Allow direct messages from this server/)
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("known log routing is kept for an hour, and after a logs change whose read failed the next event reads it again", async () => {
    const r = state(),
        admissions: MetadataLogsAdmitRequest[] = []
    let reads = 0,
        category: "resources" | "membership" = "resources",
        failing = false
    r.store.work = () =>
        Effect.suspend(() => {
            reads++
            return failing
                ? Effect.fail(new MetadataLogsStoreError({ operation: "work", status: null }))
                : Effect.succeed({
                      type: "messages",
                      logged: false,
                      webhookPosts: false,
                      enabled: true,
                      configRevision: 1,
                      activeCategories: [category],
                      enabledEvents: [],
                      disabledEvents: [],
                  } as const)
        })
    r.store.admit = (input) =>
        Effect.sync(() => {
            admissions.push(input)
            return { admitted: false, duplicate: false, reason: "excluded" } as const
        })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: "synthetic-routing-age-token" })
                bot.rest.respond("GET /users/@me", { body: bot.fixtures.botUser() })
                yield* bot.ready()
                const admit = createMetadataGatewayAdmission(r.store, f.ids.guild, () => Effect.void)
                yield* admit.start(bot.client)
                const leave = () => admit("guildMemberRemove", { guildId: f.ids.guild, userId: f.ids.user }, bot.client)
                yield* TestClock.adjust("59 minutes")
                yield* leave()
                assert.deepEqual([reads, admissions.length], [1, 0])
                // The change reaches the bot while the backend cannot be read, so the old routing is not trusted for the rest of the hour
                category = "membership"
                failing = true
                yield* admit.recheck()
                assert.equal(reads, 2)
                failing = false
                yield* leave()
                assert.deepEqual([reads, admissions.length], [3, 1])
                yield* leave()
                assert.deepEqual([reads, admissions.length], [3, 2])
                yield* TestClock.adjust("61 minutes")
                yield* leave()
                assert.deepEqual([reads, admissions.length], [4, 3])
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
