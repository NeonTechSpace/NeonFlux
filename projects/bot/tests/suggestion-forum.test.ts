import type {
    SuggestionsCardGrant,
    SuggestionsDefinition,
    SuggestionsMemberRequest,
    SuggestionsWorkRow,
} from "@neonflux/contracts/suggestions"
import assert from "node:assert/strict"
import test from "node:test"
import type { PublishingOutcomeRequest } from "@neonflux/contracts/publishing"
import { ChannelType, Permissions, type ThreadCreateEvent } from "@neontechspace/fluxerly/effect"
import { createTestBot, type TestResponder } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Exit, Logger, References, type Scope } from "effect"
import { TestClock } from "effect/testing"
import { processSuggestionCard } from "../src/suggestions.ts"
import { processSuggestionsPass } from "../src/suggestion-worker.ts"
import {
    ensureSuggestionTags,
    followMissedSuggestionPosts,
    forgetSuggestionDestination,
    handleSuggestionForumThreadCreate,
    isForum,
    suggestionForumPostText,
    SuggestionTagError,
} from "../src/suggestion-forum.ts"
import { SuggestionsStoreError, type SuggestionsStore } from "../src/suggestion-store.ts"
import { publishingBoundary } from "./publishing-fixture.ts"
import { platform } from "./moderation-fixture.ts"

const now = Date.parse("2026-01-02T00:00:00Z")
const controlled = <A, E>(work: Effect.Effect<A, E, Scope.Scope>) =>
    Effect.runPromise(Effect.scoped(work).pipe(Effect.provide(TestClock.layer())))
type Bot = Effect.Success<ReturnType<typeof createTestBot>>
const storeWith = (grant: SuggestionsCardGrant): SuggestionsStore => ({
    work: () => Effect.succeed({ type: "reserved", grant }),
    query: () => Effect.die("Unexpected query"),
    member: () => Effect.die("Unexpected member"),
    manage: () => Effect.die("Unexpected management"),
    reaction: () => Effect.die("Unexpected reaction"),
})
const tag = (id: string, name: string, moderated = false) => ({ id, name, moderated, emoji_id: null, emoji_name: null })
function card(forumId: string, overrides: Partial<SuggestionsWorkRow> = {}): SuggestionsWorkRow {
    return {
        suggestionNo: 1,
        cardGeneration: 1,
        desiredRevision: 1,
        channelId: forumId,
        suggestionState: "under-review",
        state: "queued",
        dueAt: now,
        nextCheckAt: now + 60000,
        ...overrides,
    }
}
function grant(bot: Bot, row: SuggestionsWorkRow, overrides: Partial<SuggestionsCardGrant> = {}): SuggestionsCardGrant {
    const binding = {
        type: "suggestion-card" as const,
        suggestionNo: row.suggestionNo,
        cardGeneration: row.cardGeneration,
        desiredRevision: row.desiredRevision,
    }
    return {
        attemptId: "synthetic_forum_attempt",
        postNo: 1,
        generation: 1,
        sourceId: `suggestion_${row.suggestionNo}_${row.cardGeneration}_${row.desiredRevision}_1`,
        actorId: bot.fixtures.ids.bot,
        botId: bot.fixtures.ids.bot,
        channelId: row.threadId ?? row.channelId,
        action: "send",
        source: binding,
        provenance: binding,
        consumer: binding,
        content: { content: "", embed: { title: "Suggestion #1" } },
        canonicalContent: { content: "", embed: { color: 0, title: "Suggestion #1" } },
        dispatchExpiresAt: now + 180000,
        nativeDeadlineMs: 5000,
        forumPostName: "#1 Forum proposition",
        ...overrides,
    }
}
function addGrant(remote: ReturnType<typeof publishingBoundary>, g: SuggestionsCardGrant) {
    remote.posts.set(g.postNo, {
        postNo: g.postNo,
        generation: g.generation,
        botId: g.botId,
        channelId: g.channelId,
        outcome: "pending",
        createdAt: now,
        updatedAt: now,
        consumer: g.consumer,
        attempt: { ...g, outcome: "pending", createdAt: now },
        ...(g.messageId ? { messageId: g.messageId } : {}),
    })
}
const message = (bot: Bot, channelId: string, body: unknown, id = bot.fixtures.nextId()) => {
    const value = body as { content?: string; embeds?: object[] }
    return bot.fixtures.message({
        id,
        channel_id: channelId,
        author: bot.fixtures.botUser(),
        content: value.content ?? "",
        embeds: value.embeds?.map((e) => ({ type: "rich", color: 0, ...e })) ?? [],
    })
}

