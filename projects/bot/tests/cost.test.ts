// Request cost of one ordinary event with every feature configured but nothing to do. Each scenario boots the real bot
// options against the SDK's in-memory Fluxer with counting backend fakes, then counts what one event adds. The expected
// numbers document the current cost, so a change that makes an event more or less expensive updates them on purpose
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Exit, Layer, Logger, Redacted, References } from "effect"
import { TestClock } from "effect/testing"
import { defaultAntiNukeSettings } from "@neonflux/contracts/anti-nuke"
import { defaultJailSettings } from "@neonflux/contracts/jail"
import { defaultRightsSettings } from "@neonflux/contracts/rights"
import { createBackendRequest } from "../src/backend-http.ts"
import { createBotOptions, type BotStores } from "../src/bot.ts"
import { fakeClient, quietSignal } from "./backend-fake.ts"
import { countOptionalSkip, observeCosts, readCosts, startCostSummary } from "../src/costs.ts"
import { workKinds } from "../src/work-dispatcher.ts"
import { boundary, token } from "./moderation-fixture.ts"
import { publishingBoundary } from "./publishing-fixture.ts"
import { rolesBoundary } from "./roles-fixture.ts"
import { nativeRoles, savedPanel } from "./roles-native-fixture.ts"
import { greetingsBoundary } from "./welcome-fixture.ts"
import { ticketBoundary } from "./ticket-fixture.ts"
import { levelsBoundary } from "./level-fixture.ts"
import { eventsBoundary } from "./event-fixture.ts"
import { schedulesBoundary } from "./schedule-fixture.ts"
import { milestonesBoundary } from "./milestone-fixture.ts"

type Bot = Effect.Success<ReturnType<typeof createTestBot>>
const f = createFixtures()
const now = Date.parse("2026-01-01T00:01:00Z")
// A board's channel, which holds no ordinary message
const boardChannel = "1456074443980899998"
// The posted card of one open suggestion in the ordinary channel
const suggestionCard = "1456074443980899999"
const noWork = {
    kinds: Object.fromEntries(workKinds.map((kind) => [kind, []])),
    cursor: null,
    nextDueIn: null,
}
// The deployment's own requests: scope at startup, usage reports and the work dispatcher. Feature requests go to the counting adapters
let guardState: "normal" | "paused" = "normal"
let antiNukeOn = false
let jailOn = false
const backend = {
    url: "https://synthetic-cost.invalid",
    secret: Redacted.make("synthetic-cost-secret-for-test-only"),
    client: fakeClient((call) => {
        if (call.path === "/service/scope") return { mode: "single", serverIds: [f.ids.guild] }
        if (call.path === "/service/work") return noWork
        if (call.path === "/service/usage")
            return {
                month: "2026-01",
                calls: guardState === "paused" ? 900 : 1,
                budget: 1000,
                state: guardState,
                warn: false,
            }
        throw new Error(`Unexpected backend request ${call.path}`)
    }, quietSignal),
}

// Counts every method call of a backend adapter
function counted<T extends object>(name: string, store: T, calls: string[]): T {
    return new Proxy(store, {
        get: (target, key) => {
            const value: unknown = Reflect.get(target, key)
            return typeof value === "function"
                ? (...args: unknown[]) => {
                      calls.push(`${name}.${String(key)}`)
                      return value.apply(target, args)
                  }
                : value
        },
    })
}
// A backend adapter that answers only the named operations. Any other call is a defect, so an unexpected request fails the test
function fake<T extends object>(name: string, answers: Record<string, (input: never) => unknown>): T {
    return new Proxy(
        {},
        {
            get: (_, key) => {
                const answer = answers[String(key)]
                return (input: never) =>
                    answer ? Effect.sync(() => answer(input)) : Effect.die(`${name}.${String(key)} was not expected`)
            },
        },
    ) as T
}

