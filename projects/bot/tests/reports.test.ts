import assert from "node:assert/strict"
import test from "node:test"
import type { ModerationManageRequest } from "@neonflux/contracts/moderation"
import { REPORT_WAITING_PAGE, type Report, type ReportRefusal } from "@neonflux/contracts/reports"
import { Permissions, type Client } from "@neontechspace/fluxerly/effect"
import { createTestBot, createTestWorld } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Redacted } from "effect"
import { TestClock } from "effect/testing"
import { createBotOptions, type BotStores } from "../src/bot.ts"
import { messageRevisionsOf } from "../src/message-revisions.ts"
import { ModerationStoreError, type ModerationStore } from "../src/moderation-store.ts"
import { parseReportCommand, privateReport, REPORT_AUDIT_REASON } from "../src/report-command.ts"
import { ReportStoreError, type ReportStore } from "../src/report-store.ts"
import { REPORT_EMOJI, reportCard, reportCardBody, reportNoteMs } from "../src/reports.ts"
import { reloadServerRuntime } from "../src/runtime-reload.ts"
import { boundary, caseGrant } from "./moderation-fixture.ts"
import { ownCommands } from "./own-commands-fixture.ts"
import { shown } from "./shown.ts"

const token = Redacted.make("synthetic-reports-test-token"),
    staffChannel = "7300",
    otherChannel = "7301",
    hiddenChannel = "7302",
    author = "7401",
    second = "7402",
    writer = "7403"

test("!report reads a reply, a link and the staff forms, and keeps a reason as typed", () => {
    const link = "https://fluxer.com/channels/11/22/33",
        target = { serverId: "11", channelId: "22", messageId: "33" }
    assert.deepEqual(parseReportCommand(' he\'s rude, "again"', true), {
        type: "report",
        reason: 'he\'s rude, "again"',
    })
    assert.deepEqual(parseReportCommand(" channel spam", true), { type: "report", reason: "channel spam" })
    assert.deepEqual(parseReportCommand("", true), { type: "report", reason: "" })
    assert.deepEqual(parseReportCommand(` ${link} spam`, false), { type: "report", target, reason: "spam" })
    assert.deepEqual(parseReportCommand(` <${link}>`, false), { type: "report", target, reason: "" })
    assert.deepEqual(parseReportCommand(" @someone is rude", false), { type: "report", reason: "@someone is rude" })
    assert.deepEqual(parseReportCommand("", false), { type: "help" })
    assert.deepEqual(parseReportCommand(" channel <#5>", false), { type: "channel", channelId: "5" })
    assert.deepEqual(parseReportCommand(" channel off", false), { type: "channel", channelId: null })
    assert.deepEqual(parseReportCommand(" limit 3", false), { type: "limit", limit: 3 })
    assert("error" in parseReportCommand(" limit 21", false))
    assert.deepEqual(parseReportCommand(" block <@6>", false), { type: "block", userId: "6" })
    assert.deepEqual(parseReportCommand(" blocks next", false), { type: "blocks", next: true })
    assert.equal((parseReportCommand(` ${"a".repeat(900)}`, true) as { reason: string }).reason.length, 300)
    assert.deepEqual(privateReport(`${link}  he is\nrude`), { target, rest: "he is\nrude", command: false })
    assert.deepEqual(privateReport(`!report ${link}`), { target, rest: "", command: true })
    for (const other of [
        "hello",
        "!report",
        "https://fluxer.com/channels/@me/22/33",
        "see https://fluxer.com/channels/1/2/3",
    ])
        assert.equal(privateReport(other), undefined, other)
})

