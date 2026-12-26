import assert from "node:assert/strict"
import test from "node:test"
import type {
    EventsCardIndexEntry,
    EventsDefinition,
    EventsManageResult,
    EventsRsvp,
    EventsRsvpRequest,
    EventsWorkRequest,
} from "@neonflux/contracts/events"
import { canonicalPublishingContent, type PublishingContent } from "@neonflux/contracts/publishing-base"
import { ChannelType, Permissions, type Client } from "@neontechspace/fluxerly/effect"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { createBotOptions } from "../src/bot.ts"
import {
    eventRsvpEmojis,
    followMissedEventReactions,
    forgetEventCards,
    handleEventCardReaction,
} from "../src/event-reactions.ts"
import { EventsStoreError, type EventsStore } from "../src/event-store.ts"
import { startEventsWorker } from "../src/event-worker.ts"
import { processEventPromotion } from "../src/events.ts"
import { eventDefinition, eventNow, eventOccurrence, eventsBoundary } from "./event-fixture.ts"
import { platform, token } from "./moderation-fixture.ts"
import { publishingBoundary } from "./publishing-fixture.ts"

type Bot = Effect.Success<ReturnType<typeof createTestBot>>
const joinedAt = "2026-01-01T00:00:00.000Z"
const goingEmoji = eventRsvpEmojis.going,
    maybeEmoji = eventRsvpEmojis.maybe,
    notGoingEmoji = eventRsvpEmojis["not-going"]
const richEmbed = (embed: NonNullable<PublishingContent["embed"]>) => ({
    type: "rich",
    ...embed,
    ...(embed.fields ? { fields: embed.fields.map((field) => ({ ...field, inline: field.inline ?? false })) } : {}),
})

function nativeReactions(bot: Bot, options: { denySeed?: boolean; denyRemove?: boolean } = {}) {
    const held: Record<string, Set<string>> = {
        [goingEmoji]: new Set(),
        [maybeEmoji]: new Set(),
        [notGoingEmoji]: new Set(),
    }
    const emojiOf = (path: string) => decodeURIComponent(path.split("/reactions/")[1]!.split("/")[0]!)
    const reads = bot.rest.respond(
        (request) => request.method === "GET" && new URL(request.url).pathname.endsWith("/users"),
        (request) => {
            const url = new URL(request.url),
                after = BigInt(url.searchParams.get("after") ?? "0"),
                limit = Number(url.searchParams.get("limit") ?? "25")
            const users = [...(held[emojiOf(url.pathname)] ?? [])].filter((id) => BigInt(id) > after).sort()
            return {
                body: {
                    items: users.slice(0, limit).map((id) => ({ id, username: "Synthetic reactor" })),
                    has_more: users.length > limit,
                    next_after: users.length > limit ? users[limit - 1]! : null,
                },
            }
        },
    )
    const removals = bot.rest.respond(
        (request) => request.method === "DELETE" && request.path.includes("/reactions/"),
        (request) => {
            if (options.denyRemove)
                return { status: 403, body: { code: "MISSING_PERMISSIONS", message: "Missing ManageMessages" } }
            const userId = request.path.split("/").at(-1)!
            held[emojiOf(request.path)]?.delete(userId)
            return { status: 204 }
        },
    )
    const seeds = bot.rest.respond(
        "PUT /channels/:id/messages/:id/reactions/:emoji/@me",
        options.denySeed
            ? { status: 403, body: { code: "MISSING_PERMISSIONS", message: "Missing AddReactions" } }
            : { status: 204 },
    )
    return { held, reads, removals, seeds, emojiOf }
}