test("a card whose forum post was deleted stops, and one NeonFlux cannot see waits", async () => {
    for (const visible of [true, false])
        await controlled(
            Effect.gen(function* () {
                yield* TestClock.adjust(`${now} millis`)
                const bot = yield* createTestBot({ token: "synthetic-forum-token" }),
                    f = bot.fixtures
                // Fluxer reports a post in a forum the bot cannot read as missing too
                platform(bot, visible ? {} : { botPermissions: Permissions.SendMessages | Permissions.EmbedLinks })
                const forum = f.forumChannel({ available_tags: [tag(f.nextId(), "Under review")] }),
                    row = card(forum.id, { threadId: f.nextId(), postNo: 1, attemptId: "synthetic_forum_attempt" }),
                    operations: unknown[] = []
                bot.rest.respond(`GET /channels/${forum.id}`, { body: forum })
                bot.rest.respond(`GET /channels/${row.threadId}`, { status: 404, body: { code: "UNKNOWN_CHANNEL" } })
                const done = yield* Effect.exit(
                    processSuggestionCard(
                        {
                            ...storeWith(grant(bot, row)),
                            work: ({ operation }) => {
                                operations.push(operation)
                                return Effect.succeed({ type: "progress", recorded: true })
                            },
                        },
                        publishingBoundary().store,
                        f.ids.guild,
                        bot.client,
                        row,
                    ),
                )
                assert.equal(Exit.isSuccess(done), visible)
                assert.deepEqual(
                    operations,
                    visible
                        ? [
                              {
                                  type: "defer",
                                  binding: { suggestionNo: 1, cardGeneration: 1, desiredRevision: 1 },
                                  gone: true,
                              },
                          ]
                        : [],
                )
            }),
        )
})

test("a forum card adds its missing status tag and starts as a post tagged with its state", async () => {
    await controlled(
        Effect.gen(function* () {
            yield* TestClock.adjust(`${now} millis`)
            const bot = yield* createTestBot({ token: "synthetic-forum-token" }),
                f = bot.fixtures
            platform(bot)
            const forum = f.forumChannel({ available_tags: [tag(f.nextId(), "Ideas")] }),
                tagId = f.nextId(),
                postId = f.nextId()
            bot.rest.respond(`GET /channels/${forum.id}`, { body: forum })
            const create = bot.rest.respond(`POST /channels/${forum.id}/tags`, (request) => ({
                body: {
                    ...forum,
                    available_tags: [...forum.available_tags!, tag(tagId, (request.body as { name: string }).name)],
                },
            }))
            const post = bot.rest.respond(`POST /channels/${forum.id}/threads`, (request) => ({
                status: 201,
                body: {
                    ...f.thread({ id: postId, parent_id: forum.id, owner_id: f.ids.bot }),
                    message: message(bot, postId, (request.body as { message: unknown }).message),
                },
            }))
            const publishing = publishingBoundary(),
                row = card(forum.id),
                sendGrant = grant(bot, row)
            addGrant(publishing, sendGrant)
            const result = yield* processSuggestionCard(
                storeWith(sendGrant),
                publishing.store,
                f.ids.guild,
                bot.client,
                row,
            )
            assert.equal(result?.outcome, "sent", JSON.stringify(result))
            assert.deepEqual(
                create.requests().map((r) => (r.body as { name: string }).name),
                ["Under review"],
            )
            const body = post.requests()[0]!.body as {
                name: string
                applied_tags: string[]
                message: { embeds: unknown[] }
            }
            assert.equal(body.name, "#1 Forum proposition")
            assert.deepEqual(body.applied_tags, [tagId])
            assert.equal(body.message.embeds.length, 1)
            const outcome = publishing.calls.find((c) => c.method === "outcome")!.input as PublishingOutcomeRequest
            assert.equal(outcome.threadId, postId)
            assert(outcome.messageId)
        }),
    )
})