/** The backend's rules that the bot's behavior depends on. backend/tests/reports.test.ts tests the real ones */
function memoryStore(channelId: string | null) {
    const reports = new Map<number, Report>(),
        calls: { method: string; input: unknown }[] = [],
        state = {
            channelId,
            refuse: undefined as ReportRefusal | undefined,
            fail: false,
            staffRoleId: undefined as string | undefined,
        }
    const put = (report: Report) => {
        reports.set(report.reportNo, report)
        return report
    }
    const store: ReportStore = {
        submit: (input) =>
            Effect.suspend((): ReturnType<ReportStore["submit"]> => {
                calls.push({ method: "submit", input })
                if (state.fail) return Effect.fail(new ReportStoreError({ operation: "submit", status: null }))
                const refused = (reason: ReportRefusal, limit?: number) =>
                    Effect.succeed({ type: "refused" as const, reason, ...(limit ? { limit } : {}) })
                if (state.channelId === null) return refused("off")
                if (state.refuse) return refused(state.refuse, 5)
                if (input.message.authorId === input.reporter.userId) return refused("self")
                if (input.message.authorProtected) return refused("staff")
                const old = [...reports.values()].find((report) => report.messageId === input.message.messageId)
                if (old?.reporters.some((entry) => entry.reporterId === input.reporter.userId))
                    return refused("repeated")
                const entry = { reporterId: input.reporter.userId, reason: input.reason, createdAt: input.createdAt }
                return Effect.succeed({
                    type: "recorded" as const,
                    report: put(
                        old
                            ? { ...old, count: old.count + 1, reporters: [entry, ...old.reporters] }
                            : {
                                  reportNo: reports.size + 1,
                                  messageId: input.message.messageId,
                                  channelId: input.message.channelId,
                                  authorId: input.message.authorId,
                                  author: input.message.author,
                                  content: input.message.content,
                                  attachments: input.message.attachments,
                                  count: 1,
                                  reporters: [entry],
                                  cases: 2,
                                  cardChannelId: state.channelId,
                                  cardId: null,
                                  createdAt: input.createdAt,
                              },
                    ),
                })
            }),
        query: (input) =>
            Effect.suspend((): ReturnType<ReportStore["query"]> => {
                calls.push({ method: `query:${input.operation.type}`, input })
                if (state.fail) return Effect.fail(new ReportStoreError({ operation: "query", status: null }))
                const op = input.operation
                const waiting = [...reports.values()].filter((report) => report.cardId === null)
                if (op.type === "channel")
                    return Effect.succeed({
                        type: "channel" as const,
                        channelId: state.channelId,
                        waiting: waiting.length > 0,
                    })
                if (op.type === "waiting")
                    return Effect.succeed({ type: "waiting" as const, reports: waiting.slice(0, REPORT_WAITING_PAGE) })
                if (op.type === "card")
                    return Effect.succeed({
                        type: "card" as const,
                        report: [...reports.values()].find((report) => report.cardId === op.cardId) ?? null,
                    })
                if (op.type === "blocks") return Effect.succeed({ type: "blocks" as const, userIds: [second] })
                return Effect.succeed({
                    type: "status" as const,
                    channelId: state.channelId,
                    hourlyLimit: 5,
                    open: reports.size,
                    waiting: waiting.length,
                    blocked: 1,
                })
            }),
        manage: (input) =>
            Effect.suspend((): ReturnType<ReportStore["manage"]> => {
                calls.push({ method: `manage:${input.operation.type}`, input })
                const op = input.operation
                if (op.type === "block" || op.type === "unblock")
                    return op.actor.isOwner
                        ? Effect.succeed({
                              type: "block" as const,
                              userId: op.userId,
                              blocked: op.type === "block",
                              changed: true,
                          })
                        : Effect.fail(new ReportStoreError({ operation: "manage", status: 403 }))
                const report = reports.get(op.reportNo)
                if (!report) return Effect.succeed({ type: "report" as const, report: null })
                if (op.type === "handled" && !op.actor.nativePermissionAuthorized)
                    return Effect.fail(new ReportStoreError({ operation: "manage", status: 403 }))
                return Effect.succeed({
                    type: "report" as const,
                    report: put(
                        op.type === "card"
                            ? {
                                  ...report,
                                  cardId: op.card?.messageId ?? null,
                                  cardChannelId: op.card?.channelId ?? report.cardChannelId,
                              }
                            : {
                                  ...report,
                                  handledBy: op.actor.userId,
                                  ...(op.type === "acted" ? { [actedOn.get(op.caseNo)!]: op.caseNo } : {}),
                              },
                    ),
                })
            }),
    }
    /** Which part of a report a case of the fake moderation backend belongs to */
    const actedOn = new Map<number, "deleteCaseNo" | "timeoutCaseNo">()
    return {
        store,
        reports,
        calls,
        state,
        actedOn,
        count: (method: string) => calls.filter((c) => c.method === method).length,
    }
}