/** Stateful in-memory EventsStore backing seat allocation, waitlist promotion and card-index */
function rsvpMemory(event: EventsDefinition, cards: EventsCardIndexEntry[], options: { pagedIndex?: boolean } = {}) {
    const rsvps = new Map<string, EventsRsvp>()
    const rsvpCalls: EventsRsvpRequest[] = []
    const workCalls: EventsWorkRequest[] = []
    let nextQueueOrder = 1,
        workGeneration = 1,
        refuseStatus: number | undefined
    const occurrence = () => {
        const rows = [...rsvps.values()]
        return {
            ...eventOccurrence(event),
            going: rows.filter((r) => r.allocation === "seat").length,
            waitlisted: rows.filter((r) => r.allocation === "waitlist").length,
            workGeneration,
        }
    }
    const base = eventsBoundary({
        rsvp: (input) => {
            rsvpCalls.push(input)
            if (refuseStatus !== undefined)
                return Effect.fail(new EventsStoreError({ operation: "rsvp", status: refuseStatus }))
            const userId = input.context.actor.userId
            const old = rsvps.get(userId)
            if (input.reaction && input.choice === "none") {
                if (
                    !old ||
                    old.acceptedMessageId !== input.messageId ||
                    old.choice === "none" ||
                    (input.reaction.removing !== undefined && old.choice !== input.reaction.removing)
                )
                    return Effect.succeed({
                        duplicate: false,
                        accepted: false,
                        rsvp: old ?? null,
                        occurrence: occurrence(),
                    })
            }
            const keepsGoing = old?.choice === "going" && input.choice === "going"
            const occBefore = occurrence()
            const currentGoing = occBefore.going - (old?.allocation === "seat" && !keepsGoing ? 1 : 0)
            const currentWaitlisted = occBefore.waitlisted - (old?.allocation === "waitlist" && !keepsGoing ? 1 : 0)
            const allocation = keepsGoing
                ? old.allocation
                : input.choice === "going"
                  ? currentWaitlisted === 0 && (event.capacity === null || currentGoing < event.capacity)
                      ? ("seat" as const)
                      : ("waitlist" as const)
                  : ("none" as const)
            const next: EventsRsvp = {
                eventNo: input.eventNo,
                occurrenceNo: input.occurrenceNo ?? 1,
                userId,
                joinedAt: input.context.member!.joinedAt,
                membershipGeneration: 1,
                revision: (old?.revision ?? 0) + 1,
                choice: input.choice,
                allocation,
                ...(keepsGoing && old.queueOrder !== undefined
                    ? { queueOrder: old.queueOrder }
                    : allocation === "waitlist"
                      ? { queueOrder: nextQueueOrder++ }
                      : {}),
                acceptedCreatedAt: input.createdAt,
                acceptedMessageId: input.messageId,
            }
            rsvps.set(userId, next)
            workGeneration++
            return Effect.succeed({ duplicate: false, accepted: true, rsvp: next, occurrence: occurrence() })
        },
        work: (input) => {
            workCalls.push(input)
            const op = input.operation
            if (op.type === "card-index") {
                if (options.pagedIndex && !op.cursor)
                    return Effect.succeed({ type: "card-index", cards: [], cursor: "synthetic_event_page" })
                return Effect.succeed({ type: "card-index", cards: [...cards] })
            }
            if (op.type === "card-missed")
                return Effect.succeed({
                    type: "card-missed",
                    userIds: op.held.flatMap(({ userId, choice }) => {
                        const row = rsvps.get(userId)
                        return !row || (row.acceptedMessageId === op.messageId && row.choice !== choice) ? [userId] : []
                    }),
                })
            if (op.type === "card-answers")
                return Effect.succeed({
                    type: "card-answers",
                    answers: [...rsvps.values()].flatMap(({ userId, choice, acceptedMessageId }) =>
                        choice !== "none" && acceptedMessageId === op.messageId ? [{ userId, choice }] : [],
                    ),
                })
            if (op.type === "claim") {
                const occ = occurrence()
                const waiters = [...rsvps.values()]
                    .filter((r) => r.allocation === "waitlist")
                    .sort((a, b) => (a.queueOrder ?? 0) - (b.queueOrder ?? 0))
                const head = waiters[0]
                if (!head || (event.capacity !== null && occ.going >= event.capacity))
                    return Effect.succeed({ type: "head", claimed: false })
                return Effect.succeed({
                    type: "head",
                    claimed: true,
                    leaseExpiresAt: eventNow + 60000,
                    binding: {
                        eventNo: event.eventNo,
                        occurrenceNo: 1,
                        revision: event.revision,
                        generation: workGeneration,
                        claimToken: op.claimToken,
                        rsvpRevision: head.revision,
                        membershipGeneration: head.membershipGeneration,
                        userId: head.userId,
                        joinedAt: head.joinedAt,
                        queueOrder: head.queueOrder!,
                    },
                })
            }
            if (op.type === "promote") {
                const head = rsvps.get(op.binding.userId)
                if (!head || head.allocation !== "waitlist")
                    return Effect.succeed({ type: "progress", recorded: false, promoted: false })
                const { queueOrder: _q, ...rest } = head
                rsvps.set(head.userId, {
                    ...rest,
                    allocation: "seat",
                    revision: head.revision + 1,
                })
                workGeneration++
                return Effect.succeed({ type: "progress", recorded: true, promoted: true })
            }
            return Effect.succeed({ type: "progress", recorded: true })
        },
    })
    return {
        store: base.store,
        rsvps,
        rsvpCalls,
        workCalls,
        occurrence,
        setRefuse: (status?: number) => {
            refuseStatus = status
        },
    }
}