test("a status change reopens an archived post and swaps only its status tag before editing the card in the post", async () => {
    await controlled(
        Effect.gen(function* () {
            yield* TestClock.adjust(`${now} millis`)
            const bot = yield* createTestBot({ token: "synthetic-forum-token" }),
                f = bot.fixtures
            platform(bot)
            const review = f.nextId(),
                planned = f.nextId(),
                other = f.nextId()
            const forum = f.forumChannel({
                available_tags: [tag(review, "Under review"), tag(planned, "Planned"), tag(other, "Ideas")],
            })
            const thread = f.thread({ parent_id: forum.id, owner_id: f.ids.bot, applied_tags: [review, other] }),
                archived = { ...thread, thread_metadata: { ...thread.thread_metadata, archived: true } }
            let current: typeof thread = archived
            bot.rest.respond(`GET /channels/${forum.id}`, { body: forum })
            bot.rest.respond(`GET /channels/${thread.id}`, () => ({ body: current }))
            const edit = bot.rest.respond(`PATCH /channels/${thread.id}`, (request) => {
                const change = request.body as { archived?: boolean; applied_tags?: string[] }
                current = {
                    ...current,
                    ...(change.applied_tags ? { applied_tags: change.applied_tags } : {}),
                    thread_metadata: {
                        ...current.thread_metadata,
                        ...(change.archived === false ? { archived: false } : {}),
                    },
                }
                return { body: current }
            })
            const cardId = f.nextId(),
                old = message(bot, thread.id, { content: "", embeds: [{ title: "Suggestion #1" }] }, cardId)
            bot.rest.respond(`GET /channels/${thread.id}/messages/${cardId}`, { body: old })
            const update = bot.rest.respond(`PATCH /channels/${thread.id}/messages/${cardId}`, (request) => ({
                body: message(bot, thread.id, request.body, cardId),
            }))
            const row = card(forum.id, { threadId: thread.id, suggestionState: "planned", desiredRevision: 2 })
            const editGrant = grant(bot, row, {
                action: "edit",
                messageId: cardId,
                expectedContent: { content: "", embed: { color: 0, title: "Suggestion #1" } },
                content: { content: "", embed: { title: "Suggestion #1 planned" } },
                canonicalContent: { content: "", embed: { color: 0, title: "Suggestion #1 planned" } },
                sourceId: "suggestion_1_1_2_1",
            })
            delete (editGrant as { forumPostName?: string }).forumPostName
            const publishing = publishingBoundary()
            addGrant(publishing, editGrant)
            const result = yield* processSuggestionCard(
                storeWith(editGrant),
                publishing.store,
                f.ids.guild,
                bot.client,
                row,
            )
            assert.equal(result?.outcome, "sent", JSON.stringify(result))
            assert.deepEqual(edit.requests()[0]!.body, { archived: false, applied_tags: [planned, other] })
            assert.equal(update.requests().length, 1)
        }),
    )
})

test("a forum without room for the status tags fails with the fix and adds nothing", async () => {
    await controlled(
        Effect.gen(function* () {
            const bot = yield* createTestBot({ token: "synthetic-forum-token" }),
                f = bot.fixtures
            const forum = f.forumChannel({
                available_tags: Array.from({ length: 18 }, (_, i) => tag(f.nextId(), `Topic ${i}`)),
            })
            const create = bot.rest.respond(`POST /channels/${forum.id}/tags`, { body: forum })
            const decoded = {
                id: forum.id,
                type: 15,
                guildId: f.ids.guild,
                availableTags: forum.available_tags!.map((t) => ({
                    id: t.id,
                    name: t.name,
                    moderated: false,
                    emojiId: null,
                    emojiName: null,
                })),
            } as never
            assert(isForum(decoded))
            const exit = yield* Effect.exit(ensureSuggestionTags(bot.client, decoded))
            assert(Exit.isFailure(exit))
            const error = exit.cause.reasons.find((r) => r._tag === "Fail")
            assert(error?._tag === "Fail" && error.error instanceof SuggestionTagError)
            assert.match(
                error.error.fix,
                /^Remove 3 tags from <#\d+> so NeonFlux can add its status tags, or add the tags Under review, Planned, Completed, Declined and Withdrawn/,
            )
            assert.equal(create.requests().length, 0)
        }),
    )
})