type Bot = Effect.Success<ReturnType<typeof createTestBot>>
type World = ReturnType<typeof createTestWorld>
interface Scene {
    readonly bot: Bot
    readonly world: World
    readonly memory: ReturnType<typeof memoryStore>
    readonly moderation: ReturnType<typeof boundary>
    readonly actions: ModerationManageRequest[]
    /** Posts a message of the author, which the tests report */
    readonly offense: (content?: string, fields?: Record<string, unknown>) => Effect.Effect<string, unknown>
    /** A member's reply, which answers the ID of the command */
    readonly report: (messageId: string, words: string, persona?: string) => Effect.Effect<string, unknown>
    readonly react: (emoji: string, persona: string, cardId?: string) => Effect.Effect<void, unknown>
    /** The bot's messages in a channel, or in a persona's DM */
    readonly said: (channelId: string) => string[]
    readonly dms: () => string[]
    readonly cards: (channelId?: string) => { id: string; text: string; reactions: string[] }[]
    /** Opens a channel to everyone, or closes it to all but staff and NeonFlux, as staff do in the channel's settings */
    readonly expose: (channelId: string, everyone: boolean) => Effect.Effect<void, unknown>
}
function scene(
    work: (scene: Scene) => Effect.Effect<unknown, unknown>,
    options: {
        channelId?: string | null
        botPermissions?: bigint
        stores?: BotStores
        /** Fluxer refuses DMs to members, as it does for closed ones */
        closedDms?: boolean
    } = {},
) {
    return Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(Date.parse("2026-12-01T12:00:00Z"))
                const memory = memoryStore(options.channelId === undefined ? staffChannel : options.channelId),
                    actions: ModerationManageRequest[] = []
                let caseNo = 10
                const world = createTestWorld({
                    botPermissions:
                        options.botPermissions ??
                        Permissions.ViewChannel |
                            Permissions.SendMessages |
                            Permissions.ReadMessageHistory |
                            Permissions.EmbedLinks |
                            Permissions.AddReactions |
                            Permissions.ManageMessages |
                            Permissions.ModerateMembers,
                    botPosition: 50,
                    channels: [
                        { id: staffChannel, type: 0, name: "reports" },
                        { id: otherChannel, type: 0, name: "general-2" },
                        { id: hiddenChannel, type: 0, name: "secret" },
                    ],
                    personas: {
                        author: { user: { id: author } },
                        second: { user: { id: second } },
                        writer: { user: { id: writer }, dm: true },
                    },
                })
                const serverId = world.fixtures.ids.guild,
                    moderatorRole = world.personas.moderator.member!.roles[0]!
                // Only staff and NeonFlux see the staff channel and the hidden one
                const setExposed = (id: string, everyone: boolean) => {
                    world.channels.set(id, {
                        ...world.channels.get(id)!,
                        permission_overwrites: everyone
                            ? []
                            : [
                                  { id: serverId, type: 0, allow: "0", deny: Permissions.ViewChannel.toString() },
                                  { id: moderatorRole, type: 0, allow: Permissions.ViewChannel.toString(), deny: "0" },
                                  {
                                      id: world.botUser.id,
                                      type: 1,
                                      allow: Permissions.ViewChannel.toString(),
                                      deny: "0",
                                  },
                              ],
                    } as never)
                    return world.channels.get(id)!
                }
                for (const id of [staffChannel, hiddenChannel]) setExposed(id, false)
                const moderation = boundary({
                    manage: (input) =>
                        Effect.suspend((): ReturnType<ModerationStore["manage"]> => {
                            const op = input.operation
                            if (op.type === "settings") {
                                if (!input.actor.isOwner)
                                    return Effect.fail(new ModerationStoreError({ operation: "manage", status: 403 }))
                                if (op.patch.reportChannelId !== undefined)
                                    memory.state.channelId = op.patch.reportChannelId
                                return Effect.succeed({
                                    duplicate: false as const,
                                    type: "settings" as const,
                                    settings: { ...moderation.current, ...op.patch } as never,
                                })
                            }
                            actions.push(input)
                            if (op.type !== "action" || !input.actor.nativePermissionAuthorized)
                                return Effect.fail(
                                    new ModerationStoreError({
                                        operation: "manage",
                                        status: 403,
                                        code: "ACTOR_PERMISSION",
                                    }),
                                )
                            memory.actedOn.set(++caseNo, op.action.type === "delete" ? "deleteCaseNo" : "timeoutCaseNo")
                            return Effect.succeed(caseGrant(input, { caseNo, expectedTimeoutUntil: null }))
                        }),
                })
                const bot = yield* createTestBot({
                    ...createBotOptions(
                        { token, serverId },
                        { reports: memory.store, moderation: moderation.store, ...options.stores },
                    ),
                    world,
                })
                if (options.closedDms)
                    bot.rest.respond("POST /users/@me/channels", {
                        status: 403,
                        body: { code: "CANNOT_SEND_MESSAGES_TO_USER", message: "Cannot send messages to this user" },
                    })
                yield* bot.ready()
                yield* bot.emit("GUILD_CREATE", world.guildCreate())
                yield* bot.idle()
                const mine = (channelId: string) =>
                    [...world.messages.values()].filter(
                        (message) => message.channel_id === channelId && message.author.id === world.botUser.id,
                    )
                const embedText = (message: { content: string; embeds?: readonly unknown[] | null }) => {
                    const [embed] = (message.embeds ?? []) as {
                        title?: string
                        description?: string
                        fields?: { name: string; value: string }[]
                    }[]
                    return embed
                        ? [
                              embed.title,
                              embed.description,
                              ...(embed.fields ?? []).map((field) => `${field.name}: ${field.value}`),
                          ].join("\n")
                        : message.content
                }
                const cards = (channelId = staffChannel) =>
                    mine(channelId)
                        .filter((message) => message.embeds?.length)
                        .map((message) => ({
                            id: message.id,
                            text: embedText(message),
                            reactions: world.reactions(message.id).map((reaction) => reaction.emoji),
                        }))
                yield* work({
                    bot,
                    world,
                    memory,
                    moderation,
                    actions,
                    offense: (content = "Something rude", fields = {}) =>
                        Effect.gen(function* () {
                            const id = world.fixtures.nextId()
                            yield* bot.say(content, { persona: "author", message: { id, ...fields } })
                            return id
                        }),
                    report: (messageId, words, persona = "member") =>
                        Effect.gen(function* () {
                            const id = world.fixtures.nextId()
                            yield* bot.say(`!report ${words}`, {
                                persona,
                                message: {
                                    id,
                                    type: 19,
                                    message_reference: {
                                        message_id: messageId,
                                        channel_id: world.channel.id,
                                        guild_id: serverId,
                                    },
                                },
                            })
                            yield* bot.idle()
                            return id
                        }),
                    react: (emoji, persona, cardId) =>
                        Effect.gen(function* () {
                            const id = cardId ?? cards()[0]!.id
                            yield* bot.react(world.messages.get(id)! as never, emoji, {
                                persona,
                                channelId: staffChannel,
                            })
                            yield* bot.idle()
                        }),
                    said: (channelId) => mine(channelId).map(embedText),
                    dms: () =>
                        [...world.messages.values()]
                            .filter(
                                (message) =>
                                    message.author.id === world.botUser.id && !world.channels.has(message.channel_id),
                            )
                            .map((message) => message.content),
                    cards,
                    expose: (channelId, everyone) =>
                        bot
                            .emit("CHANNEL_UPDATE", setExposed(channelId, everyone) as never)
                            .pipe(Effect.andThen(bot.idle())),
                })
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
}
const thanks = "Thank you. Staff have your report, and nobody else can see it"