// Every feature is configured: Automod, join protection, role panels with advanced verification, leveling, analytics and
// the background workers. None of them has anything to do for the measured events
function idleStores(calls: string[]) {
    const publishing = publishingBoundary(),
        roles = rolesBoundary(publishing.store),
        moderation = boundary()
    Object.assign(moderation.current, { automodEnabled: true, securityEnabled: true, joinEnabled: true })
    Object.assign(roles.current, { panelsEnabled: true, verificationEnabled: true, advancedVerificationEnabled: true })
    const stores: BotStores = {
        moderation: moderation.store,
        publishing: publishing.store,
        roles: roles.store,
        greetings: greetingsBoundary().store,
        tickets: ticketBoundary().store,
        leveling: levelsBoundary().store,
        events: eventsBoundary().store,
        schedules: schedulesBoundary().store,
        milestones: milestonesBoundary().store,
        // Feeds cost nothing per event: Only a wake from the work dispatcher makes this worker call, so any call here is a defect
        feed: fake("feed", {}),
        afk: fake("afk", { observe: () => ({ cleared: false, statuses: [] }) }),
        responses: fake("responses", {
            evaluate: () => ({ send: false, autoIdle: true }),
            manage: () => ({
                duplicate: false,
                type: "list",
                kind: "custom",
                page: 1,
                totalPages: 1,
                total: 0,
                moduleEnabled: true,
                definitions: [],
            }),
        }),
        // A channel rule on one command, which the rule scenarios measure. Ordinary messages never look at it
        general: fake("general", {
            get: () => ({
                prefix: "!",
                revision: 1,
                commandRules: [{ command: "ping", channelIds: [f.ids.channel], roleIds: [], updatedAt: 1 }],
            }),
        }),
        analytics: fake("analytics", {
            settings: () => ({ enabled: true }),
            record: () => ({ enabled: true, recorded: true }),
        }),
        metadata: fake("metadata", { admit: () => ({ admitted: false, duplicate: false, reason: "disabled" }) }),
        // Boards load once at startup with their records. A reaction on any other emoji costs nothing, and the board scenarios measure its own
        boards: fake("boards", {
            query: () => ({
                enabled: true,
                boards: [
                    {
                        name: "stars",
                        emoji: "⭐",
                        channelId: boardChannel,
                        threshold: 3,
                        selfReactions: false,
                        bots: false,
                        ignoredChannelIds: [],
                        posted: 0,
                        createdAt: now,
                    },
                ],
            }),
            work: (input: { operation: { type: string } }) =>
                input.operation.type === "index"
                    ? { type: "index", entries: [] }
                    : { type: "progress", recorded: false },
        }),
        // Counters load once at startup. A check makes no backend call, so an event costs nothing more
        counters: fake("counters", { query: () => ({ enabled: true, counters: [] }) }),
        // Reminders and giveaways cost nothing per event, reactions on a giveaway's card included: Only a wake from the work dispatcher makes
        // their workers call, so any call here is a defect
        reminders: fake("reminders", {}),
        giveaways: fake("giveaways", {}),
        cleanup: fake("cleanup", {}),
        suggestions: fake("suggestions", {
            work: () => ({
                type: "card-index",
                cards: [
                    {
                        suggestionNo: 1,
                        channelId: f.ids.channel,
                        cardChannelId: f.ids.channel,
                        messageId: suggestionCard,
                    },
                ],
            }),
            reaction: () => ({ type: "vote", accepted: true, vote: null, suggestion: {} }),
        }),
        backup: fake("backup", {}),
        rolePicker: fake("rolePicker", {}),
        voice: fake("voice", { query: () => ({ type: "state", generators: [], rooms: [] }) }),
        lfg: fake("lfg", {
            query: () => ({
                type: "groups",
                settings: {
                    enabled: false,
                    channelId: null,
                    generatorChannelId: null,
                    expiryMinutes: 60,
                    maxSize: 10,
                    memberGroups: 1,
                    serverGroups: 20,
                    nextGroupNo: 1,
                },
                groups: [],
            }),
        }),
        verification: fake("verification", { ready: () => ({ requests: [] }) }),
        // Sticky messages load once at startup, so a message in a channel without one costs nothing more
        sticky: fake("sticky", { list: () => ({ stickies: [] }) }),
        sidebar: fake("sidebar", {}),
        memberList: fake("memberList", {}),
        // Security alert settings load once at startup too, so with every alert off events cost nothing more. Startup also
        // checks for actions a stopped process left unfinished
        alerts: fake("alerts", {
            get: () => ({
                settings: {
                    invites: false,
                    bots: false,
                    webhooks: false,
                    privileges: false,
                    impersonation: false,
                    kickBots: false,
                    deleteWebhooks: false,
                    removePermissions: false,
                    expectedBotIds: [],
                    expectedWebhookIds: [],
                },
            }),
            observeActions: () => ({ uncertain: 0, admitted: false }),
        }),
        // Anti-nuke settings load once at startup too. While it is off nothing follows, and while it is on it counts audit entries in memory
        antiNuke: fake("antiNuke", {
            get: () => ({ settings: { ...defaultAntiNukeSettings(), enabled: antiNukeOn } }),
            observe: () => ({ uncertain: 0, admitted: false }),
        }),
        // A lockdown's worker waits for a wake, so a server with no lockdown costs nothing
        lockdown: fake("lockdown", {}),
        // Jail and bot-only rights load once at startup and answer every later event from memory, on or off
        jail: fake("jail", {
            memory: () => ({
                settings: jailOn
                    ? { enabled: true, roleId: "9000000000000000001", channelId: "9000000000000000002" }
                    : defaultJailSettings(),
                moderationRoleIds: [],
                jailedIds: [],
                setupRunning: false,
            }),
            due: () => ({ userIds: [] }),
        }),
        rights: fake("rights", {
            get: () => ({ settings: defaultRightsSettings() }),
        }),
        // Help desk settings load once at startup, so a message costs nothing more
        helpDesk: fake("helpDesk", {
            get: () => ({
                settings: {
                    forumIds: [],
                    greeting: null,
                    solvedTag: "Solved",
                    nudgeHours: 24,
                    guardChannelId: null,
                    autoArchive: false,
                    revision: 0,
                },
            }),
        }),
        // The newcomer checklist is read on a server's first member update and kept for ten minutes. A member without a role of every step costs nothing more
        onboarding: fake("onboarding", {
            get: () => ({
                revision: 1,
                settings: { enabled: true, delivery: "welcome", steps: [{ type: "rules" }], completionRoleId: null },
                roleSteps: [["1"]],
            }),
        }),
        presets: fake("presets", {}),
        // A server's first join asks whether a rejoined member has running temporary roles. One without grants skips the later joins
        temporaryRoles: fake("temporaryRoles", { work: () => ({ type: "grants", grants: [], held: false }) }),
    }
    const wrapped = Object.fromEntries(
        Object.entries(stores).map(([name, store]) => [name, counted(name, store as object, calls)]),
    ) as BotStores
    return { stores: wrapped, roles, moderation }
}