// A forum card whose status tag cannot be added, or whose post's tags cannot be changed, through the worker's pass, with every
// warning and its annotations
async function tagFailureWarnings(answer: TestResponder, failing: "create" | "edit" = "create") {
    const logged: { message: unknown; annotations: Record<string, unknown> }[] = []
    const deferred: number[] = []
    await controlled(
        Effect.gen(function* () {
            yield* TestClock.adjust(`${now} millis`)
            const bot = yield* createTestBot({ token: "synthetic-forum-token" }),
                f = bot.fixtures
            platform(bot)
            const review = f.nextId()
            const forum = f.forumChannel({ available_tags: failing === "edit" ? [tag(review, "Under review")] : [] })
            const thread = f.thread({ parent_id: forum.id, owner_id: f.ids.bot, applied_tags: [] })
            bot.rest.respond(`GET /channels/${forum.id}`, { body: forum })
            bot.rest.respond(`GET /channels/${thread.id}`, { body: thread })
            const refused = bot.rest.respond(
                failing === "edit" ? `PATCH /channels/${thread.id}` : `POST /channels/${forum.id}/tags`,
                answer,
            )
            const row = card(forum.id, failing === "edit" ? { threadId: thread.id } : {})
            const store: SuggestionsStore = {
                ...storeWith(grant(bot, row)),
                work: (input) => {
                    const op = input.operation
                    if (op.type === "list") return Effect.succeed({ type: "cards", cards: [row], hasMore: false })
                    if (op.type === "defer") {
                        deferred.push(op.binding.suggestionNo)
                        return Effect.succeed({ type: "progress", recorded: true })
                    }
                    return Effect.die("Unexpected work")
                },
            }
            yield* processSuggestionsPass(store, publishingBoundary().store, f.ids.guild, bot.client)
            assert.equal(refused.requests().length, 1)
        }).pipe(
            Effect.provide(
                Logger.layer([
                    Logger.make(({ message, fiber }) => {
                        logged.push({
                            message: Array.isArray(message) ? message[0] : message,
                            annotations: { ...fiber.getRef(References.CurrentLogAnnotations) },
                        })
                    }),
                ]),
            ),
        ),
    )
    assert.deepEqual(deferred, [1])
    return logged
}

test("a status tag that cannot be added for a network failure logs the fix with the Fluxer failure's summary", async () => {
    const logged = await tagFailureWarnings(() => {
        throw new Error("Synthetic connection reset")
    })
    assert.equal(logged.length, 1, JSON.stringify(logged))
    assert.match(
        String(logged[0]!.message),
        /^Suggestion 1 card waits: Grant Manage channels to the NeonFlux role and allow it in <#\d+>, or add the tags Under review to <#\d+> yourself$/,
    )
    assert.deepEqual(logged[0]!.annotations, {
        "cause.error": "ChannelOperationError",
        "cause.defect": false,
        "cause.reason": "network",
        "cause.outcome": "unknown",
    })
})

test("a status tag that Fluxer refuses for a missing permission logs the fix with the refusal's summary", async () => {
    const logged = await tagFailureWarnings(() => ({
        status: 403,
        body: { code: "MISSING_PERMISSIONS", message: "Missing permissions" },
    }))
    assert.equal(logged.length, 1, JSON.stringify(logged))
    assert.match(
        String(logged[0]!.message),
        /^Suggestion 1 card waits: .+, or add the tags Under review to <#\d+> yourself$/,
    )
    assert.deepEqual(logged[0]!.annotations, {
        "cause.error": "ChannelOperationError",
        "cause.defect": false,
        "cause.status": 403,
        "cause.reason": "rejected",
        "cause.outcome": "rejected",
    })
})