test("a member's reply becomes one staff card, and nothing of it stays in the channel or reaches the logs", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            const offense = yield* s.offense("You are **awful** <@6001>")
            const command = yield* s.report(offense, "he's rude again")
            assert.equal(s.world.messages.has(command), false)
            assert.deepEqual(s.said(s.world.channel.id), [])
            assert.deepEqual(s.dms(), [thanks])
            const [card] = s.cards()
            assert.equal(s.cards().length, 1)
            assert(card!.text.startsWith("Report #1\n"))
            // Markdown of the quoted text shows as typed
            assert(card!.text.includes("> You are \\*\\*awful\\*\\*"))
            assert(card!.text.includes(`/${s.world.channel.id}/${offense}`))
            assert(card!.text.includes(`Author: <@${author}>`))
            assert(
                card!.text.includes(`<@${s.world.personas.member.user.id}>`) && card!.text.includes("he's rude again"),
            )
            assert(card!.text.includes(`Earlier cases: 2, see \`!cases ${author}\``))
            assert.deepEqual(card!.reactions, Object.values(REPORT_EMOJI))
            const sent = s.bot
                .requests()
                .filter((request) => request.method === "POST" && request.path === `/channels/${staffChannel}/messages`)
            assert.deepEqual((sent[0]!.body as { allowed_mentions: { users: unknown[] } }).allowed_mentions.users, [])
            // The deletion's event counts as a bot's, which message logs leave out, and its audit reason names no report
            assert.deepEqual(messageRevisionsOf(s.bot.client as unknown as Client).deleted(command), {
                authorBot: true,
            })
            const deletion = s.bot
                .requests()
                .find((request) => request.method === "DELETE" && request.path.endsWith(`/messages/${command}`))
            assert(decodeURIComponent(JSON.stringify(deletion!.headers)).includes(REPORT_AUDIT_REASON))
        }),
    )
})

test("more reports of one message raise the count on its card, and the same member counts once", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            const offense = yield* s.offense()
            yield* s.report(offense, "first")
            yield* s.report(offense, "again")
            yield* s.report(offense, "second", "second")
            assert.equal(s.cards().length, 1)
            assert(s.cards()[0]!.text.includes("Reported by 2 members"))
            assert(s.cards()[0]!.text.includes("first") && s.cards()[0]!.text.includes("second"))
            assert.deepEqual(s.dms(), [thanks, "You already reported that message, and staff have it", thanks])
            // Another message gets its own card
            yield* s.report(yield* s.offense("Other text"), "")
            assert.equal(s.cards().length, 2)
        }),
    )
})

test("a card staff deleted comes back with the next report", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            const offense = yield* s.offense()
            yield* s.report(offense, "first")
            const old = s.cards()[0]!.id
            s.world.messages.delete(old)
            yield* s.report(offense, "second", "second")
            assert.equal(s.cards().length, 1)
            assert.notEqual(s.cards()[0]!.id, old)
            assert.equal(s.memory.reports.get(1)!.cardId, s.cards()[0]!.id)
        }),
    )
})