interface Measured {
    readonly fluxer: number
    readonly backend: number
    /** One when Fluxer sends the dispatch and the SDK decodes it, zero when the session asked Fluxer to suppress it */
    readonly delivered: number
}

// Boots the bot, lets startup settle, prepares the scenario, then counts what the measured event adds
function measure(
    t: TestContext,
    scenario: (
        bot: Bot,
        native: ReturnType<typeof nativeRoles>,
        panels: { reaction: string; verification: string },
        moderation: ReturnType<typeof boundary>,
    ) => {
        readonly prepare?: Effect.Effect<void, unknown>
        readonly event: readonly [string, unknown]
        /** Runs after the event settled and counts toward it, for work the event starts after a wait */
        readonly after?: Effect.Effect<void, unknown>
    },
) {
    return Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const calls: string[] = [],
                    { stores, roles, moderation } = idleStores(calls)
                const bot = yield* createTestBot(
                    createBotOptions(
                        { token, serverId: f.ids.guild, backend, websiteUrl: "https://synthetic-cost.invalid" },
                        stores,
                    ),
                )
                // Any member or account read answers with a present human, and specific fixtures registered later take precedence
                bot.rest.respond("GET /guilds/:id/members/:id", (request) => ({
                    body: bot.fixtures.member({
                        user: bot.fixtures.user({ id: request.path.split("/").at(-1)! }),
                        joined_at: new Date(now).toISOString(),
                        communication_disabled_until: null,
                    }),
                }))
                bot.rest.respond("GET /users/:id", (request) => ({
                    body: bot.fixtures.user({ id: request.path.split("/").at(-1)! }),
                }))
                const native = nativeRoles(bot)
                bot.rest.respond((request) => new URL(request.url).pathname.endsWith("/users"), {
                    body: {
                        items: [{ id: native.targetId, username: "Synthetic reactor" }],
                        has_more: false,
                        next_after: null,
                    },
                })
                const reaction = savedPanel(bot, native, roles),
                    verification = savedPanel(bot, native, roles, "verification")
                const { prepare, event, after } = scenario(
                    bot,
                    native,
                    { reaction: reaction.published!.messageId, verification: verification.published!.messageId },
                    moderation,
                )
                yield* bot.ready()
                yield* settle(bot)
                if (prepare) {
                    yield* prepare
                    yield* settle(bot)
                }
                const restBefore = bot.requests().length,
                    backendBefore = calls.length,
                    costsBefore = readCosts()
                const emitted = yield* Effect.exit(bot.emit(event[0], event[1]))
                yield* settle(bot)
                if (after) {
                    yield* after
                    yield* settle(bot)
                }
                const rest = bot
                        .requests()
                        .slice(restBefore)
                        .map((request) => `${request.method} ${request.path}`),
                    backendCalls = calls.slice(backendBefore)
                // The production accounting sees the same Fluxer requests and no extra backend transport requests
                assert.equal(readCosts().fluxerRequests - costsBefore.fluxerRequests, rest.length)
                assert.equal(readCosts().backendRequests - costsBefore.backendRequests, 0)
                assert.equal(bot.failures().length, 0)
                return {
                    measured: {
                        fluxer: rest.length,
                        backend: backendCalls.length,
                        delivered: Exit.isSuccess(emitted) ? 1 : 0,
                    } satisfies Measured,
                    rest,
                    backendCalls,
                }
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
}

// Handlers and the workers they wake finish in-memory work without the clock, so repeated idle checks drain them
const settle = (bot: Bot) =>
    Effect.gen(function* () {
        for (let round = 0; round < 3; round++) {
            yield* bot.idle()
            for (let turn = 0; turn < 20; turn++) yield* Effect.yieldNow
        }
    })

// The member Fluxer attaches to an event of a server: the account's membership without the guild ID, and for a message without the user too
const attachedMember = (bot: Bot, userId: string, overrides: Parameters<Bot["fixtures"]["member"]>[0] = {}) => {
    const { guild_id: _, ...member } = bot.fixtures.member({
        user: bot.fixtures.user({ id: userId }),
        joined_at: new Date(now).toISOString(),
        communication_disabled_until: null,
        ...overrides,
    })
    return member
}
const reactionAdd = (messageId: string, userId: string, emoji = "✅", attached?: ReturnType<typeof attachedMember>) =>
    [
        "MESSAGE_REACTION_ADD",
        {
            guild_id: f.ids.guild,
            channel_id: f.ids.channel,
            message_id: messageId,
            user_id: userId,
            emoji: { name: emoji },
            ...(attached ? { member: attached } : {}),
        },
    ] as const