test("a post whose status tag cannot be changed for a network failure logs the fix with the Fluxer failure's summary", async () => {
    const logged = await tagFailureWarnings(() => {
        throw new Error("Synthetic connection reset")
    }, "edit")
    assert.equal(logged.length, 1, JSON.stringify(logged))
    assert.match(
        String(logged[0]!.message),
        /^Suggestion 1 card waits: Let NeonFlux change the tags of its posts in <#\d+>$/,
    )
    assert.deepEqual(logged[0]!.annotations, {
        "cause.error": "ChannelOperationError",
        "cause.defect": false,
        "cause.reason": "network",
        "cause.outcome": "unknown",
    })
})

function threadEvent(bot: Bot, parentId: string, overrides: Partial<ThreadCreateEvent> = {}): ThreadCreateEvent {
    const id = overrides.id ?? bot.fixtures.nextId()
    return {
        id,
        guildId: bot.fixtures.ids.guild,
        parentId,
        ownerId: bot.fixtures.ids.user,
        name: "Add dark mode",
        type: ChannelType.PublicThread,
        archived: false,
        locked: false,
        autoArchiveMinutes: 4320,
        archiveTimestamp: new Date(now).toISOString(),
        createdAt: new Date(now).toISOString(),
        appliedTagIds: [],
        isNewlyCreated: true,
        ...overrides,
    } as ThreadCreateEvent
}

function submittedRow(input: SuggestionsMemberRequest, suggestionNo = 1): SuggestionsDefinition {
    assert.equal(input.operation.type, "submit")
    return {
        suggestionNo,
        revision: 1,
        authorId: input.context.actor.userId,
        channelId: input.context.channelId,
        text: input.operation.text,
        state: "under-review",
        up: 0,
        down: 0,
        voters: 0,
        desiredRevision: 1,
        publishedRevision: 0,
        cardGeneration: 1,
        cardState: "queued",
        cardStale: true,
        createdAt: input.createdAt,
        updatedAt: now,
        forgetting: false,
        ...(input.operation.threadId ? { threadId: input.operation.threadId } : {}),
    }
}

test("suggestionForumPostText combines title and body, avoids duplication and trims cleanly to 2000 characters", () => {
    assert.equal(suggestionForumPostText("Dark mode", "Add a toggle"), "Dark mode\n\nAdd a toggle")
    assert.equal(suggestionForumPostText("Dark mode", "  dark mode  "), "Dark mode")
    assert.equal(suggestionForumPostText("Dark mode", ""), "Dark mode")
    assert.equal(suggestionForumPostText("Dark mode"), "Dark mode")
    assert.equal(suggestionForumPostText("   \u000c\u202e ", "  "), undefined)
    const long = suggestionForumPostText("Title", "😀".repeat(1200))!
    assert(long.length <= 2000)
    assert(!/[\uD800-\uDBFF]$/.test(long))
})