test("a report about staff, NeonFlux or oneself, or without a message, only hides the command and says why", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            const post = (persona: string) =>
                Effect.gen(function* () {
                    const id = s.world.fixtures.nextId()
                    yield* s.bot.say("Synthetic text", { persona, message: { id } })
                    return id
                })
            yield* s.report(yield* post("moderator"), "abuse")
            yield* s.report(yield* post("owner"), "abuse")
            yield* s.report(yield* post("member"), "oops")
            const own = yield* s.bot.client.messages.send(s.world.channel.id, { content: "From the bot" })
            yield* s.report(own.id, "bad bot")
            yield* s.report("999", "gone")
            const lost = s.world.fixtures.nextId()
            yield* s.bot.say("!report @someone is rude", { persona: "member", message: { id: lost } })
            assert.equal(s.world.messages.has(lost), false)
            const staff =
                "That message is by a member of staff, who could read your report. Tell the server owner or another member of staff directly"
            assert.deepEqual(s.dms(), [
                staff,
                staff,
                "That is your own message. You can delete it yourself",
                "That message can't be reported. Only messages of members, bots and webhooks can",
                "That message is already gone",
                "To report a message, reply to it with !report and a reason, or send NeonFlux a DM with the message's link and a reason",
            ])
            assert.deepEqual(s.cards(), [])
            assert.deepEqual(s.said(s.world.channel.id), ["From the bot"])
        }),
    )
})

test("limits, blocks and backend failures are answered in one line", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            const offense = yield* s.offense()
            for (const reason of ["limit", "blocked", "unavailable"] as const) {
                s.memory.state.refuse = reason
                yield* s.report(offense, "")
            }
            s.memory.state.refuse = undefined
            s.memory.state.fail = true
            yield* s.report(offense, "")
            assert.deepEqual(s.dms(), [
                "You can send 5 reports per hour. Try again later",
                "Staff turned reports off for you. Ask them if you think that is a mistake",
                "You can't send reports right now",
                "Your report could not be sent just now. Try again shortly",
            ])
        }),
    )
})

test("closed DMs leave a short note that says nothing about a report and then goes", async () => {
    await scene(
        (s) =>
            Effect.gen(function* () {
                yield* s.report(yield* s.offense(), "rude")
                const [said] = s.said(s.world.channel.id)
                assert.equal(
                    said,
                    `<@${s.world.personas.member.user.id}> Done, thank you. Allow DMs from this server to read more`,
                )
                assert(!/report/i.test(said!))
                yield* TestClock.adjust(`${reportNoteMs} millis`)
                yield* s.bot.idle()
                assert.deepEqual(s.said(s.world.channel.id), [])
                assert.equal(s.cards().length, 1)
            }),
        { closedDms: true },
    )
})

test("without Manage messages the report still arrives and its author is told to delete the command", async () => {
    await scene(
        (s) =>
            Effect.gen(function* () {
                const command = yield* s.report(yield* s.offense(), "rude")
                assert.equal(s.world.messages.has(command), true)
                assert.equal(s.cards().length, 1)
                assert.deepEqual(s.dms(), [
                    `${thanks}. NeonFlux may not delete messages in <#${s.world.channel.id}>, so delete your command there yourself`,
                ])
            }),
        {
            botPermissions:
                Permissions.ViewChannel |
                Permissions.SendMessages |
                Permissions.ReadMessageHistory |
                Permissions.EmbedLinks |
                Permissions.AddReactions,
        },
    )
})

test("a message link in a DM is a report, and a link to a channel its sender cannot see is not", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            const serverId = s.world.fixtures.ids.guild,
                offense = yield* s.offense(),
                dm = (content: string) => s.bot.say(content, { persona: "writer" }).pipe(Effect.andThen(s.bot.idle()))
            s.world.members.set(writer, {
                ...s.world.personas.member.member!,
                user: s.world.personas.writer!.user,
            } as never)
            const link = (channelId: string, messageId: string) =>
                `https://fluxer.com/channels/${serverId}/${channelId}/${messageId}`
            yield* dm(`${link(s.world.channel.id, offense)} he's rude`)
            assert.equal(s.cards().length, 1)
            assert(s.cards()[0]!.text.includes("he's rude"))
            assert.deepEqual(s.dms(), [thanks])
            const secret = s.world.fixtures.nextId()
            yield* s.bot.say("Staff only", { persona: "moderator", message: { id: secret, channel_id: hiddenChannel } })
            yield* dm(`!report ${link(hiddenChannel, secret)} what is this`)
            yield* dm(`!report ${link("123", "456")}`)
            yield* dm("!report he is rude")
            assert.deepEqual(s.dms().slice(1), [
                "NeonFlux found no such message in a channel you can read. Check the link",
                "NeonFlux found no such message in a channel you can read. Check the link",
                "To report a message, send its link here with a reason. Copy the link from the message's menu",
            ])
            // A link to a server NeonFlux does not serve, and ordinary words, are no report
            yield* dm("https://fluxer.com/channels/1/2/3 look")
            yield* dm("hello")
            assert.equal(s.dms().filter((text) => text === thanks).length, 1)
            assert.equal(s.memory.count("submit"), 1)
        }),
    )
})