const warmUp = (bot: Bot, userId: string, emoji = "👋") => {
    const [type, payload] = reactionAdd(bot.fixtures.nextId(), userId, emoji)
    return bot.emit(type, payload)
}
const linkMessage = (bot: Bot) =>
    bot.fixtures.message({
        id: "1767225600123456789",
        content: "Release notes https://example.invalid/notes",
        timestamp: new Date(now).toISOString(),
        member: omitIdentity(attachedMember(bot, f.ids.user)),
    })
const omitIdentity = ({ user: _, ...member }: ReturnType<typeof attachedMember>) => member
// A message as Fluxer sends it in a server, with the author's member. Pass attached false for one that has none, such as an author who left
const ordinary = (bot: Bot, content = "Hello everyone", authorId?: string, attached = true) =>
    bot.fixtures.message({
        content,
        timestamp: new Date(now).toISOString(),
        ...(authorId ? { author: bot.fixtures.user({ id: authorId }) } : {}),
        ...(attached ? { member: omitIdentity(attachedMember(bot, authorId ?? f.ids.user)) } : {}),
    })

// A ⭐ on one message, after an earlier one read the channels into memory
const boardReaction = (bot: Bot, userId: string, count: number) => {
    const f = bot.fixtures,
        messageId = f.nextId(),
        warmId = f.nextId()
    const message = (id: string, reactions: number) =>
        bot.rest.respond(`GET /channels/${f.ids.channel}/messages/${id}`, {
            body: f.message({
                id,
                timestamp: new Date(now).toISOString(),
                reactions: [{ emoji: { name: "⭐" }, count: reactions, me: false }],
            }),
        })
    bot.rest.respond(`GET /channels/${boardChannel}`, { body: f.channel({ id: boardChannel }) })
    message(warmId, 1)
    message(messageId, count)
    bot.rest.respond((request) => new URL(request.url).pathname.includes("/reactions/"), {
        body: {
            items: Array.from({ length: count }, (_, i) => ({ id: String(7000 + i), username: "Synthetic reactor" })),
            has_more: false,
            next_after: null,
        },
    })
    return {
        prepare: bot
            .emit(...reactionAdd(warmId, userId, "⭐"))
            .pipe(Effect.andThen(settle(bot)), Effect.andThen(TestClock.adjust("5 seconds"))),
        event: reactionAdd(messageId, userId, "⭐"),
        after: TestClock.adjust("5 seconds"),
    }
}