test("a human creating a native forum post registers a suggestion, tags the post as Under review and posts a live vote card inside it", async () => {
    await controlled(
        Effect.gen(function* () {
            yield* TestClock.adjust(`${now} millis`)
            const bot = yield* createTestBot({ token: "synthetic-forum-token" }),
                f = bot.fixtures
            platform(bot)
            const review = f.nextId(),
                ideas = f.nextId(),
                postId = f.nextId()
            const forum = f.forumChannel({
                available_tags: [tag(review, "Under review"), tag(ideas, "Ideas")],
            })
            let currentThread = f.thread({
                id: postId,
                parent_id: forum.id,
                owner_id: f.ids.user,
                name: "Dark mode",
                applied_tags: [ideas],
            })
            bot.rest.respond(`GET /channels/${forum.id}`, { body: forum })
            bot.rest.respond(`GET /channels/${postId}`, () => ({ body: currentThread }))
            bot.rest.respond(`GET /channels/${postId}/messages/${postId}`, {
                body: f.message({
                    id: postId,
                    channel_id: postId,
                    author: f.user({ id: f.ids.user }),
                    content: "Add a dark theme toggle",
                }),
            })
            const patchThread = bot.rest.respond(`PATCH /channels/${postId}`, (request) => {
                const change = request.body as { applied_tags?: string[] }
                currentThread = {
                    ...currentThread,
                    ...(change.applied_tags ? { applied_tags: change.applied_tags } : {}),
                }
                return { body: currentThread }
            })
            const sendReply = bot.rest.respond(`POST /channels/${postId}/messages`, (request) => ({
                body: message(bot, postId, request.body),
            }))
            const seeds = bot.rest.respond(`PUT /channels/${postId}/messages/:id/reactions/:emoji/@me`, { status: 204 })
            const submitted: SuggestionsMemberRequest[] = []
            const seen = new Set<string>()
            let destinationReads = 0,
                notified = 0
            const publishing = publishingBoundary()
            const row = card(forum.id, { threadId: postId })
            const sendGrant = grant(bot, row, { channelId: postId })
            delete (sendGrant as { forumPostName?: string }).forumPostName
            addGrant(publishing, sendGrant)
            const store: SuggestionsStore = {
                ...storeWith(sendGrant),
                work: (input) => {
                    if (input.operation.type === "destination") {
                        destinationReads++
                        return Effect.succeed({ type: "destination", enabled: true, channelId: forum.id })
                    }
                    return Effect.succeed({ type: "reserved", grant: sendGrant })
                },
                member: (input) => {
                    submitted.push(input)
                    const duplicate = seen.has(input.messageId)
                    seen.add(input.messageId)
                    return Effect.succeed({
                        duplicate,
                        type: "suggestion",
                        suggestion: submittedRow(input),
                    })
                },
            }
            const event = threadEvent(bot, forum.id, { id: postId, name: "Dark mode", appliedTagIds: [ideas] })
            const worker = {
                notify: () =>
                    Effect.sync(() => {
                        notified++
                    }),
            }
            yield* handleSuggestionForumThreadCreate(store, f.ids.guild, bot.client, event, { worker })
            // Duplicate threadCreate event for the same thread is idempotent and does not re-notify
            yield* handleSuggestionForumThreadCreate(store, f.ids.guild, bot.client, event, { worker })
            assert.equal(destinationReads, 1)
            assert.equal(submitted.length, 2)
            assert.equal(submitted[0]!.messageId, postId)
            assert.deepEqual(submitted[0]!.operation, {
                type: "submit",
                text: "Dark mode\n\nAdd a dark theme toggle",
                threadId: postId,
            })
            assert.equal(notified, 1)
            // Worker applies Under review tag on the member's post and sends the live vote card as a reply inside it
            const result = yield* processSuggestionCard(store, publishing.store, f.ids.guild, bot.client, row)
            assert.equal(result?.outcome, "sent", JSON.stringify(result))
            assert.deepEqual(patchThread.requests()[0]!.body, { applied_tags: [review, ideas] })
            assert.equal(sendReply.requests().length, 1)
            assert.deepEqual(
                seeds.requests().map((r) => decodeURIComponent(r.path.split("/")[6]!)),
                ["👍", "👎"],
            )
        }),
    )
})