test("staff delete the message, time out the author and close the report with the card's reactions", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            const offense = yield* s.offense(),
                moderator = s.world.personas.moderator.user.id
            yield* s.report(offense, "rude")
            yield* s.react(REPORT_EMOJI.delete, "moderator")
            assert.equal(s.world.messages.has(offense), false)
            assert(s.cards()[0]!.text.includes("Report #1, handled"))
            assert(s.cards()[0]!.text.includes(`Done: Message deleted, case #11\nHandled by <@${moderator}>`))
            yield* s.react(REPORT_EMOJI.timeout, "moderator")
            assert(s.cards()[0]!.text.includes("Author timed out for 1 hour, case #12"))
            assert(s.world.members.get(author)!.communication_disabled_until)
            const [removal, timeout] = s.actions.map((action) => action.operation)
            assert(removal!.type === "action" && timeout!.type === "action")
            assert.deepEqual(removal.action, {
                type: "delete",
                channelId: s.world.channel.id,
                messageIds: [offense],
                reason: "Reported message, report #1",
                // The author's cases list it
                targetId: author,
            })
            // The author reads this reason, so it holds no word of the reporter
            assert.deepEqual(timeout.action, {
                type: "timeout",
                targetId: author,
                durationSeconds: 3600,
                reason: "Reported message, report #1",
                message: { channelId: s.world.channel.id, messageId: offense },
            })
            assert.equal(new Set(s.actions.map((action) => action.messageId)).size, 2)
            // A second reaction does nothing twice
            yield* s.react(REPORT_EMOJI.delete, "owner")
            assert.equal(s.actions.length, 2)
            assert(s.said(staffChannel).some((text) => text.includes("already deleted, see case #11")))
            yield* TestClock.adjust(`${reportNoteMs} millis`)
            yield* s.bot.idle()
            assert.equal(s.said(staffChannel).length, 1)
        }),
    )
})

test("✅ closes a report without an action", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            yield* s.report(yield* s.offense(), "rude")
            yield* s.react(REPORT_EMOJI.handled, "moderator")
            assert(s.cards()[0]!.text.includes("Report #1, handled"))
            assert.equal(s.actions.length, 0)
        }),
    )
})

test("a member who may not moderate changes nothing, and their reaction goes", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            const offense = yield* s.offense(),
                outsider = s.world.personas.member.user.id
            yield* s.report(offense, "rude", "second")
            for (const emoji of Object.values(REPORT_EMOJI)) yield* s.react(emoji, "member")
            assert.equal(s.world.messages.has(offense), true)
            assert.equal(s.world.members.get(author)!.communication_disabled_until ?? null, null)
            assert(!s.cards()[0]!.text.includes("handled"))
            const notes = s.said(staffChannel).filter((text) => text.startsWith(`<@${outsider}> `))
            assert.equal(notes.length, 3)
            assert(
                notes.some((text) => text.includes("Manage messages")) || notes.some((text) => text.includes("need")),
            )
            assert(notes.some((text) => text.includes("Only moderation staff can handle reports")))
            for (const state of s.world.reactions(s.cards()[0]!.id)) assert(!state.userIds.includes(outsider))
        }),
    )
})

test("a message that is gone, an author who left and a webhook get a clear answer", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            const offense = yield* s.offense()
            yield* s.report(offense, "rude")
            s.world.messages.delete(offense)
            s.world.members.delete(author)
            yield* s.react(REPORT_EMOJI.delete, "moderator")
            yield* s.react(REPORT_EMOJI.timeout, "moderator")
            const notes = s.said(staffChannel).join("\n")
            assert(notes.includes("That message is already gone. Use ✅ to close the report"))
            assert(notes.includes("The author left the server, so there is nobody to time out"))
            assert.equal(s.actions.length, 0)
        }),
    )
})

test("other reactions cost nothing, and other channels cost one read per run", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            const id = yield* s.offense()
            const react = (emoji: string) =>
                s.bot
                    .react(s.world.messages.get(id)! as never, emoji, { persona: "member" })
                    .pipe(Effect.andThen(s.bot.idle()))
            yield* react("👍")
            assert.equal(s.memory.calls.length, 0)
            yield* react("✅")
            yield* react("🗑️")
            assert.deepEqual(
                s.memory.calls.map((call) => call.method),
                ["query:channel"],
            )
        }),
    )
})

test("while reports are off the command says so and nothing is deleted or sent", async () => {
    await scene(
        (s) =>
            Effect.gen(function* () {
                const command = yield* s.report(yield* s.offense(), "rude")
                assert.equal(s.world.messages.has(command), true)
                assert.deepEqual(s.said(s.world.channel.id), ["This server takes no reports through NeonFlux"])
                assert.equal(s.memory.count("submit"), 0)
                yield* s.report(yield* s.offense(), "rude")
                assert.equal(s.memory.calls.length, 1)
                // The dashboard turned reports on
                s.memory.state.channelId = staffChannel
                yield* reloadServerRuntime(s.bot.client as unknown as Client, s.world.fixtures.ids.guild, "moderation")
                yield* s.report(yield* s.offense(), "rude")
                assert.equal(s.cards().length, 1)
            }),
        { channelId: null },
    )
})