const scenarios: Record<string, { expected: Measured; run: (t: TestContext) => ReturnType<typeof measure> }> = {
    // The server's first message reads what evaluation needs: the server, its roles, the bot's member and the channel. The author's
    // member comes with the message and fills the cache. One evaluation answers the gate and judges the message, AFK and responses run side by side, and analytics checks its switch lazily
    "the first ordinary message after startup, with no matching response": {
        expected: { fluxer: 4, backend: 5, delivered: 1 },
        run: (t) => measure(t, (bot) => ({ event: ["MESSAGE_CREATE", ordinary(bot)] })),
    },
    // Fluxer attaches no member to a webhook's message, a direct message or a message of an author who left, so evaluation reads the author
    "the first ordinary message after startup, without the author's member": {
        expected: { fluxer: 5, backend: 5, delivered: 1 },
        run: (t) =>
            measure(t, (bot) => ({ event: ["MESSAGE_CREATE", ordinary(bot, "Hello everyone", undefined, false)] })),
    },
    // Later messages are evaluated from the bot's cached copies, which gateway events keep current. The first message's preflight
    // answered that leveling is off, its AFK observation told the bot the author has no status, and responses answered autoIdle,
    // so only the moderation evaluation remains
    "an ordinary message in a warm server, with no matching response": {
        expected: { fluxer: 0, backend: 1, delivered: 1 },
        run: (t) =>
            measure(t, (bot) => ({
                prepare: bot.emit("MESSAGE_CREATE", ordinary(bot)),
                event: ["MESSAGE_CREATE", ordinary(bot, "Hello again")],
            })),
    },
    // When message protection is also off at DEFCON 3 and no autoresponders exist, warm ordinary chat makes zero backend calls
    "an ordinary message in a warm server with protection off and no autoresponders": {
        expected: { fluxer: 0, backend: 0, delivered: 1 },
        run: (t) =>
            measure(t, (bot, _native, _calls, moderation) => {
                moderation.current.automodEnabled = false
                moderation.current.securityEnabled = false
                return {
                    prepare: bot.emit("MESSAGE_CREATE", ordinary(bot)),
                    event: ["MESSAGE_CREATE", ordinary(bot, "Quiet warm message")],
                }
            }),
    },
    // An action still reads the server, its roles, both members and the channel from Fluxer before it deletes. The author's earlier
    // message told the bot that they have no AFK status, so the deleted message asks nothing about it
    "a message automod deletes in a warm server": {
        expected: { fluxer: 6, backend: 3, delivered: 1 },
        run: (t) =>
            measure(t, (bot, native, _, moderation) => {
                const spam = ordinary(bot, "Synthetic spam", native.targetId)
                moderation.store.evaluate = (input) =>
                    Effect.succeed({
                        ...(input.messageId !== spam.id
                            ? { duplicate: false, blocked: false }
                            : {
                                  duplicate: false,
                                  blocked: true,
                                  grant: {
                                      actionId: "synthetic_cost_action",
                                      caseNo: 1,
                                      sourceId: spam.id,
                                      action: "delete" as const,
                                      targetId: native.targetId,
                                      channelId: f.ids.channel,
                                      messageIds: [spam.id],
                                      reason: "Synthetic match",
                                  },
                              }),
                        ...(input.gate ? { gate: moderation.gate(input.gate) } : {}),
                    })
                bot.rest.respond("DELETE /channels/:id/messages/:id", { status: 204 })
                return {
                    prepare: bot.emit("MESSAGE_CREATE", ordinary(bot, "Hello everyone", native.targetId)),
                    event: ["MESSAGE_CREATE", spam],
                }
            }),
    },
    // DEFCON 3 admits a staff command whoever sends it, so only the handler reads the author: the server, the member and the roles, then the reply
    "!custom list in a warm server": {
        expected: { fluxer: 4, backend: 3, delivered: 1 },
        run: (t) =>
            measure(t, (bot) => ({
                prepare: bot.emit("MESSAGE_CREATE", ordinary(bot)),
                event: ["MESSAGE_CREATE", ordinary(bot, "!custom list")],
            })),
    },
    // The startup usage report answers paused, so AFK, custom responses, leveling and analytics skip the message while moderation runs
    "an ordinary message while the bill guard pauses optional work": {
        expected: { fluxer: 4, backend: 1, delivered: 1 },
        run: (t) => {
            guardState = "paused"
            return measure(t, (bot) => ({ event: ["MESSAGE_CREATE", ordinary(bot)] })).finally(() => {
                guardState = "normal"
            })
        },
    },
    // A board's emoji waits five seconds and reads its message once, however many reactions the wait collects. The server's first such reaction
    // also reads the channels into memory. Below the threshold the backend hears nothing
    "a reaction on a board's emoji below its threshold": {
        expected: { fluxer: 1, backend: 0, delivered: 1 },
        run: (t) => measure(t, (bot, native) => boardReaction(bot, native.targetId, 1)),
    },
    // At the threshold it also reads the reactors once and tells the backend, which queues the post for the worker
    "a reaction that reaches a board's threshold": {
        expected: { fluxer: 2, backend: 1, delivered: 1 },
        run: (t) => measure(t, (bot, native) => boardReaction(bot, native.targetId, 3)),
    },
    // Reaction scenarios measure the steady state after the server's first reaction
    // A 👍 learns which messages are suggestion cards once, so a later one on another message reads nothing
    "a reaction on a message that is not a panel": {
        expected: { fluxer: 0, backend: 0, delivered: 1 },
        run: (t) =>
            measure(t, (bot, native) => ({
                prepare: warmUp(bot, native.targetId, "👍"),
                event: reactionAdd(bot.fixtures.nextId(), native.targetId, "👍"),
            })),
    },
    // A giveaway's entries live on Fluxer until its draw, so a reaction on its card is handled by nothing and costs nothing
    "a reaction on a giveaway's card": {
        expected: { fluxer: 0, backend: 0, delivered: 1 },
        run: (t) =>
            measure(t, (bot, native) => ({
                prepare: warmUp(bot, native.targetId, "🎉"),
                event: reactionAdd(bot.fixtures.nextId(), native.targetId, "🎉"),
            })),
    },
    // A room controls card is found in memory, so this also holds for a server with live rooms
    "a reaction on a message that is not a room's controls card": {
        expected: { fluxer: 0, backend: 0, delivered: 1 },
        run: (t) =>
            measure(t, (bot, native) => ({
                prepare: warmUp(bot, native.targetId),
                event: reactionAdd(bot.fixtures.nextId(), native.targetId, "\u{1F512}"),
            })),
    },
    // Rules arrive with the prefix read, so a command costs what it did without them. A rule on the command adds a look in memory,
    // and a channel rule that lets the channel through reads nothing more than the reply. The backend call is the message's own protection check
    "a command with a rule that lets it through": {
        expected: { fluxer: 1, backend: 1, delivered: 1 },
        run: (t) =>
            measure(t, (bot) => ({
                prepare: bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!ping" })),
                event: ["MESSAGE_CREATE", bot.fixtures.message({ content: "!ping" })],
            })),
    },
    // A refused command answers once. The channel it is in is known from the message's protection check, and the member's permissions come
    // from cached copies. The backend call is that protection check
    "a command a rule refuses": {
        expected: { fluxer: 1, backend: 1, delivered: 1 },
        run: (t) =>
            measure(t, (bot) => {
                const other = "1456074443980899998"
                bot.rest.respond(`GET /channels/${other}`, { body: bot.fixtures.channel({ id: other }) })
                return {
                    prepare: Effect.gen(function* () {
                        yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!ping" }))
                        yield* bot.emit("CHANNEL_CREATE", bot.fixtures.channel({ id: other }))
                    }),
                    event: ["MESSAGE_CREATE", bot.fixtures.message({ content: "!ping", channel_id: other })],
                }
            }),
    },
    // A vote reads which of 👍 and 👎 the member holds and sends one backend request. The member comes from the cached
    // copies, and the channel is read once, after which the cache holds it too
    "a reaction on a suggestion card": {
        expected: { fluxer: 3, backend: 1, delivered: 1 },
        run: (t) =>
            measure(t, (bot, native) => {
                // The server owner, who sees the channel, holds only the 👍
                const voter = bot.fixtures.ids.user,
                    users = (emoji: string, items: { id: string; username: string }[]) =>
                        bot.rest.respond(
                            (request) => new URL(request.url).pathname.includes(`/reactions/${emoji}/users`),
                            { body: { items, has_more: false, next_after: null } },
                        )
                users("%F0%9F%91%8D", [{ id: voter, username: "Synthetic voter" }])
                users("%F0%9F%91%8E", [])
                return {
                    prepare: warmUp(bot, native.targetId, "👍"),
                    event: reactionAdd(suggestionCard, voter, "👍", attachedMember(bot, voter)),
                }
            }),
    },
    // The reaction is evaluated from cached copies. The role grant reads Fluxer, and the evaluation after it uses that read
    // A reaction on a role panel skips the verification read the verification panel needs
    "a reaction on a role panel": {
        expected: { fluxer: 6, backend: 9, delivered: 1 },
        run: (t) =>
            measure(t, (bot, native, panels) => ({
                prepare: warmUp(bot, native.targetId),
                event: reactionAdd(panels.reaction, native.targetId),
            })),
    },
    // The first reaction finds no cached copy of the reactor, so the member that comes with the event saves its read. It
    // also reads the server's ticket panels, open LFG groups and open event cards once, so later reactions on other messages
    // cost nothing for them
    "the first reaction on a role panel": {
        expected: { fluxer: 9, backend: 13, delivered: 1 },
        run: (t) =>
            measure(t, (bot, native, panels) => ({
                event: reactionAdd(
                    panels.reaction,
                    native.targetId,
                    "✅",
                    attachedMember(bot, native.targetId, {
                        roles: [...native.roleIds],
                        joined_at: bot.fixtures.member().joined_at,
                    }),
                ),
            })),
    },
    "the first reaction on a role panel, without the reactor's member": {
        expected: { fluxer: 10, backend: 13, delivered: 1 },
        run: (t) => measure(t, (bot, native, panels) => ({ event: reactionAdd(panels.reaction, native.targetId) })),
    },
    // Join protection takes the new member from the event, and its answer carries the gate. Greetings and autorole read Fluxer, analytics
    // checks its switch lazily on first activity, and the first join asks once whether the member has temporary roles to get back
    "a member join": {
        expected: { fluxer: 11, backend: 10, delivered: 1 },
        run: (t) =>
            measure(t, (bot) => {
                const userId = bot.fixtures.nextId()
                return {
                    event: [
                        "GUILD_MEMBER_ADD",
                        {
                            ...bot.fixtures.member({
                                user: bot.fixtures.user({ id: userId }),
                                joined_at: new Date(now).toISOString(),
                            }),
                            guild_id: f.ids.guild,
                        },
                    ],
                }
            }),
    },
    // With jail on and nobody jailed a join reads only memory, so it costs what any join costs
    "a member join with jail on": {
        // Its pass at startup already read what the join's role check would read again
        expected: { fluxer: 8, backend: 10, delivered: 1 },
        run: (t) => {
            jailOn = true
            t.after(() => {
                jailOn = false
            })
            return measure(t, (bot) => {
                const userId = bot.fixtures.nextId()
                return {
                    event: [
                        "GUILD_MEMBER_ADD",
                        {
                            ...bot.fixtures.member({
                                user: bot.fixtures.user({ id: userId }),
                                joined_at: new Date(now).toISOString(),
                            }),
                            guild_id: f.ids.guild,
                        },
                    ],
                }
            })
        },
    },
    // A join after another skips the role policy read, and metadata admission waits while logs answered that they are off
    "a member join after an earlier join": {
        expected: { fluxer: 8, backend: 6, delivered: 1 },
        run: (t) =>
            measure(t, (bot) => {
                const join = () => {
                    const userId = bot.fixtures.nextId()
                    return [
                        "GUILD_MEMBER_ADD",
                        {
                            ...bot.fixtures.member({
                                user: bot.fixtures.user({ id: userId }),
                                joined_at: new Date(now).toISOString(),
                            }),
                            guild_id: f.ids.guild,
                        },
                    ] as const
                }
                const first = join()
                return { prepare: bot.emit(first[0], first[1]), event: join() }
            }),
    },
    // Greeting discovery runs only after an observation that recorded a change. Analytics checks its switch lazily on first activity
    "a member leave": {
        expected: { fluxer: 3, backend: 5, delivered: 1 },
        run: (t) =>
            measure(t, (bot) => ({
                event: [
                    "GUILD_MEMBER_REMOVE",
                    { guild_id: f.ids.guild, user: bot.fixtures.user({ id: bot.fixtures.nextId() }) },
                ],
            })),
    },
    "a member update": {
        expected: { fluxer: 0, backend: 3, delivered: 1 },
        run: (t) =>
            measure(t, (bot, native) => ({
                event: [
                    "GUILD_MEMBER_UPDATE",
                    {
                        ...bot.fixtures.member({
                            user: bot.fixtures.user({ id: native.targetId }),
                            roles: [native.role.id],
                        }),
                        guild_id: f.ids.guild,
                    },
                ],
            })),
    },
    // Only metadata logs admit the entry. Privilege alerts are off, so the security check adds nothing
    "an audit entry while every security alert is off": {
        expected: { fluxer: 0, backend: 1, delivered: 1 },
        run: (t) =>
            measure(t, (bot, native) => ({
                event: [
                    "GUILD_AUDIT_LOG_ENTRY_CREATE",
                    {
                        guild_id: f.ids.guild,
                        id: bot.fixtures.nextId(),
                        action_type: 31,
                        user_id: f.ids.user,
                        target_id: native.role.id,
                        changes: [{ key: "permissions", old_value: "0", new_value: "8" }],
                    },
                ],
            })),
    },
    // Anti-nuke counts in memory. It reads an account and the server's owner once, so a later entry costs no read and no backend call
    "an audit entry with anti-nuke on and nothing to report": {
        expected: { fluxer: 0, backend: 0, delivered: 1 },
        run: (t) => {
            antiNukeOn = true
            t.after(() => {
                antiNukeOn = false
            })
            return measure(t, (bot, native) => {
                const entry = () =>
                    [
                        "GUILD_AUDIT_LOG_ENTRY_CREATE",
                        {
                            guild_id: f.ids.guild,
                            id: bot.fixtures.nextId(),
                            action_type: 22,
                            user_id: f.ids.user,
                            target_id: native.targetId,
                            changes: [],
                        },
                    ] as const
                const first = entry()
                return { prepare: bot.emit(first[0], first[1]), event: entry() }
            })
        },
    },
    "a new invite while invite logs are off": {
        expected: { fluxer: 0, backend: 0, delivered: 1 },
        run: (t) =>
            measure(t, (bot) => ({
                event: [
                    "INVITE_CREATE",
                    {
                        code: "SyntheticCostInvite",
                        type: 0,
                        channel: { id: f.ids.channel, type: 0 },
                        guild: { id: f.ids.guild, name: "Synthetic server" },
                        presence_count: 1,
                        member_count: 2,
                        temporary: false,
                        inviter: bot.fixtures.user(),
                        created_at: new Date(now).toISOString(),
                        uses: 0,
                        max_uses: 0,
                        max_age: 0,
                        expires_at: null,
                    },
                ],
            })),
    },
    // What webhooks post is off by default, so a webhook's message costs no backend call and no read
    "a webhook's message with its log switch off": {
        expected: { fluxer: 0, backend: 0, delivered: 1 },
        run: (t) =>
            measure(t, (bot) => ({
                event: [
                    "MESSAGE_CREATE",
                    bot.fixtures.message({
                        content: "Synthetic webhook text",
                        webhook_id: bot.fixtures.nextId(),
                        author: bot.fixtures.user({ id: bot.fixtures.nextId(), bot: true, system: false }),
                    }),
                ],
            })),
    },
    "a typing notice": {
        expected: { fluxer: 0, backend: 0, delivered: 0 },
        run: (t) =>
            measure(t, () => ({
                event: [
                    "TYPING_START",
                    {
                        guild_id: f.ids.guild,
                        channel_id: f.ids.channel,
                        user_id: f.ids.user,
                        timestamp: Math.floor(now / 1000),
                    },
                ],
            })),
    },
    "a message edit that only adds a link preview": {
        expected: { fluxer: 0, backend: 0, delivered: 1 },
        run: (t) =>
            measure(t, (bot) => {
                const created = linkMessage(bot)
                return {
                    prepare: bot.emit("MESSAGE_CREATE", created),
                    event: [
                        "MESSAGE_UPDATE",
                        {
                            ...created,
                            embeds: [{ type: "link", url: "https://example.invalid/notes", title: "Release notes" }],
                        },
                    ],
                }
            }),
    },
    // The message's creation already read what evaluating the edit needs
    "a text edit": {
        expected: { fluxer: 0, backend: 2, delivered: 1 },
        run: (t) =>
            measure(t, (bot) => {
                const created = linkMessage(bot)
                return {
                    prepare: bot.emit("MESSAGE_CREATE", created),
                    event: [
                        "MESSAGE_UPDATE",
                        {
                            ...created,
                            content: "Release notes, corrected",
                            edited_timestamp: new Date(now).toISOString(),
                        },
                    ],
                }
            }),
    },
}

