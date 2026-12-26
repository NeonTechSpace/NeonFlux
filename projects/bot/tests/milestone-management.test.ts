import assert from "node:assert/strict"
import test from "node:test"
import type {
    MilestonesDelivery,
    MilestonesManageRequest,
    MilestonesPersonalRequest,
    MilestonesQueryResult,
    MilestonesStatusDelivery,
} from "@neonflux/contracts/milestones"
import { parseServerScope } from "@neonflux/contracts/service"
import { Permissions } from "@neontechspace/fluxerly/effect"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Redacted } from "effect"
import { createBotOptions } from "../src/bot.ts"
import { parseManagement } from "../src/response-command.ts"
import { platform, boundary, token } from "./moderation-fixture.ts"
import { publishingBoundary } from "./publishing-fixture.ts"
import { milestoneDelivery, milestoneEpoch, milestoneRoute, milestonesBoundary } from "./milestone-fixture.ts"
import { fakeClient, prefixStore, quietSignal } from "./backend-fake.ts"

function options(
    remote: ReturnType<typeof milestonesBoundary>,
    publishing = publishingBoundary(),
    moderation?: ReturnType<typeof boundary>,
) {
    const f = createFixtures()
    return createBotOptions(
        { token, serverId: f.ids.guild },
        { moderation: moderation?.store, publishing: publishing.store, milestones: remote.store },
    )
}
function direct(bot: Effect.Success<ReturnType<typeof createTestBot>>, channelId: string, content: string) {
    const message = bot.fixtures.message({ channel_id: channelId, content })
    Reflect.deleteProperty(message, "guild_id")
    return message
}
test("reconciling a post that does not exist says the post was not found", async () => {
    const remote = milestonesBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(options(remote)),
                    p = platform(bot)
                yield* bot.ready()
                yield* bot.emit(
                    "MESSAGE_CREATE",
                    bot.fixtures.message({ content: "!milestone reconcile birthday 999999" }),
                )
                const reply = yield* p.replies.next()
                yield* bot.idle()
                assert.equal((reply.body as { content: string }).content, "That draft, template or post was not found")
            }),
        ),
    )
})
test("authenticated personal me and removal work after server departure with DEFCON1 and no owner proof", async () => {
    const remote = milestonesBoundary(),
        moderation = boundary()
    moderation.current.defcon = 1
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(options(remote, publishingBoundary(), moderation)),
                    p = platform(bot)
                p.actor.remove()
                const absent = bot.rest.respond(
                    `GET /guilds/${bot.fixtures.ids.guild}/members/${bot.fixtures.ids.user}`,
                    { status: 404, body: { message: "Synthetic departed member" } },
                )
                yield* bot.ready()
                for (const content of ["!milestone me", "!milestone remove birthday"]) {
                    yield* bot.emit("MESSAGE_CREATE", direct(bot, p.dmId, content))
                    yield* p.replies.next()
                    yield* bot.idle()
                }
                const calls = remote.calls
                    .filter((c) => c.method === "personal")
                    .map((c) => c.input as MilestonesPersonalRequest)
                assert.deepEqual(
                    calls.map((c) => c.operation.type),
                    ["me", "remove"],
                )
                assert(
                    calls.every(
                        (c) =>
                            c.identity.userId === bot.fixtures.ids.user &&
                            c.identity.channelId === p.dmId &&
                            c.serverId === bot.fixtures.ids.guild,
                    ),
                )
                assert.equal(absent.requests().length, 0)
                assert.equal(p.actor.requests().length, 0)
                assert(p.replies.requests().every((r) => r.path === `/channels/${p.dmId}/messages`))
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})
test("public birthday submission receives only private instructions and never persists or publicly echoes month/day", async () => {
    const remote = milestonesBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(options(remote)),
                    p = platform(bot),
                    f = bot.fixtures
                yield* bot.ready()
                yield* bot.emit(
                    "MESSAGE_CREATE",
                    f.message({ content: `!milestone birthday set 02-29 confirm <#${f.ids.channel}>` }),
                )
                const response = yield* p.replies.next()
                yield* bot.idle()
                assert.equal(response.path, `/channels/${p.dmId}/messages`)
                assert(!(response.body as { content: string }).content.includes("02-29"))
                assert(!remote.calls.some((c) => c.method === "personal" || c.method === "manage"))
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})
test("personal enrollment uses actual DM identity and fresh destination/member raw epoch without staff ownership", async () => {
    const remote = milestonesBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(options(remote)),
                    p = platform(bot, {
                        actorOwner: false,
                        actorPermissions: Permissions.ViewChannel | Permissions.ReadMessageHistory,
                    })
                p.actor.remove()
                bot.rest.respond(`GET /guilds/${bot.fixtures.ids.guild}/members/${bot.fixtures.ids.user}`, {
                    body: bot.fixtures.member({
                        roles: [p.actorRole.id],
                        joined_at: milestoneEpoch,
                        communication_disabled_until: null,
                    }),
                })
                yield* bot.ready()
                yield* bot.emit(
                    "MESSAGE_CREATE",
                    direct(bot, p.dmId, `!milestone birthday set 02-29 confirm <#${bot.fixtures.ids.channel}>`),
                )
                yield* p.replies.next()
                yield* bot.idle()
                const input = remote.calls.find((c) => c.method === "personal")!.input as MilestonesPersonalRequest
                assert.equal(input.operation.type, "enroll")
                assert.equal(input.identity.userId, bot.fixtures.ids.user)
                if (input.operation.type !== "enroll") return
                assert.equal(input.operation.participant.member.userId, input.identity.userId)
                assert.equal(input.operation.participant.member.joinedAt, milestoneEpoch)
                assert.equal(input.operation.confirmChannelId, bot.fixtures.ids.channel)
                assert.equal(input.operation.participant.channelId, bot.fixtures.ids.channel)
                assert(!remote.calls.some((c) => c.method === "manage"))
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})
test("personal enrollment resolves a unique channel name and rejects missing names privately", async () => {
    const remote = milestonesBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(options(remote)),
                    p = platform(bot, {
                        actorOwner: false,
                        actorPermissions: Permissions.ViewChannel | Permissions.ReadMessageHistory,
                    })
                p.actor.remove()
                bot.rest.respond(`GET /guilds/${bot.fixtures.ids.guild}/members/${bot.fixtures.ids.user}`, {
                    body: bot.fixtures.member({
                        roles: [p.actorRole.id],
                        joined_at: milestoneEpoch,
                        communication_disabled_until: null,
                    }),
                })
                bot.rest.respond(`GET /guilds/${bot.fixtures.ids.guild}/channels`, {
                    body: [bot.fixtures.channel({ name: "celebrations" })],
                })
                yield* bot.ready()
                yield* bot.emit("MESSAGE_CREATE", direct(bot, p.dmId, "!milestone birthday set 02-29 confirm #missing"))
                const missing = yield* p.replies.next()
                yield* bot.idle()
                assert.match(
                    (missing.body as { content: string }).content,
                    /No text or announcement channel is named #missing/,
                )
                assert(!remote.calls.some((c) => c.method === "personal"))
                yield* bot.emit(
                    "MESSAGE_CREATE",
                    direct(bot, p.dmId, "!milestone birthday set 02-29 confirm #Celebrations"),
                )
                yield* p.replies.next()
                yield* bot.idle()
                const input = remote.calls.find((c) => c.method === "personal")!.input as MilestonesPersonalRequest
                assert.equal(
                    input.operation.type === "enroll" && input.operation.confirmChannelId,
                    bot.fixtures.ids.channel,
                )
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})
test("forged group DM has no personal effects or replies and milestone is reserved from custom commands", async () => {
    const remote = milestonesBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(options(remote)),
                    p = platform(bot)
                p.privateFetch.remove()
                bot.rest.respond(`GET /channels/${p.dmId}`, {
                    body: {
                        id: p.dmId,
                        type: 3,
                        recipients: [bot.fixtures.user(), bot.fixtures.user({ id: p.targetId })],
                        last_message_id: null,
                    },
                })
                yield* bot.ready()
                yield* bot.emit("MESSAGE_CREATE", direct(bot, p.dmId, "!milestone remove"))
                yield* bot.idle()
                assert(!remote.calls.some((c) => c.method === "personal"))
                assert.equal(p.replies.requests().length, 0)
                assert.equal(bot.failures().length, 0)
                assert("error" in parseManagement("custom", ["create", "milestone", "body"]))
            }),
        ),
    )
})
test("first route configuration binds the current plain template revision without requiring embed permission", async () => {
    const remote = milestonesBoundary({
            query: () =>
                Effect.succeed({
                    type: "settings",
                    settings: { enabled: false, revision: 1, activatedAt: 0 },
                    routes: [],
                }),
        }),
        publishing = publishingBoundary(),
        f = createFixtures()
    publishing.drafts.set("template:birthday", {
        kind: "template",
        name: "birthday",
        revision: 3,
        content: { content: "Celebrate {user}" },
        canonicalContent: { content: "Celebrate {user}" },
        createdAt: 1,
        updatedAt: 1,
    })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(options(remote, publishing)),
                    p = platform(bot, {
                        botPermissions:
                            Permissions.ViewChannel | Permissions.SendMessages | Permissions.ReadMessageHistory,
                    })
                yield* bot.ready()
                yield* bot.emit(
                    "MESSAGE_CREATE",
                    bot.fixtures.message({
                        content: `!milestone configure birthday <#${f.ids.channel}> UTC 09:00 reject template birthday`,
                    }),
                )
                yield* p.replies.next()
                const confirm = yield* p.replies.next()
                yield* bot.idle()
                const input = remote.calls.find((c) => c.method === "manage")!.input as MilestonesManageRequest
                assert(input.operation.type === "configure")
                // A route never configured has revision 0, and the template's revision comes from its current draft
                assert.equal(input.operation.expectedRevision, 0)
                assert.deepEqual(input.operation.template, { name: "birthday", revision: 3 })
                assert.equal(input.context.channelId, f.ids.channel)
                assert(input.context.botAuthorized && input.context.actorAuthorized)
                assert.equal(p.replies.requests()[0]!.path, `/channels/${p.dmId}/messages`)
                assert.equal(confirm.path, `/channels/${f.ids.channel}/messages`)
                assert.equal((confirm.body as { content: string }).content, "Details sent by DM")
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})
test("moving celebrations to another channel says how many members have to sign up again and gives staff the line for them", async () => {
    const f = createFixtures(),
        publishing = publishingBoundary(),
        asked: string[] = []
    publishing.drafts.set("template:birthday", {
        kind: "template",
        name: "birthday",
        revision: 3,
        content: { content: "Celebrate {user}" },
        canonicalContent: { content: "Celebrate {user}" },
        createdAt: 1,
        updatedAt: 1,
    })
    let earlier = "31"
    const remote = milestonesBoundary({
        query: (input) =>
            Effect.sync((): MilestonesQueryResult => {
                asked.push(input.operation.type)
                return input.operation.type === "sign-ups"
                    ? { type: "sign-ups", waiting: 0, paused: 12 }
                    : {
                          type: "settings",
                          settings: { enabled: true, revision: 1, activatedAt: 0 },
                          routes: [{ ...milestoneRoute(), channelId: earlier }],
                      }
            }),
        manage: (input) =>
            Effect.succeed({
                duplicate: false,
                type: "route",
                route: { ...milestoneRoute(), channelId: input.context.channelId },
            }),
    })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(options(remote, publishing)),
                    p = platform(bot, {
                        botPermissions:
                            Permissions.ViewChannel | Permissions.SendMessages | Permissions.ReadMessageHistory,
                    })
                yield* bot.ready()
                const configure = Effect.gen(function* () {
                    yield* bot.emit(
                        "MESSAGE_CREATE",
                        bot.fixtures.message({
                            content: `!milestone configure birthday <#${f.ids.channel}> UTC 09:00 reject template birthday`,
                        }),
                    )
                    const answer = yield* p.replies.next()
                    yield* p.replies.next()
                    yield* bot.idle()
                    return (answer.body as { content: string }).content
                })
                const moved = yield* configure
                assert.match(moved, /12 members/)
                assert.ok(moved.includes(`!milestone birthday set MM-DD confirm <#${f.ids.channel}>`))
                // The same channel again changes nothing for members
                earlier = f.ids.channel
                asked.length = 0
                assert.doesNotMatch(yield* configure, /sign up again/)
                assert.ok(!asked.includes("sign-ups"))
            }),
        ),
    )
})
test("a sign-up for a channel NeonFlux cannot post in names the permission it lacks", async () => {
    const remote = milestonesBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(options(remote)),
                    p = platform(bot, { botPermissions: Permissions.ViewChannel | Permissions.SendMessages })
                yield* bot.ready()
                yield* bot.emit(
                    "MESSAGE_CREATE",
                    direct(bot, p.dmId, `!milestone birthday set 02-28 confirm <#${bot.fixtures.ids.channel}>`),
                )
                const answer = yield* p.replies.next()
                yield* bot.idle()
                assert.match((answer.body as { content: string }).content, /Grant Read message history/)
                assert(!remote.calls.some((c) => c.method === "personal"))
            }),
        ),
    )
})
test("staff module and route changes read the current revisions right before the write", async () => {
    const remote = milestonesBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(options(remote)),
                    p = platform(bot)
                yield* bot.ready()
                for (const content of [
                    "!milestone module off",
                    "!milestone enable birthday",
                    "!milestone disable anniversary",
                ]) {
                    yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content }))
                    yield* p.replies.next()
                    const confirm = yield* p.replies.next()
                    assert.equal((confirm.body as { content: string }).content, "Details sent by DM")
                    yield* bot.idle()
                }
                assert.deepEqual(
                    remote.calls.map((c) => c.method),
                    ["query", "manage", "query", "manage", "query", "manage"],
                )
                // The configured birthday route has revision 2, and the anniversary route was never configured
                assert.deepEqual(
                    remote.calls
                        .filter((c) => c.method === "manage")
                        .map((c) => (c.input as MilestonesManageRequest).operation),
                    [
                        { type: "settings", expectedRevision: 1, enabled: false },
                        { type: "enable", kind: "birthday", expectedRevision: 2 },
                        { type: "disable", kind: "anniversary", expectedRevision: 0 },
                    ],
                )
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})
test("delivery status pages with next and says when no next page is remembered", async () => {
    // Staff get birthday rows without their times
    const staffBirthday = (overrides: Partial<MilestonesDelivery> = {}): MilestonesStatusDelivery => {
        const { dueAt: _due, offsetMinutes: _offset, nextCheckAt: _next, ...row } = milestoneDelivery(overrides)
        return row
    }
    const cursors: (string | undefined)[] = []
    const remote = milestonesBoundary({
        query: (input) =>
            Effect.sync((): MilestonesQueryResult => {
                if (input.operation.type === "status")
                    return {
                        type: "status",
                        settings: { enabled: true, revision: 1, activatedAt: 0 },
                        routes: [],
                        accounts: 12,
                        enrollments: 1700,
                        deliveries: 3999,
                        staffReceipts: 3,
                        memberReceipts: 9000,
                        limits: {
                            accounts: 1000,
                            slotsPerAccount: 2,
                            deliveries: 4000,
                            staffReceipts: 1000,
                            memberReceipts: 10000,
                        },
                    }
                if (input.operation.type !== "deliveries")
                    return { type: "settings", settings: { enabled: false, revision: 1, activatedAt: 0 }, routes: [] }
                cursors.push(input.operation.cursor)
                return input.operation.cursor
                    ? { type: "deliveries", deliveries: [] }
                    : {
                          type: "deliveries",
                          deliveries: [
                              staffBirthday(),
                              staffBirthday({ deliveryId: "synthetic_unconfirmed", state: "uncertain", postNo: 4 }),
                              staffBirthday({ deliveryId: "synthetic_posted", state: "sent", postNo: 3 }),
                          ],
                          nextCursor: "synthetic_cursor",
                      }
            }),
    })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(options(remote)),
                    p = platform(bot)
                yield* bot.ready()
                type Body = {
                    content?: string
                    embeds?: { title: string; description: string; fields?: { name: string; value: string }[] }[]
                }
                // Status goes to the DM, and the server channel gets the usual note
                const reply = (content: string) =>
                    Effect.gen(function* () {
                        yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content }))
                        const reply = yield* p.replies.next(),
                            note = yield* p.replies.next()
                        yield* bot.idle()
                        assert.equal((note.body as Body).content, "Details sent by DM")
                        return reply.body as Body
                    })
                const send = (content: string) => reply(content).pipe(Effect.map((body) => body.content ?? ""))
                // The private status card names the member and the year, but never a birthday's date
                const first = (yield* reply("!milestone status birthday")).embeds![0]!
                // Lines carry no commands. One note names the check and the forget command once
                const member = `**<@${bot.fixtures.ids.user}>, 2026:**`
                assert.deepEqual(
                    [first.title, first.description, first.fields],
                    [
                        "Birthday celebrations",
                        [
                            `${member} Queued`,
                            `${member} Not confirmed yet, post #4`,
                            `${member} Posted (post #3)`,
                            "Check a post that is not confirmed with `!milestone reconcile birthday <post>`. Forget a finished post with `!milestone forget birthday <post> confirm`",
                        ].join("\n"),
                        [{ name: "Next", value: "`!milestone status birthday next`" }],
                    ],
                )
                // The status card names a limit only once it is nearly reached
                assert.deepEqual(
                    (yield* reply("!milestone status")).embeds![0]!.fields!.map((field) => [field.name, field.value]),
                    [
                        ["Status", "On"],
                        ["Members signed up", "12"],
                        ["Post records", "3999 of 4000"],
                        ["Sign-ups", "1700 of 2000"],
                        ["Changes today", "3 by staff, 9000 of 10000 by members"],
                    ],
                )
                assert.match(
                    yield* send("!milestone status anniversary next"),
                    /There is no next page to show\. Send !milestone status anniversary to start the list again/,
                )
                assert.deepEqual(
                    (yield* reply("!milestone status birthday next")).embeds![0]!.description,
                    "No celebrations posted yet",
                )
                assert.match(
                    yield* send("!milestone status birthday next"),
                    /Send !milestone status birthday to start the list again/,
                )
                assert.deepEqual(cursors, [undefined, "synthetic_cursor"])
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})
test("a delivery status started in the server continues with next in the DM it was sent to", async () => {
    const cursors: (string | undefined)[] = []
    const remote = milestonesBoundary({
        query: (input) =>
            Effect.sync((): MilestonesQueryResult => {
                if (input.operation.type !== "deliveries")
                    return { type: "settings", settings: { enabled: false, revision: 1, activatedAt: 0 }, routes: [] }
                cursors.push(input.operation.cursor)
                return input.operation.cursor
                    ? { type: "deliveries", deliveries: [] }
                    : { type: "deliveries", deliveries: [milestoneDelivery()], nextCursor: "synthetic_cursor" }
            }),
    })
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(options(remote)),
                    p = platform(bot)
                yield* bot.ready()
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!milestone status birthday" }))
                yield* p.replies.next()
                yield* p.replies.next()
                yield* bot.emit(
                    "MESSAGE_CREATE",
                    bot.fixtures.message({
                        guild_id: undefined,
                        channel_id: p.dmId,
                        content: "!milestone status birthday next",
                    }),
                )
                const next = yield* p.replies.next()
                yield* bot.idle()
                assert.equal(
                    (next.body as { embeds: { description: string }[] }).embeds[0]!.description,
                    "No celebrations posted yet",
                )
                assert.deepEqual(cursors, [undefined, "synthetic_cursor"])
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})
test("milestone instructions sent to the DM print the fixed ! even when the server uses another prefix", async () => {
    const remote = milestonesBoundary(),
        f = createFixtures()
    const general = prefixStore("?")
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions(
                            { token, serverId: f.ids.guild },
                            { publishing: publishingBoundary().store, milestones: remote.store, general },
                        ),
                    ),
                    p = platform(bot)
                yield* bot.ready()
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "?milestone help" }))
                const response = yield* p.replies.next()
                yield* bot.idle()
                assert.equal(response.path, `/channels/${p.dmId}/messages`)
                const content = (response.body as { content: string }).content
                assert.match(content, /!milestone/)
                assert.doesNotMatch(content, /\?milestone/)
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("milestone replies in-channel when DM cannot be opened and wraps multi-mode DM syntax errors with --server", async () => {
    const remote = milestonesBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(options(remote)),
                    p = platform(bot)
                bot.rest.respond("POST /users/@me/channels", { status: 403, body: { message: "DMs closed" } })
                yield* bot.ready()
                yield* bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!milestone status" }))
                const reply = yield* p.replies.next()
                yield* bot.idle()
                assert.equal(reply.path, `/channels/${bot.fixtures.ids.channel}/messages`)
                assert.match((reply.body as { content: string }).content, /Allow direct messages from this server/)
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
    const f = createFixtures()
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
        return Response.json({ error: "Backend unavailable" }, { status: 503 })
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
                    ),
                    p = platform(bot)
                bot.rest.respond("GET /users/@me/guilds", (request) => ({
                    body: request.query.after ? [] : [bot.fixtures.guild({ id: bot.fixtures.ids.guild })],
                }))
                yield* bot.ready()
                yield* bot.idle()
                yield* bot.emit(
                    "MESSAGE_CREATE",
                    direct(bot, p.dmId, `!milestone --server ${bot.fixtures.ids.guild} nonsense`),
                )
                const syntax = yield* p.replies.next()
                yield* bot.idle()
                assert.match(
                    (syntax.body as { content: string }).content,
                    new RegExp(`!milestone --server ${bot.fixtures.ids.guild} help`),
                )
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})