test("DEFCON leaves reports to the backend's own rule, and a command automod stopped is still hidden", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            for (const level of [2, 1] as const) {
                s.moderation.current.defcon = level
                yield* s.report(yield* s.offense(), "rude")
            }
            assert.equal(s.memory.count("submit"), 2)
        }),
    )
    const blocking = boundary({
        evaluate: () => Effect.succeed({ duplicate: false, blocked: true, gate: { ...open } }),
    })
    blocking.current.automodEnabled = true
    await scene(
        (s) =>
            Effect.gen(function* () {
                const command = yield* s.report(yield* s.offense(), "he said a blocked word")
                assert.equal(s.world.messages.has(command), false)
                assert.equal(s.memory.count("submit"), 0)
            }),
        { stores: { moderation: blocking.store } },
    )
})
const open = {
    allowed: true,
    defcon: 3 as const,
    messageProtectionEnabled: true,
    joinProtectionEnabled: false,
    botMessageProtectionEnabled: false,
}

test("only an administrator chooses the channel, and one everyone can read is refused", async () => {
    await scene(
        (s) =>
            Effect.gen(function* () {
                const say = (content: string, persona: string) =>
                    s.bot.say(content, { persona }).pipe(Effect.map((replies) => replies.map((reply) => reply.content)))
                assert.deepEqual(yield* say(`!report channel <#${staffChannel}>`, "moderator"), [
                    "Only the server owner or an administrator can change report settings",
                ])
                assert.deepEqual(yield* say(`!report channel <#${otherChannel}>`, "owner"), [
                    `Everyone can read <#${otherChannel}>, and a report names who sent it. Choose a channel only staff can read`,
                ])
                // Hidden from everyone and open to a role every member has is no staff channel either
                const memberRole = s.world.fixtures.nextId(),
                    staff = s.world.channels.get(staffChannel)!,
                    serverId = s.world.fixtures.ids.guild
                s.world.roles.set(memberRole, {
                    ...s.world.roles.get(serverId)!,
                    id: memberRole,
                    name: "Member",
                    position: 1,
                    permissions: "0",
                } as never)
                s.world.channels.set(staffChannel, {
                    ...staff,
                    permission_overwrites: [
                        ...staff.permission_overwrites!,
                        { id: memberRole, type: 0, allow: Permissions.ViewChannel.toString(), deny: "0" },
                    ],
                } as never)
                assert.match(
                    (yield* say(`!report channel <#${staffChannel}>`, "owner"))[0]!,
                    new RegExp(`not staff can read <#${staffChannel}>`),
                )
                // A helper role named as staff may hold no permission of its own
                s.moderation.current.staffRoleIds.moderation = [memberRole]
                const [on] = yield* s.bot.say(`!report channel <#${staffChannel}>`, { persona: "owner" })
                assert.ok(shown(on).startsWith(`Reports are on\nReports go to: <#${staffChannel}>\n`))
                yield* s.report(yield* s.offense(), "rude")
                assert.equal(s.cards().length, 1)
                assert.deepEqual(yield* say(`!report block <@${second}>`, "owner"), [
                    `<@${second}> can no longer report messages`,
                ])
                assert.deepEqual(yield* say(`!report block <@${second}>`, "moderator"), [
                    "Only moderation staff can manage reports. See !mod staff",
                ])
                assert.deepEqual(yield* say("!report limit 3", "owner"), ["Members can now send 3 reports per hour"])
                assert.deepEqual(yield* say("!report channel off", "owner"), ["Reports are off"])
            }),
        { channelId: null },
    )
})

const unreached =
    "Your report is saved, but NeonFlux could not reach staff with it yet. Tell a member of staff directly"

test("a report waits while everyone can read the staff channel, and follows once the channel is private", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            yield* s.expose(staffChannel, true)
            const offense = yield* s.offense(),
                command = yield* s.report(offense, "first")
            // Neither the reporter nor their words show in a public channel, and the reporter is not told that staff know
            assert.equal(s.world.messages.has(command), false)
            assert.deepEqual(s.said(staffChannel), [])
            assert.deepEqual(s.dms(), [unreached])
            const [status] = yield* s.bot.say("!report status", { persona: "owner" })
            assert(JSON.stringify(status).includes("Not shown to staff yet"))
            yield* s.report(yield* s.offense("Other text"), "other", "second")
            assert.equal(s.memory.reports.size, 2)
            // Another channel's change asks the backend nothing
            const before = s.memory.calls.length
            yield* s.expose(otherChannel, true)
            assert.equal(s.memory.calls.length, before)
            yield* s.expose(staffChannel, false)
            assert.equal(s.cards().length, 2)
            assert(s.cards().some((card) => card.text.includes("first")))
            assert.deepEqual(s.cards()[0]!.reactions, Object.values(REPORT_EMOJI))
            const settled = s.memory.calls.length
            yield* s.expose(staffChannel, false)
            assert.equal(s.memory.calls.length, settled)
            // The card works, and the next reporter is thanked
            yield* s.report(offense, "third", "second")
            assert.equal(s.cards().length, 2)
            assert.equal(s.dms().at(-1), thanks)
        }),
    )
})