test("the summary logs each ten-minute change in totals and stays quiet without activity", async () => {
    const messages: unknown[] = []
    const annotations: Array<Record<string, unknown>> = []
    const dropped = { overflow: 0, malformed: 0, collector: 0, closed: 0 }
    const events = { queuedEvents: 0, queuedBytes: 0 }
    const client = {
        diagnostics: () => ({ counters: { eventsDropped: dropped }, events }),
    } as unknown as Parameters<typeof startCostSummary>[0]
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* startCostSummary(client)
                yield* TestClock.adjust("10 minutes")
                assert.deepEqual(messages, [])
                observeCosts({
                    type: "rest",
                    method: "GET",
                    route: "/guilds/:id",
                    status: 200,
                    durationMs: 3,
                    attempt: 1,
                })
                observeCosts({
                    type: "rest",
                    method: "GET",
                    route: "/guilds/:id",
                    status: 429,
                    durationMs: 3,
                    attempt: 2,
                })
                observeCosts({
                    type: "rateLimit",
                    method: "GET",
                    route: "/guilds/:id",
                    waitMs: 250,
                    global: false,
                    pause: "bucket",
                })
                observeCosts({
                    type: "handler",
                    event: "messageCreate",
                    subscriptionId: "messageCreate#1",
                    shardId: 0,
                    durationMs: 1,
                    outcome: "success",
                })
                yield* createBackendRequest(backend)("/service/scope", {})
                dropped.overflow++
                countOptionalSkip()
                events.queuedEvents = 3
                events.queuedBytes = 4096
                assert.deepEqual(
                    { queuedEvents: readCosts(client).queuedEvents, queuedBytes: readCosts(client).queuedBytes },
                    { queuedEvents: 3, queuedBytes: 4096 },
                )
                yield* TestClock.adjust("10 minutes")
                assert.deepEqual(messages, [
                    "Costs in the last 10 minutes: 2 Fluxer requests, 1 backend requests, 1 events, 1 rate-limit waits, 1 dropped events and 1 skipped optional jobs",
                ])
                assert.equal(annotations[0]?.queuedEvents, 3)
                assert.equal(annotations[0]?.queuedBytes, 4096)
                // A stalled queue still surfaces in the summary even when no requests or handlers finished
                yield* TestClock.adjust("10 minutes")
                assert.equal(messages.length, 2)
                events.queuedEvents = 0
                events.queuedBytes = 0
                yield* TestClock.adjust("10 minutes")
                assert.equal(messages.length, 2)
            }),
        ).pipe(
            Effect.provide(
                Layer.mergeAll(
                    Logger.layer([
                        Logger.make(({ message, fiber }) => {
                            messages.push(Array.isArray(message) ? message[0] : message)
                            annotations.push({ ...fiber.getRef(References.CurrentLogAnnotations) })
                        }),
                    ]),
                    TestClock.layer(),
                ),
            ),
        ),
    )
    const totals = readCosts()
    assert.equal(totals.fluxerRoutes["GET /guilds/:id"]! >= 2, true)
    assert.equal(totals.backendPaths["/service/scope"]! >= 1, true)
})