test("bot posts, webhook posts, other forums and disallowed members are ignored cleanly without backend spam", async () => {
    await controlled(
        Effect.gen(function* () {
            yield* TestClock.adjust(`${now} millis`)
            const bot = yield* createTestBot({ token: "synthetic-forum-token", cache: { channels: true } }),
                f = bot.fixtures
            platform(bot)
            // Connect to the test gateway so READY populates users.getSelf(), matching a live bot
            yield* bot.ready()
            const forum = f.forumChannel({ available_tags: [] }),
                otherForum = f.forumChannel({ available_tags: [] }),
                textChannel = f.channel()
            bot.rest.respond(`GET /channels/${forum.id}`, { body: forum })
            bot.rest.respond(`GET /channels/${otherForum.id}`, { body: otherForum })
            bot.rest.respond(`GET /channels/${textChannel.id}`, { body: textChannel })
            // Warm text channel in SDK cache to verify cached non-forum threads make zero backend calls
            yield* bot.client.channels.fetch(textChannel.id)
            const replies = bot.rest.respond("POST /channels/:id/messages", (request) => ({
                body: message(bot, request.path.split("/")[2]!, request.body),
            }))
            const otherBotId = f.nextId(),
                webhookId = f.nextId(),
                timedOutId = f.nextId()
            bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${otherBotId}`, {
                body: f.member({ user: f.botUser({ id: otherBotId }), roles: [], communication_disabled_until: null }),
            })
            bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${webhookId}`, {
                status: 404,
                body: { code: "UNKNOWN_MEMBER", message: "Unknown member" },
            })
            bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${timedOutId}`, {
                body: f.member({
                    user: f.user({ id: timedOutId }),
                    roles: [],
                    communication_disabled_until: new Date(now + 60000).toISOString(),
                }),
            })
            let destinationReads = 0,
                memberCalls = 0
            const store: SuggestionsStore = {
                query: () => Effect.die("Unexpected query"),
                manage: () => Effect.die("Unexpected manage"),
                reaction: () => Effect.die("Unexpected reaction"),
                work: (input) => {
                    assert.equal(input.operation.type, "destination")
                    destinationReads++
                    return Effect.succeed({ type: "destination", enabled: true, channelId: forum.id })
                },
                member: () => {
                    memberCalls++
                    return Effect.fail(new SuggestionsStoreError({ operation: "member", status: 403 }))
                },
            }
            // Thread in cached text channel: zero backend calls
            yield* handleSuggestionForumThreadCreate(store, f.ids.guild, bot.client, threadEvent(bot, textChannel.id))
            assert.equal(destinationReads, 0)
            // Self-created forum post (e.g. from !suggest submit): zero backend calls
            yield* handleSuggestionForumThreadCreate(
                store,
                f.ids.guild,
                bot.client,
                threadEvent(bot, forum.id, { ownerId: f.ids.bot }),
            )
            assert.equal(destinationReads, 0)
            // Existing thread join (isNewlyCreated: false): zero backend calls
            yield* handleSuggestionForumThreadCreate(
                store,
                f.ids.guild,
                bot.client,
                threadEvent(bot, forum.id, { isNewlyCreated: false }),
            )
            assert.equal(destinationReads, 0)
            // Post in a different forum: reads destination once and caches it; second post costs zero backend calls
            yield* handleSuggestionForumThreadCreate(store, f.ids.guild, bot.client, threadEvent(bot, otherForum.id))
            yield* handleSuggestionForumThreadCreate(store, f.ids.guild, bot.client, threadEvent(bot, otherForum.id))
            assert.equal(destinationReads, 1)
            assert.equal(memberCalls, 0)
            // Another bot's post, webhook post and timed-out member post: all ignored before calling store.member
            yield* handleSuggestionForumThreadCreate(
                store,
                f.ids.guild,
                bot.client,
                threadEvent(bot, forum.id, { ownerId: otherBotId }),
            )
            yield* handleSuggestionForumThreadCreate(
                store,
                f.ids.guild,
                bot.client,
                threadEvent(bot, forum.id, { ownerId: webhookId }),
            )
            yield* handleSuggestionForumThreadCreate(
                store,
                f.ids.guild,
                bot.client,
                threadEvent(bot, forum.id, { ownerId: timedOutId }),
            )
            assert.equal(memberCalls, 0)
            // Empty/invisible title with no starter message: ignored cleanly
            const emptyPostId = f.nextId()
            bot.rest.respond(`GET /channels/${emptyPostId}/messages/${emptyPostId}`, {
                status: 404,
                body: { code: "UNKNOWN_MESSAGE", message: "Unknown message" },
            })
            bot.rest.respond(`GET /channels/${emptyPostId}/messages`, { body: [] })
            yield* handleSuggestionForumThreadCreate(
                store,
                f.ids.guild,
                bot.client,
                threadEvent(bot, forum.id, { id: emptyPostId, name: "   \u000c\u202e  " }),
            )
            assert.equal(memberCalls, 0)
            // Optional work paused: ignored cleanly
            yield* handleSuggestionForumThreadCreate(store, f.ids.guild, bot.client, threadEvent(bot, forum.id), {
                allowed: Effect.succeed(false),
            })
            assert.equal(memberCalls, 0)
            // Backend 403 refusal (e.g. unverified member or DEFCON): fails cleanly without throwing
            const deniedPostId = f.nextId()
            bot.rest.respond(`GET /channels/${deniedPostId}/messages/${deniedPostId}`, {
                body: f.message({
                    id: deniedPostId,
                    channel_id: deniedPostId,
                    author: f.user({ id: f.ids.user }),
                    content: "Unverified attempt",
                }),
            })
            yield* handleSuggestionForumThreadCreate(
                store,
                f.ids.guild,
                bot.client,
                threadEvent(bot, forum.id, { id: deniedPostId }),
            )
            assert.equal(memberCalls, 1)
            // The author reads why in the post, a few times a minute at most
            assert.equal(replies.requests().length, 2)
            const reply = replies.requests().at(-1)!
            assert.equal(reply.path, `/channels/${deniedPostId}/messages`)
            for (let index = 0; index < 6; index++) {
                const id = f.nextId()
                bot.rest.respond(`GET /channels/${id}/messages/${id}`, {
                    body: f.message({ id, channel_id: id, author: f.user({ id: f.ids.user }), content: "Again" }),
                })
                yield* handleSuggestionForumThreadCreate(
                    store,
                    f.ids.guild,
                    bot.client,
                    threadEvent(bot, forum.id, { id }),
                )
            }
            assert.equal(replies.requests().length, 5)
            // Forgetting destination clears the cache so the next forum post re-reads settings
            forgetSuggestionDestination(bot.client, f.ids.guild)
            yield* handleSuggestionForumThreadCreate(store, f.ids.guild, bot.client, threadEvent(bot, otherForum.id))
            assert.equal(destinationReads, 2)
        }),
    )
})

test("forum posts made while the bot was away become suggestions, and known, old and other posts are left alone", async () => {
    await controlled(
        Effect.gen(function* () {
            yield* TestClock.adjust(`${now} millis`)
            const bot = yield* createTestBot({ token: "synthetic-forum-token" }),
                f = bot.fixtures
            platform(bot)
            const forum = f.forumChannel({ available_tags: [] }),
                [known, missed, old, elsewhere] = [f.nextId(), f.nextId(), f.nextId(), f.nextId()] as const
            const thread = (id: string, ageHours: number, parentId = forum.id) =>
                f.thread({
                    id,
                    parent_id: parentId,
                    owner_id: f.ids.user,
                    name: `Post ${id}`,
                    thread_metadata: {
                        ...f.thread().thread_metadata,
                        create_timestamp: new Date(now - ageHours * 3600000).toISOString(),
                    },
                })
            bot.rest.respond(`GET /channels/${forum.id}`, { body: forum })
            bot.rest.respond(`GET /guilds/${f.ids.guild}/threads/active`, {
                body: {
                    threads: [thread(known, 1), thread(missed, 2), thread(old, 24), thread(elsewhere, 1, f.nextId())],
                    members: [],
                },
            })
            bot.rest.respond("GET /channels/:id/messages/:id", (request) => ({
                body: f.message({
                    id: request.path.split("/")[4]!,
                    channel_id: request.path.split("/")[2]!,
                    author: f.user({ id: f.ids.user }),
                    content: "Written while the bot was away",
                }),
            }))
            const submitted: string[] = []
            const store: SuggestionsStore = {
                ...storeWith(undefined as never),
                work: () => Effect.succeed({ type: "destination", enabled: true, channelId: forum.id }),
                member: (input) => {
                    submitted.push(input.messageId)
                    return Effect.succeed({ duplicate: false, type: "suggestion", suggestion: submittedRow(input) })
                },
            }
            yield* followMissedSuggestionPosts(store, f.ids.guild, bot.client, Effect.succeed(new Set([known])))
            assert.deepEqual(submitted, [missed])
        }),
    )
})