test("a new report of a message whose card everyone can read by now does not add its reporter there", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            const offense = yield* s.offense()
            yield* s.report(offense, "first")
            yield* s.expose(staffChannel, true)
            yield* s.report(offense, "second words", "second")
            assert.deepEqual(s.dms(), [thanks, unreached])
            assert.equal(s.cards().length, 1)
            assert(!s.cards()[0]!.text.includes("second words"))
            assert.equal(s.memory.reports.get(1)!.cardId, null)
            yield* s.expose(staffChannel, false)
            assert(s.cards().some((card) => card.text.includes("first") && card.text.includes("second words")))
        }),
    )
})

test("waiting reports follow into another channel the dashboard or !report channel chose", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            yield* s.expose(staffChannel, true)
            yield* s.report(yield* s.offense(), "first")
            assert.deepEqual(s.said(staffChannel), [])
            s.memory.state.channelId = hiddenChannel
            yield* reloadServerRuntime(s.bot.client as unknown as Client, s.world.fixtures.ids.guild, "moderation")
            yield* s.bot.idle()
            assert.equal(s.cards(hiddenChannel).length, 1)
            yield* s.expose(hiddenChannel, true)
            yield* s.report(yield* s.offense("Other text"), "second")
            assert.equal(s.cards(hiddenChannel).length, 1)
            yield* s.expose(staffChannel, false)
            yield* s.bot.say(`!report channel <#${staffChannel}>`, { persona: "owner" })
            yield* s.bot.idle()
            assert.equal(s.cards().length, 1)
            assert(s.cards()[0]!.text.includes("second"))
        }),
    )
})

test("a staff channel that is gone loses no report, not even one that had a card there", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            const offense = yield* s.offense()
            yield* s.report(offense, "first")
            const gone = s.world.channels.get(staffChannel)!
            s.world.channels.delete(staffChannel)
            yield* s.bot.emit("CHANNEL_DELETE", gone as never)
            yield* s.report(offense, "second", "second")
            // The card's channel is no longer one of the world's, so its card counts as a DM without text
            assert.deepEqual(s.dms().filter(Boolean), [thanks, unreached])
            assert.equal(s.memory.reports.get(1)!.cardId, null)
            yield* s.bot.say(`!report channel <#${hiddenChannel}>`, { persona: "owner" })
            yield* s.bot.idle()
            assert.equal(s.cards(hiddenChannel).length, 1)
            assert(s.cards(hiddenChannel)[0]!.text.includes("second"))
        }),
    )
})

test("a server's own custom command keeps the name report, and a link in a DM still reports", async () => {
    await scene(
        (s) =>
            Effect.gen(function* () {
                const command = yield* s.report(yield* s.offense(), "rude")
                assert.equal(s.world.messages.has(command), true)
                assert.deepEqual(s.said(s.world.channel.id), ["Our own report"])
                assert.deepEqual(s.dms(), [])
                assert.equal(s.memory.calls.length, 0)
            }),
        { stores: ownCommands(["report"]).stores },
    )
    // Without one the built-in command answers, whatever else the server's custom commands do
    await scene(
        (s) =>
            Effect.gen(function* () {
                yield* s.report(yield* s.offense(), "rude")
                assert.equal(s.cards().length, 1)
                assert.deepEqual(s.said(s.world.channel.id), [])
            }),
        { stores: ownCommands([]).stores },
    )
})

test("a card names the newest reporters and what the message held", () => {
    const report: Report = {
        reportNo: 4,
        messageId: "33",
        channelId: "22",
        authorId: author,
        author: "webhook",
        content: "",
        attachments: 2,
        count: 9,
        reporters: [{ reporterId: "6001", reason: "secret words", createdAt: 1000 }],
        cases: 0,
        cardChannelId: "44",
        cardId: null,
        createdAt: 1000,
    }
    const text = JSON.stringify(reportCard(report, "11"))
    assert(text.includes("6001") && text.includes("secret words") && text.includes("and 8 more"))
    assert(text.includes("2 files") && text.includes("The message has no text"))
    assert(!text.includes("Earlier cases"))
})

test("a long card in text replies stays one message with its result and every reporter shown", () => {
    const { content } = reportCardBody(
        {
            reportNo: 4,
            messageId: "33",
            channelId: "22",
            authorId: author,
            author: "member",
            content: "x".repeat(1000),
            attachments: 0,
            count: 5,
            reporters: Array.from({ length: 5 }, (_, index) => ({
                reporterId: String(6001 + index),
                reason: "y".repeat(300),
                createdAt: 1000,
            })),
            cases: 0,
            cardChannelId: "44",
            cardId: null,
            handledBy: "9",
            createdAt: 1000,
        },
        "11",
        "text",
    ) as { content: string }
    assert.ok(content.length <= 2000)
    for (const part of ["6005", "Handled by <@9>", REPORT_EMOJI.handled]) assert.ok(content.includes(part), part)
})