test("publishing an event card in a read-only Announcement channel seeds ✅/❔/❌ and allows reaction RSVP without SendMessages", async () => {
    const f = createFixtures()
    const announcementId = f.nextId(),
        memberId = f.nextId(),
        waiterId = f.nextId()
    let event = eventDefinition({ channelId: announcementId, capacity: 1, state: "draft" })
    const content: PublishingContent = {
        content: "",
        embed: { title: event.title, description: event.description, fields: [{ name: "Dates", value: "Once" }] },
    }
    const pub = publishingBoundary()
    const mem = rsvpMemory(event, [])
    let notified = 0
    const store: EventsStore = {
        ...mem.store,
        query: (input) =>
            input.operation.type === "show" ? Effect.succeed({ type: "event", event }) : mem.store.query(input),
        manage: (input) =>
            Effect.sync((): EventsManageResult => {
                event = { ...event, state: "open" }
                const grant = {
                    attemptId: "synthetic_card_attempt",
                    postNo: 1,
                    generation: 1,
                    sourceId: input.messageId,
                    actorId: input.context.actor.userId,
                    botId: f.ids.bot,
                    action: "send" as const,
                    channelId: announcementId,
                    source: { type: "human" as const, messageId: input.messageId, createdAt: input.createdAt },
                    provenance: { type: "event" as const, eventNo: event.eventNo, revision: event.revision },
                    consumer: {
                        type: "event" as const,
                        eventNo: event.eventNo,
                        revision: event.revision,
                        purpose: "card" as const,
                    },
                    content,
                    canonicalContent: canonicalPublishingContent(content),
                    dispatchExpiresAt: eventNow + 60000,
                    nativeDeadlineMs: 5000 as const,
                }
                pub.posts.set(1, {
                    postNo: 1,
                    generation: 1,
                    channelId: announcementId,
                    botId: f.ids.bot,
                    outcome: "pending",
                    createdAt: eventNow,
                    updatedAt: eventNow,
                    consumer: grant.consumer,
                    attempt: { ...grant, outcome: "pending", createdAt: eventNow },
                })
                return { duplicate: false, type: "event", event: { ...event }, grant }
            }),
    }

    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(eventNow)
                const bot = yield* createTestBot(
                    createBotOptions({ token, serverId: f.ids.guild }, { events: store, publishing: pub.store }),
                )
                bot.rest.respond("GET /guilds/:id/members/:id", (request) => ({
                    body: bot.fixtures.member({
                        user: bot.fixtures.user({ id: request.path.split("/").at(-1)! }),
                        roles: [],
                        joined_at: joinedAt,
                        communication_disabled_until: null,
                    }),
                }))
                const p = platform(bot, {
                    everyonePermissions: Permissions.ViewChannel | Permissions.ReadMessageHistory,
                })
                p.actor.remove()
                bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${f.ids.user}`, {
                    body: bot.fixtures.member({
                        roles: [p.actorRole.id],
                        joined_at: joinedAt,
                        communication_disabled_until: null,
                    }),
                })
                // Read-only Announcement channel: @everyone is explicitly denied SendMessages!
                bot.rest.respond(`GET /channels/${announcementId}`, {
                    body: bot.fixtures.channel({
                        id: announcementId,
                        type: ChannelType.Announcement,
                        permission_overwrites: [
                            {
                                id: f.ids.guild,
                                type: 0,
                                allow: (Permissions.ViewChannel | Permissions.ReadMessageHistory).toString(),
                                deny: Permissions.SendMessages.toString(),
                            },
                        ],
                    }),
                })
                const cardMsgId = f.nextId()
                bot.rest.respond(`POST /channels/${announcementId}/messages`, {
                    body: bot.fixtures.message({
                        id: cardMsgId,
                        channel_id: announcementId,
                        author: bot.fixtures.botUser(),
                        content: "",
                        embeds: [richEmbed(content.embed!)],
                    }),
                })
                const native = nativeReactions(bot)
                yield* bot.ready()

                // Staff publishes the event -> card posted and seeded with ✅, ❔, ❌
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!event publish study" }))
                yield* p.replies.next()
                yield* bot.idle()
                assert.deepEqual(
                    native.seeds.requests().map((req) => native.emojiOf(req.path)),
                    [goingEmoji, maybeEmoji, notGoingEmoji],
                )

                const worker = {
                    notify: () =>
                        Effect.sync(() => {
                            notified++
                        }),
                }
                const react = (userId: string, emoji: string, added: boolean, messageId = cardMsgId) =>
                    Effect.gen(function* () {
                        if (added) native.held[emoji]?.add(userId)
                        else native.held[emoji]?.delete(userId)
                        yield* handleEventCardReaction(
                            store,
                            f.ids.guild,
                            bot.client as unknown as Client,
                            {
                                id: messageId,
                                channelId: announcementId,
                                guildId: f.ids.guild,
                                userId,
                                emoji: { name: emoji },
                            },
                            added,
                            worker,
                        )
                    })

                // Regular member without SendMessages reacts ✅ -> takes the 1 Going seat!
                yield* react(memberId, goingEmoji, true)
                assert.equal(mem.rsvps.get(memberId)?.choice, "going")
                assert.equal(mem.rsvps.get(memberId)?.allocation, "seat")
                assert.equal(mem.rsvpCalls[0]!.context.member!.canView, true)
                assert.equal(mem.rsvpCalls[0]!.context.member!.canReadHistory, true)

                // Second member without SendMessages reacts ✅ -> waitlisted
                yield* react(waiterId, goingEmoji, true)
                assert.equal(mem.rsvps.get(waiterId)?.allocation, "waitlist")

                // First member switches ✅ -> ❌: RSVP becomes not-going, ✅ is removed, worker wakes & waitlist promotes!
                const notifiedBefore = notified
                yield* react(memberId, notGoingEmoji, true)
                assert.equal(mem.rsvps.get(memberId)?.choice, "not-going")
                assert.equal(mem.rsvps.get(memberId)?.allocation, "none")
                assert.ok(notified > notifiedBefore)
                assert.deepEqual(
                    native.removals.requests().map((req) => [native.emojiOf(req.path), req.path.split("/").at(-1)]),
                    [[goingEmoji, memberId]],
                )
                // Bot removal of ✅ emits REMOVE ✅ while member still holds ❌ -> zero backend calls
                const callsBeforeBotRemove = mem.rsvpCalls.length
                yield* react(memberId, goingEmoji, false)
                assert.equal(mem.rsvpCalls.length, callsBeforeBotRemove)

                // Promotion worker runs and promotes the waitlisted member into the freed seat (also in read-only channel!)
                const promoted = yield* processEventPromotion(store, f.ids.guild, bot.client as unknown as Client, {
                    eventNo: event.eventNo,
                    occurrenceNo: 1,
                    revision: event.revision,
                    generation: mem.occurrence().workGeneration,
                    nextCheckAt: eventNow,
                    channelId: announcementId,
                })
                assert.deepEqual(promoted, { type: "progress", recorded: true, promoted: true })
                assert.equal(mem.rsvps.get(waiterId)?.allocation, "seat")

                // Removing the last reaction (❌) clears member's RSVP to "none"
                yield* react(memberId, notGoingEmoji, false)
                assert.equal(mem.rsvps.get(memberId)?.choice, "none")
                assert.equal(mem.rsvpCalls.at(-1)!.reaction?.removing, "not-going")

                // Waiter removes ✅ -> clears to "none"
                yield* react(waiterId, goingEmoji, false)
                assert.equal(mem.rsvps.get(waiterId)?.choice, "none")
                assert.equal(mem.rsvps.get(waiterId)?.allocation, "none")

                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("publishing an event in a Forum channel seeds reactions on the forum post and allows reaction RSVP & promotion", async () => {
    const f = createFixtures()
    const forumId = f.nextId(),
        postThreadId = f.nextId(),
        starterMsgId = f.nextId(),
        memberId = f.nextId(),
        waiterId = f.nextId()
    let event = eventDefinition({ channelId: forumId, capacity: 1, state: "draft" })
    const content: PublishingContent = {
        content: "",
        embed: { title: event.title, description: event.description, fields: [{ name: "Dates", value: "Once" }] },
    }
    const pub = publishingBoundary()
    const mem = rsvpMemory(event, [])
    const store: EventsStore = {
        ...mem.store,
        query: (input) =>
            input.operation.type === "show" ? Effect.succeed({ type: "event", event }) : mem.store.query(input),
        manage: (input) =>
            Effect.sync((): EventsManageResult => {
                event = { ...event, state: "open" }
                const grant = {
                    attemptId: "synthetic_forum_attempt",
                    postNo: 1,
                    generation: 1,
                    sourceId: input.messageId,
                    actorId: input.context.actor.userId,
                    botId: f.ids.bot,
                    action: "send" as const,
                    channelId: forumId,
                    forumPostName: event.title,
                    source: { type: "human" as const, messageId: input.messageId, createdAt: input.createdAt },
                    provenance: { type: "event" as const, eventNo: event.eventNo, revision: event.revision },
                    consumer: {
                        type: "event" as const,
                        eventNo: event.eventNo,
                        revision: event.revision,
                        purpose: "card" as const,
                    },
                    content,
                    canonicalContent: canonicalPublishingContent(content),
                    dispatchExpiresAt: eventNow + 60000,
                    nativeDeadlineMs: 5000 as const,
                }
                pub.posts.set(1, {
                    postNo: 1,
                    generation: 1,
                    channelId: forumId,
                    botId: f.ids.bot,
                    outcome: "pending",
                    createdAt: eventNow,
                    updatedAt: eventNow,
                    consumer: grant.consumer,
                    attempt: { ...grant, outcome: "pending", createdAt: eventNow },
                })
                return { duplicate: false, type: "event", event: { ...event }, grant }
            }),
    }

    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(eventNow)
                const bot = yield* createTestBot(
                    createBotOptions({ token, serverId: f.ids.guild }, { events: store, publishing: pub.store }),
                )
                bot.rest.respond("GET /guilds/:id/members/:id", (request) => ({
                    body: bot.fixtures.member({
                        user: bot.fixtures.user({ id: request.path.split("/").at(-1)! }),
                        roles: [],
                        joined_at: joinedAt,
                        communication_disabled_until: null,
                    }),
                }))
                const p = platform(bot, {
                    everyonePermissions: Permissions.ViewChannel | Permissions.ReadMessageHistory,
                })
                p.actor.remove()
                bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${f.ids.user}`, {
                    body: bot.fixtures.member({
                        roles: [p.actorRole.id],
                        joined_at: joinedAt,
                        communication_disabled_until: null,
                    }),
                })
                bot.rest.respond(`GET /channels/${forumId}`, {
                    body: bot.fixtures.forumChannel({ id: forumId }),
                })
                bot.rest.respond(`POST /channels/${forumId}/threads`, {
                    status: 201,
                    body: {
                        ...bot.fixtures.thread({ id: postThreadId, parent_id: forumId, owner_id: f.ids.bot }),
                        message: bot.fixtures.message({
                            id: starterMsgId,
                            channel_id: postThreadId,
                            author: bot.fixtures.botUser(),
                            content: "",
                            embeds: [richEmbed(content.embed!)],
                        }),
                    },
                })
                const native = nativeReactions(bot)
                yield* bot.ready()

                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!event publish study" }))
                yield* p.replies.next()
                yield* bot.idle()

                // Seeded reactions target the forum post thread and starter message
                assert.deepEqual(
                    native.seeds
                        .requests()
                        .map((req) => [req.path.split("/")[2], req.path.split("/")[4], native.emojiOf(req.path)]),
                    [
                        [postThreadId, starterMsgId, goingEmoji],
                        [postThreadId, starterMsgId, maybeEmoji],
                        [postThreadId, starterMsgId, notGoingEmoji],
                    ],
                )

                // Reacting on the forum post starter message records RSVP against the parent forum channelId
                native.held[goingEmoji]!.add(memberId)
                yield* handleEventCardReaction(
                    store,
                    f.ids.guild,
                    bot.client as unknown as Client,
                    {
                        id: starterMsgId,
                        channelId: postThreadId,
                        guildId: f.ids.guild,
                        userId: memberId,
                        emoji: { name: goingEmoji },
                    },
                    true,
                )
                assert.equal(mem.rsvps.get(memberId)?.allocation, "seat")
                assert.equal(mem.rsvpCalls[0]!.context.channelId, forumId)
                assert.equal(mem.rsvpCalls[0]!.reaction?.cardChannelId, postThreadId)

                // Second member waitlisted, first switches to Maybe -> promotion succeeds in forum channel!
                native.held[goingEmoji]!.add(waiterId)
                yield* handleEventCardReaction(
                    store,
                    f.ids.guild,
                    bot.client as unknown as Client,
                    {
                        id: starterMsgId,
                        channelId: postThreadId,
                        guildId: f.ids.guild,
                        userId: waiterId,
                        emoji: { name: goingEmoji },
                    },
                    true,
                )
                native.held[maybeEmoji]!.add(memberId)
                yield* handleEventCardReaction(
                    store,
                    f.ids.guild,
                    bot.client as unknown as Client,
                    {
                        id: starterMsgId,
                        channelId: postThreadId,
                        guildId: f.ids.guild,
                        userId: memberId,
                        emoji: { name: maybeEmoji },
                    },
                    true,
                )
                const promoted = yield* processEventPromotion(store, f.ids.guild, bot.client as unknown as Client, {
                    eventNo: event.eventNo,
                    occurrenceNo: 1,
                    revision: event.revision,
                    generation: mem.occurrence().workGeneration,
                    nextCheckAt: eventNow,
                    channelId: forumId,
                })
                assert.deepEqual(promoted, { type: "progress", recorded: true, promoted: true })
                assert.equal(mem.rsvps.get(waiterId)?.allocation, "seat")
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("missing AddReactions never breaks event publication, and ineligible/timed-out/bot/unrelated reactions behave cleanly", async () => {
    const f = createFixtures()
    const cardMsgId = f.nextId(),
        memberId = f.nextId(),
        timedOutId = f.nextId(),
        otherBotId = f.nextId()
    const event = eventDefinition({ channelId: f.ids.channel, capacity: 2, state: "open" })
    const card: EventsCardIndexEntry = {
        eventNo: event.eventNo,
        channelId: f.ids.channel,
        cardChannelId: f.ids.channel,
        messageId: cardMsgId,
    }
    const mem = rsvpMemory(event, [card], { pagedIndex: true })

    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(eventNow)
                const bot = yield* createTestBot(
                    createBotOptions({ token, serverId: f.ids.guild }, { events: mem.store }),
                )
                bot.rest.respond("GET /guilds/:id/members/:id", (request) => {
                    const userId = request.path.split("/").at(-1)!
                    return {
                        body: bot.fixtures.member({
                            user:
                                userId === "@me" || userId === bot.fixtures.ids.bot
                                    ? bot.fixtures.botUser()
                                    : userId === otherBotId
                                      ? bot.fixtures.user({ id: userId, bot: true })
                                      : bot.fixtures.user({ id: userId }),
                            roles: [],
                            joined_at: joinedAt,
                            communication_disabled_until:
                                userId === timedOutId ? new Date(eventNow + 60000).toISOString() : null,
                        }),
                    }
                })
                platform(bot, {
                    everyonePermissions: Permissions.ViewChannel | Permissions.ReadMessageHistory,
                })
                const native = nativeReactions(bot, { denySeed: true })
                yield* bot.ready()

                const react = (userId: string, emoji: string, added: boolean, messageId = cardMsgId) =>
                    Effect.gen(function* () {
                        if (added) native.held[emoji]?.add(userId)
                        else native.held[emoji]?.delete(userId)
                        yield* handleEventCardReaction(
                            mem.store,
                            f.ids.guild,
                            bot.client as unknown as Client,
                            {
                                id: messageId,
                                channelId: f.ids.channel,
                                guildId: f.ids.guild,
                                userId,
                                emoji: { name: emoji },
                            },
                            added,
                        )
                    })

                // Non-RSVP emoji costs zero backend calls even before card-index loads
                yield* react(memberId, "🎉", true)
                assert.equal(mem.workCalls.length, 0)
                assert.equal(mem.rsvpCalls.length, 0)

                // First RSVP emoji pages through card-index once and records RSVP
                yield* react(memberId, maybeEmoji, true)
                assert.deepEqual(
                    mem.workCalls.map((call) =>
                        call.operation.type === "card-index" ? call.operation.cursor : call.operation.type,
                    ),
                    [undefined, "synthetic_event_page"],
                )
                assert.equal(mem.rsvps.get(memberId)?.choice, "maybe")

                // Unrelated messages now make ZERO backend calls
                const workBefore = mem.workCalls.length,
                    rsvpBefore = mem.rsvpCalls.length
                yield* react(memberId, goingEmoji, true, f.nextId())
                yield* react(memberId, notGoingEmoji, false, f.nextId())
                assert.equal(mem.workCalls.length, workBefore)
                assert.equal(mem.rsvpCalls.length, rsvpBefore)

                // Timed-out member's added reaction is refused and removed without calling backend
                yield* react(timedOutId, goingEmoji, true)
                assert.equal(mem.rsvpCalls.length, rsvpBefore)
                assert.deepEqual(
                    native.removals.requests().map((req) => [native.emojiOf(req.path), req.path.split("/").at(-1)]),
                    [[goingEmoji, timedOutId]],
                )

                // Self and other bots are ignored silently (no RSVP, no reaction removal)
                const removalsBeforeBots = native.removals.requests().length
                yield* react(f.ids.bot, goingEmoji, true)
                yield* react(otherBotId, goingEmoji, true)
                assert.equal(mem.rsvpCalls.length, rsvpBefore)
                assert.equal(native.removals.requests().length, removalsBeforeBots)

                // Backend 403 refusal (e.g. unverified) removes the added reaction
                mem.setRefuse(403)
                yield* react(memberId, goingEmoji, true)
                assert.equal(native.removals.requests().length, removalsBeforeBots + 1)

                // Backend 404 forgets cached cards so next reaction reloads card-index
                mem.setRefuse(404)
                yield* react(memberId, goingEmoji, true)
                mem.setRefuse(undefined)
                const workBeforeReload = mem.workCalls.length
                yield* react(memberId, goingEmoji, true)
                assert.ok(mem.workCalls.length > workBeforeReload)
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("missing AddReactions does not fail event card publication, and cancelling evicts the card from memory", async () => {
    const f = createFixtures()
    let event = eventDefinition({ channelId: f.ids.channel, capacity: 2, state: "draft" })
    const content: PublishingContent = {
        content: "",
        embed: { title: event.title, description: event.description, fields: [{ name: "Dates", value: "Once" }] },
    }
    const pub = publishingBoundary()
    const mem = rsvpMemory(event, [])
    const store: EventsStore = {
        ...mem.store,
        query: (input) =>
            input.operation.type === "show" ? Effect.succeed({ type: "event", event }) : mem.store.query(input),
        manage: (input) =>
            Effect.sync((): EventsManageResult => {
                if (input.operation.type === "cancel") {
                    event = { ...event, state: "cancelled" }
                    return { duplicate: false, type: "event", event: { ...event } }
                }
                event = { ...event, state: "open" }
                const grant = {
                    attemptId: "synthetic_deny_seed_attempt",
                    postNo: 1,
                    generation: 1,
                    sourceId: input.messageId,
                    actorId: input.context.actor.userId,
                    botId: f.ids.bot,
                    action: "send" as const,
                    channelId: f.ids.channel,
                    source: { type: "human" as const, messageId: input.messageId, createdAt: input.createdAt },
                    provenance: { type: "event" as const, eventNo: event.eventNo, revision: event.revision },
                    consumer: {
                        type: "event" as const,
                        eventNo: event.eventNo,
                        revision: event.revision,
                        purpose: "card" as const,
                    },
                    content,
                    canonicalContent: canonicalPublishingContent(content),
                    dispatchExpiresAt: eventNow + 60000,
                    nativeDeadlineMs: 5000 as const,
                }
                pub.posts.set(1, {
                    postNo: 1,
                    generation: 1,
                    channelId: f.ids.channel,
                    botId: f.ids.bot,
                    outcome: "pending",
                    createdAt: eventNow,
                    updatedAt: eventNow,
                    consumer: grant.consumer,
                    attempt: { ...grant, outcome: "pending", createdAt: eventNow },
                })
                return { duplicate: false, type: "event", event: { ...event }, grant }
            }),
    }

    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(eventNow)
                const bot = yield* createTestBot(
                    createBotOptions({ token, serverId: f.ids.guild }, { events: store, publishing: pub.store }),
                )
                const p = platform(bot, {
                    everyonePermissions: Permissions.ViewChannel | Permissions.ReadMessageHistory,
                })
                p.actor.remove()
                bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${f.ids.user}`, {
                    body: bot.fixtures.member({
                        roles: [p.actorRole.id],
                        joined_at: joinedAt,
                        communication_disabled_until: null,
                    }),
                })
                const cardMsgId = f.nextId()
                let postCount = 0
                p.replies.remove()
                const posts = bot.rest.respond("POST /channels/:id/messages", (request) => ({
                    body: bot.fixtures.message({
                        id: postCount++ === 0 ? cardMsgId : f.nextId(),
                        channel_id: request.path.split("/")[2],
                        author: bot.fixtures.botUser(),
                        ...(postCount === 1 ? { content: "", embeds: [richEmbed(content.embed!)] } : {}),
                    }),
                }))
                const native = nativeReactions(bot, { denySeed: true })
                yield* bot.ready()

                // Publish succeeds cleanly even though AddReactions returns 403, and syncReactionsEffect stops after the first 403
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!event publish study" }))
                yield* posts.next()
                const reply = yield* posts.next()
                yield* bot.idle()
                assert.equal(native.seeds.requests().length, 1)
                assert.match((reply.body as { content: string }).content, /is posted/)

                // Cancelling forgets the card from memory so card-index is queried and returns empty
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!event cancel study" }))
                yield* posts.next()
                yield* bot.idle()
                native.held[goingEmoji]!.add(f.ids.user)
                yield* handleEventCardReaction(
                    store,
                    f.ids.guild,
                    bot.client as unknown as Client,
                    {
                        id: cardMsgId,
                        channelId: f.ids.channel,
                        guildId: f.ids.guild,
                        userId: f.ids.user,
                        emoji: { name: goingEmoji },
                    },
                    true,
                )
                assert.equal(mem.rsvpCalls.length, 0)
                // Clean up helper import usage
                forgetEventCards(bot.client as unknown as Client, f.ids.guild)
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("after a start, reactions given, switched and taken back meanwhile are followed, and an emoji staff cleared changes no answer", async () => {
    const f = createFixtures(),
        channelId = f.nextId(),
        cardId = f.nextId(),
        [added, switched, gone, kept, both, cleared] = Array.from({ length: 6 }, () => f.nextId()) as [
            string,
            string,
            string,
            string,
            string,
            string,
        ]
    const event = eventDefinition({ channelId, capacity: null }),
        mem = rsvpMemory(event, [{ eventNo: event.eventNo, channelId, cardChannelId: channelId, messageId: cardId }])
    const answer = (userId: string, choice: EventsRsvp["choice"], acceptedMessageId = cardId) =>
        mem.rsvps.set(userId, {
            eventNo: event.eventNo,
            occurrenceNo: 1,
            userId,
            joinedAt,
            membershipGeneration: 1,
            revision: 1,
            choice,
            allocation: choice === "going" ? "seat" : "none",
            acceptedCreatedAt: eventNow,
            acceptedMessageId,
        })
    answer(switched, "going")
    answer(gone, "maybe")
    // An answer by command needs no reaction
    answer(kept, "going", "5")
    answer(cleared, "not-going")
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(eventNow)
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild }, {}))
                bot.rest.respond("GET /guilds/:id/members/:id", (request) => ({
                    body: bot.fixtures.member({
                        user: bot.fixtures.user({ id: request.path.split("/").at(-1)! }),
                        roles: [],
                        joined_at: joinedAt,
                        communication_disabled_until: null,
                    }),
                }))
                platform(bot, { everyonePermissions: Permissions.ViewChannel | Permissions.ReadMessageHistory })
                bot.rest.respond(`GET /channels/${channelId}`, {
                    body: bot.fixtures.channel({ id: channelId, type: ChannelType.Text }),
                })
                const native = nativeReactions(bot)
                for (const userId of [added, both]) native.held[goingEmoji]!.add(userId)
                for (const userId of [switched, both]) native.held[maybeEmoji]!.add(userId)
                bot.rest.respond(`GET /channels/${channelId}/messages/${cardId}`, {
                    body: bot.fixtures.message({
                        id: cardId,
                        channel_id: channelId,
                        author: bot.fixtures.botUser(),
                        // Staff removed every ❌, the bot's own with them
                        reactions: [goingEmoji, maybeEmoji].map((name) => ({
                            emoji: { id: null, name },
                            count: native.held[name]!.size + 1,
                            me: true,
                        })),
                    }),
                })
                yield* bot.ready()
                const follow = followMissedEventReactions(mem.store, f.ids.guild, bot.client as unknown as Client)
                yield* follow
                assert.deepEqual(
                    [added, switched, gone, kept, both, cleared].map((userId) => mem.rsvps.get(userId)?.choice),
                    ["going", "maybe", "none", "going", undefined, "not-going"],
                )
                // Nothing is left to follow, so another start writes nothing
                const calls = mem.rsvpCalls.length
                yield* follow
                assert.equal(mem.rsvpCalls.length, calls)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("a reaction that could not be recorded is read again a minute later, and counts then", async () => {
    const f = createFixtures(),
        channelId = f.nextId(),
        cardId = f.nextId(),
        memberId = f.nextId()
    const event = eventDefinition({ channelId, capacity: null }),
        mem = rsvpMemory(event, [{ eventNo: event.eventNo, channelId, cardChannelId: channelId, messageId: cardId }])
    let failures = 1
    const store: EventsStore = {
        ...mem.store,
        rsvp: (input) =>
            Effect.suspend(() =>
                failures-- > 0
                    ? Effect.fail(new EventsStoreError({ operation: "rsvp", status: null }))
                    : mem.store.rsvp(input),
            ),
    }
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(eventNow)
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild }, {}))
                bot.rest.respond("GET /guilds/:id/members/:id", (request) => ({
                    body: bot.fixtures.member({
                        user: bot.fixtures.user({ id: request.path.split("/").at(-1)! }),
                        roles: [],
                        joined_at: joinedAt,
                        communication_disabled_until: null,
                    }),
                }))
                platform(bot, { everyonePermissions: Permissions.ViewChannel | Permissions.ReadMessageHistory })
                bot.rest.respond(`GET /channels/${channelId}`, {
                    body: bot.fixtures.channel({ id: channelId, type: ChannelType.Text }),
                })
                const native = nativeReactions(bot)
                native.held[goingEmoji]!.add(memberId)
                const read = bot.rest.respond(`GET /channels/${channelId}/messages/${cardId}`, {
                    body: bot.fixtures.message({
                        id: cardId,
                        channel_id: channelId,
                        author: bot.fixtures.botUser(),
                        reactions: [{ emoji: { id: null, name: goingEmoji }, count: 2, me: true }],
                    }),
                })
                yield* bot.ready()
                const client = bot.client as unknown as Client,
                    worker = yield* startEventsWorker(store, publishingBoundary().store, f.ids.guild, client)
                const react = Effect.exit(
                    handleEventCardReaction(
                        store,
                        f.ids.guild,
                        client,
                        { id: cardId, channelId, guildId: f.ids.guild, userId: memberId, emoji: { name: goingEmoji } },
                        true,
                        worker,
                    ),
                )
                assert.equal((yield* react)._tag, "Failure")
                assert.equal(mem.rsvps.get(memberId), undefined)
                // The reaction stays on the card, since nothing says that it may not count
                assert.equal(native.removals.requests().length, 0)
                yield* TestClock.adjust("60 seconds")
                yield* bot.idle()
                yield* Effect.promise(() => new Promise((resolve) => setImmediate(resolve)))
                assert.equal(mem.rsvps.get(memberId)?.choice, "going")
                yield* TestClock.adjust("1 hour")
                assert.equal(read.requests().length, 1)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