for (const [name, scenario] of Object.entries(scenarios)) {
    test(`cost of ${name}`, async (t) => {
        const { measured, rest, backendCalls } = await scenario.run(t)
        const breakdown = `Fluxer: ${rest.join(", ") || "none"}. Backend: ${backendCalls.join(", ") || "none"}`
        t.diagnostic(breakdown)
        assert.deepEqual(measured, scenario.expected, breakdown)
    })
}

// docs/TECHNOLOGY.md states these counts. The fake answers every read at once and bills as Convex does: one call per
// function call and one per subscription result
test("an idle bot makes the documented backend calls in a day, and an idle server makes none", async () => {
    const billed = new Map<string, number>()
    const bill = (path: string) => billed.set(path, (billed.get(path) ?? 0) + 1)
    const deployment = {
        ...backend,
        client: fakeClient(
            (call) => {
                bill(call.path)
                if (call.path === "/service/scope") return { mode: "single", serverIds: [f.ids.guild] }
                if (call.path === "/service/work") return noWork
                if (call.path === "/service/usage")
                    return { month: "2026-01", calls: 1, budget: null, state: "normal", warn: false }
                throw new Error(`Unexpected backend request ${call.path}`)
            },
            (name, args, onValue, onError) => {
                bill("/service/work-signal")
                return quietSignal(name, args, onValue, onError)
            },
        ),
    }
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const calls: string[] = [],
                    { stores } = idleStores(calls)
                const bot = yield* createTestBot(
                    createBotOptions(
                        {
                            token,
                            serverId: f.ids.guild,
                            backend: deployment,
                            websiteUrl: "https://synthetic-cost.invalid",
                        },
                        stores,
                    ),
                )
                yield* bot.ready()
                yield* settle(bot)
                const atStart = new Map(billed),
                    storeCalls = calls.length
                // Advance one full day in 5-minute steps: safety passes run every 10 minutes (144/day) and usage batches every 10 calls (14/day)
                for (let step = 0; step < 288; step++) {
                    yield* TestClock.adjust("5 minutes")
                    yield* settle(bot)
                }
                const inDay = (path: string) => (billed.get(path) ?? 0) - (atStart.get(path) ?? 0)
                assert.equal(inDay("/service/work"), 144)
                assert.equal(inDay("/service/usage"), 14)
                assert.equal(inDay("/service/work-signal"), 0)
                assert.equal(atStart.get("/service/work-signal"), 1)
                assert.equal(calls.length - storeCalls, 0, calls.slice(storeCalls).join())
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
