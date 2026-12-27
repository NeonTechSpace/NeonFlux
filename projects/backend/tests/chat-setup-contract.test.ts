import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import nodeTest, { type TestContext } from "node:test"
import { Permissions, type Client } from "@neontechspace/fluxerly/effect"
import { createTestBot, createTestWorld } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Layer, Logger, Redacted, type Scope } from "effect"
import { createBotOptions } from "../../bot/src/bot.ts"
import { createFeedStore } from "../../bot/src/feed-store.ts"
import { processFeedDelivery } from "../../bot/src/feed-worker.ts"
import { createPublishingStore } from "../../bot/src/publishing-store.ts"
import { followMissedRoleReactions } from "../../bot/src/role-reactions.ts"
import { createRolesStore } from "../../bot/src/roles-store.ts"
import { liveRoleReaction } from "../../bot/src/roles.ts"
import { internal } from "../convex/_generated/api.js"
import { adapterFixture } from "./adapter-fixture.ts"

// The whole bot in a simulated Fluxer server, against the real backend functions in memory. An empty server runs the setup steps the
// public docs print, so a step that stops working, or a page that prints one that never did, fails here
const test = (name: string, body: (t: TestContext) => Promise<void>) => void nodeTest(name, { timeout: 60000 }, body)

const convex = new URL("../convex/", import.meta.url)
const modules = Object.fromEntries(
    readdirSync(convex)
        .filter((file) => file.endsWith(".ts"))
        .map((file) => [`../convex/${file}`, () => import(new URL(file, convex).href)]),
)
const ids = {
    server: "1456074443980800001",
    owner: "1456074443980800010",
    moderator: "1456074443980800011",
    member: "1456074443980800012",
    outsider: "1456074443980800013",
}
const channels = {
    general: "1456074443980800100",
    welcome: "1456074443980800101",
    departures: "1456074443980800102",
    roles: "1456074443980800103",
    rules: "1456074443980800104",
    suggestions: "1456074443980800105",
    announcements: "1456074443980800106",
}
const roles = {
    Moderators: "1456074443980800200",
    Blue: "1456074443980800201",
    Green: "1456074443980800202",
    Arcade: "1456074443980800203",
    Member: "1456074443980800204",
}
const ORDINARY =
    Permissions.ViewChannel | Permissions.SendMessages | Permissions.ReadMessageHistory | Permissions.AddReactions
// What the invite asks for, without Administrator
const BOT =
    ORDINARY |
    Permissions.EmbedLinks |
    Permissions.ManageRoles |
    Permissions.ManageMessages |
    Permissions.KickMembers |
    Permissions.BanMembers |
    Permissions.ModerateMembers |
    Permissions.ManageChannels

// Before the time the simulated clock starts at
const joined_at = "2023-01-01T00:00:00.000Z"
type Persona = "owner" | "moderator" | "member" | "dm"
type Shown = { title: string; text: string }
/** The parts of an embed these tests read, which the simulated wire messages leave untyped */
type Embed = { title?: string; description?: string; fields?: { name: string; value: string }[] }
const embedOf = (message: { embeds?: readonly unknown[] } | undefined) => message?.embeds?.[0] as Embed | undefined

async function server(
    t: TestContext,
    body: (kit: Awaited<ReturnType<typeof kitOf>>) => Effect.Effect<void, unknown, Scope.Scope>,
) {
    // A verification link is cleaned up a day later, and that timer must not keep the test process open
    const { setTimeout } = globalThis
    t.mock.method(globalThis, "setTimeout", (callback: () => void, delay?: number) => {
        const timer = setTimeout(callback, delay)
        return (delay ?? 0) > 60000 ? timer.unref() : timer
    })
    const f = await adapterFixture(t, modules, { NEONFLUX_SERVER_ID: ids.server }, false)
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const world = createTestWorld({
                    guild: { id: ids.server, name: "Pixel Camp", owner_id: ids.owner },
                    botPermissions: BOT,
                    botPosition: 50,
                    personas: {
                        owner: { user: { id: ids.owner, username: "Sam" }, member: { joined_at } },
                        moderator: {
                            user: { id: ids.moderator, username: "Mara" },
                            member: { joined_at },
                            roles: [roles.Moderators],
                        },
                        member: { user: { id: ids.member, username: "Jo" }, member: { joined_at }, roles: [] },
                        // Never joined the server
                        dm: { user: { id: ids.outsider, username: "Kit" }, dm: true },
                    },
                    roles: [
                        { id: ids.server, name: "everyone", position: 0, permissions: String(ORDINARY) },
                        {
                            id: roles.Moderators,
                            name: "Moderators",
                            position: 30,
                            permissions: String(
                                Permissions.KickMembers | Permissions.BanMembers | Permissions.ModerateMembers,
                            ),
                        },
                        ...(["Blue", "Green", "Arcade", "Member"] as const).map((name, index) => ({
                            id: roles[name],
                            name,
                            position: 5 + index,
                            permissions: "0",
                        })),
                    ],
                    channels: Object.entries(channels).map(([name, id]) => ({ id, name, type: 0 })),
                    // Fluxer reports a role change as a member update, which keeps the bot's copy of the member current
                    syncGateway: true,
                })
                let signal = 0,
                    push: (version: number) => void = () => {}
                const bot = yield* createTestBot({
                    ...createBotOptions({
                        token: Redacted.make("synthetic-chat-setup-token"),
                        serverId: ids.server,
                        websiteUrl: "https://dashboard.example.test",
                        backend: {
                            ...f.config,
                            client: {
                                ...f.config.client,
                                subscribe: (_name: string, _args: unknown, onValue: (value: unknown) => void) => {
                                    push = (version) => onValue({ version })
                                    push(signal)
                                    return () => {}
                                },
                            },
                        },
                    }),
                    world,
                })
                yield* bot.ready()
                yield* body(kitOf(f, world, bot, () => push(++signal)))
                assert.deepEqual(bot.failures(), [])
            }),
        ).pipe(Effect.provide(Layer.succeed(Logger.CurrentLoggers, new Set()))) as Effect.Effect<void>,
    )
}

/** What a test says and reads. Names such as #roles and @Blue become the mentions Fluxer sends for them */
function kitOf(
    f: Awaited<ReturnType<typeof adapterFixture>>,
    world: ReturnType<typeof createTestWorld>,
    bot: Effect.Success<ReturnType<typeof createTestBot>>,
    pushWork: () => void,
) {
    const mentioned = (text: string) =>
        text
            .replace(/#([a-z-]+)/g, (all, name: string) =>
                Object.hasOwn(channels, name) ? `<#${channels[name as keyof typeof channels]}>` : all,
            )
            .replace(/@([A-Z][a-z]+)/g, (all, name: string) =>
                Object.hasOwn(roles, name) ? `<@&${roles[name as keyof typeof roles]}>` : all,
            )
            .replaceAll("@jo", `<@${ids.member}>`)
    const say = (content: string, persona: Persona = "owner", message: Record<string, unknown> = {}) =>
        Effect.gen(function* () {
            f.advance(1000)
            const replies = yield* bot.say(mentioned(content), {
                persona,
                timeoutMs: 15000,
                message: {
                    channel_id: channels.general,
                    timestamp: new Date(f.now()).toISOString(),
                    ...message,
                },
            })
            // What the command posted in another channel is not its answer
            const here = message.channel_id ?? channels.general
            return replies
                .filter((reply) => reply.channel_id === here)
                .map((reply): Shown => {
                    const embed = embedOf(reply)
                    return {
                        title: embed?.title ?? "",
                        text: [
                            reply.content,
                            embed?.description,
                            ...(embed?.fields ?? []).map((field) => `${field.name}: ${field.value}`),
                        ]
                            .filter(Boolean)
                            .join("\n"),
                    }
                })
        })
    const one = (content: string, persona?: Persona, message?: Record<string, unknown>) =>
        Effect.map(say(content, persona, message), (replies) => {
            assert.equal(replies.length, 1, `${content}: ${JSON.stringify(replies)}`)
            return replies[0]!
        })
    /** NeonFlux's messages in a channel, oldest first */
    const posted = (channel: keyof typeof channels) =>
        [...world.messages.values()].filter(
            (message) => message.channel_id === channels[channel] && message.author.id === world.botUser.id,
        )
    const memberNow = (userId: string) => [...world.members.values()].find((member) => member.user?.id === userId)!
    const heldRoles = (userId: string) => memberNow(userId).roles
    /** Jo's reaction, which carries the roles Jo holds at that moment, as Fluxer's event does */
    const react = (message: Parameters<typeof bot.react>[0], emoji: string, action: "add" | "remove" = "add") => {
        f.advance(1000)
        return bot.react(message, emoji, {
            persona: "member",
            action,
            member: memberNow(ids.member),
            timeoutMs: 15000,
        })
    }
    /** Jo reacts to the rules and passes the check behind the link the bot sends, which the website would record */
    const acceptRules = (message: Parameters<typeof bot.react>[0]) =>
        Effect.gen(function* () {
            yield* react(message, "✅")
            const link = [...world.messages.values()].findLast((sent) =>
                embedOf(sent)?.fields?.some((field) => /\/verify\?token=/.test(field.value)),
            )
            assert.ok(link, "The bot sends Jo a link")
            yield* Effect.promise(() =>
                f.backend.run(async (ctx) => {
                    const [row, ...others] = (await ctx.db.query("verificationLinks").collect()).filter(
                        (entry) => entry.status === "issued",
                    )
                    assert.ok(row && !others.length)
                    assert.equal(row.userId, ids.member)
                    await ctx.db.patch(row._id, {
                        status: "solved",
                        startedAt: f.now(),
                        solvedAt: f.now(),
                        solveExpiresAt: f.now() + 90000,
                    })
                }),
            )
            pushWork()
            // The bot's worker finishes a passed check on its own, some time after the signal
            while (!f.calls.some((call) => call.path === "/verification/delivery")) yield* Effect.sleep(10)
        })
    return { f, world, bot, say, one, posted, heldRoles, react, acceptRules, pushWork }
}

/** The commands in the numbered chat steps under a heading of a public docs page, in order */
function docSteps(page: string, heading: string) {
    const text = readFileSync(new URL(`../../site/content/docs/nightly/features/${page}.md`, import.meta.url), "utf8")
    const section = text.split(new RegExp(`^## ${heading}$`, "m"))[1]?.split(/^## /m)[0]
    assert.ok(section, `${page} has the section ${heading}`)
    // Where the dashboard has steps too, the ones for chat stand under their own heading
    const chat = (section.split(/^### In chat$/m)[1] ?? section).split(/^### /m)[0]!
    const steps = [...chat.matchAll(/^\d+\. .*$/gm)].flatMap(([line]) =>
        [...line.matchAll(/`(![^`]+)`/g)].map((match) => match[1]!),
    )
    assert.ok(steps.length, `${page} prints commands under ${heading}`)
    return steps
}

test("an empty server follows the public steps for greetings, role panels, rules and suggestions", async (t) => {
    await server(t, (kit) =>
        Effect.gen(function* () {
            const { say, one, posted, react, acceptRules, world, heldRoles } = kit
            for (const step of docSteps("welcome", "Set it up")) {
                const replies = yield* say(step)
                assert.ok(replies.length, step)
                const said = replies.map((reply) => `${reply.title} ${reply.text}`).join("\n")
                if (/ set /.test(step)) assert.match(said, /greeting is on/, step)
                assert.doesNotMatch(said, /could not|couldn't|not confirm|Check quoting/, `${step}: ${said}`)
            }
            const preview = yield* say("!welcome preview")
            assert.equal(preview.at(-1)!.text, `Hi <@${ids.owner}>, welcome to Pixel Camp`)

            // The one-step role panel, which posts, adds its reactions and gives a role
            const [post] = docSteps("roles", "Reaction role panels")
            const panel = yield* one(post!)
            assert.equal(panel.title, "Role panel pick-a-color is on")
            const [message] = posted("roles")
            assert.equal(message!.content, `Pick a color\n🔵 <@&${roles.Blue}>\n🟢 <@&${roles.Green}>`)
            yield* react(message!, "🔵")
            assert.deepEqual(heldRoles(ids.member), [roles.Blue])
            yield* react(message!, "🔵", "remove")
            yield* react(message!, "🟢")
            assert.deepEqual(heldRoles(ids.member), [roles.Green])

            // The step-by-step panel from a draft, which failed on a new server while publishing had a switch
            for (const step of docSteps("roles", "Change a panel")) {
                const reply = yield* one(step)
                assert.doesNotMatch(reply.text, /could not|couldn't|not allowed|can't/, `${step}: ${reply.text}`)
            }
            assert.equal(posted("roles").length, 2)
            assert.equal(embedOf(posted("roles")[1])?.title, "Pick your games")

            // Rules verification
            const rules = yield* one(docSteps("verification", "Set it up")[0]!)
            assert.equal(rules.title, "Rules verification is on")
            yield* acceptRules(posted("rules")[0]!)
            assert.ok(heldRoles(ids.member).includes(roles.Member))

            // Suggestions, then an idea without quotes
            for (const step of docSteps("suggestions", "Set it up")) yield* one(step)
            const ideas = yield* say("!suggest Don't close the café, add a movie night", "member", {
                channel_id: channels.suggestions,
            })
            assert.match(ideas.map((reply) => `${reply.title} ${reply.text}`).join("\n"), /#1/)
            const shown = yield* say("!suggest show 1", "member", { channel_id: channels.suggestions })
            assert.match(shown[0]!.text, /Don't close the café, add a movie night/)

            // A draft goes out without any switch
            for (const step of [
                "!publish create news",
                '!publish set news content "Release notes are out"',
                "!publish send news #announcements",
            ])
                yield* one(step)
            assert.equal(posted("announcements")[0]!.content, "Release notes are out")
            assert.match((yield* one("!publish module on")).text, /always on/)
            assert.ok(world.capabilityViolations().length === 0)
        }),
    )
})

test("the moderation words act, refuse and stay quiet by persona, and a reply names its author and links the case", async (t) => {
    await server(t, (kit) =>
        Effect.gen(function* () {
            const { f, say, one, world } = kit
            const cases = () =>
                Effect.promise(() => f.backend.run((ctx) => ctx.db.query("moderationCases").collect())).pipe(
                    Effect.map((rows) => rows.sort((a, b) => a.caseNo - b.caseNo)),
                )
            const quiet = (content: string, persona: Persona, message?: Record<string, unknown>) =>
                Effect.map(say(content, persona, message), (replies) => assert.deepEqual(replies, [], content))
            /** The fields of a reply to a message Jo sent */
            const inReply = (content: string) =>
                Effect.gen(function* () {
                    yield* quiet(content, "member")
                    const answered = [...world.messages.values()].findLast((message) => message.content === content)
                    assert.ok(answered, "The simulated server keeps the member's message")
                    return {
                        id: answered.id,
                        message: {
                            type: 19,
                            message_reference: { message_id: answered.id, channel_id: answered.channel_id, type: 0 },
                            referenced_message: answered,
                        },
                    }
                })

            // While manual moderation is off the words belong to whoever else answers them. Only an administrator hears about the switch, once
            assert.match(
                (yield* one("!ban @jo spam")).text,
                /`!ban` works once manual moderation is on.*`!mod module on`/,
            )
            yield* quiet("!warn @jo spam", "owner")
            yield* quiet("!ban @jo spam", "moderator")
            yield* quiet("!ban @jo spam", "member")
            assert.deepEqual(yield* cases(), [])

            for (const step of ["!mod module on", "!mod staff moderation @Moderators", "!mod staff cases @Moderators"])
                yield* one(step)
            assert.match(
                (yield* one("!warn @jo Posting invite links", "moderator")).text,
                new RegExp(`^Case #1: Warning of <@${ids.member}> succeeded`),
            )

            // A reply without a member acts on the author of the message and keeps the message with the case
            const spam = yield* inReply("Buy cheap things at my shop")
            const warned = yield* one("!warn spam", "moderator", spam.message)
            // Two facts beside the result stand below it, one a line
            assert.match(
                warned.text,
                new RegExp(`^Warning of <@${ids.member}> succeeded\nThe case links the message you replied to\n`),
            )
            const [, second] = yield* cases()
            assert.deepEqual(second!.message, { channelId: channels.general, messageId: spam.id })
            assert.equal(second!.reason, "spam")
            assert.match((yield* one("!case 2", "moderator")).text, /sent by DM/)
            const card = [...world.messages.values()].findLast(
                (message) => embedOf(message)?.title === "Case #2: Warning",
            )
            const link = embedOf(card)?.fields?.find((field) => field.name === "Message")?.value
            assert.ok(link?.includes(`/${ids.server}/${channels.general}/${spam.id}`), link)

            // The length may come first, and !mod mute is the same timeout
            for (const [command, message] of [
                ["!mute 1h @jo flooding", undefined],
                ["!mute 2h", spam.message],
                ["!mod mute @jo 3h", undefined],
            ] as const) {
                const reply = yield* one(command, "moderator", message)
                assert.match(reply.text, new RegExp(`Timeout of <@${ids.member}> for \\d hours? succeeded`), command)
            }
            assert.match((yield* one("!unmute @jo", "moderator")).text, /Timeout removal/)

            // A member is refused as by !mod, and a member's text that no word can read gets no answer
            const before = (yield* cases()).length
            const refused = (yield* one(`!mod ban <@${ids.moderator}> lol`, "member")).text
            assert.match(refused, /do not allow this action/)
            assert.equal((yield* one(`!ban <@${ids.moderator}> lol`, "member")).text, refused)
            yield* quiet("!ban hammer time", "member")
            yield* quiet("!warn", "member")
            assert.match((yield* one("!mute @jo", "moderator")).text, /^Use !mute @user 1h/)
            assert.match((yield* one("!ban @jo 7 days", "moderator")).text, /A ban length is a whole number/)

            // One hint for a typo, only for staff
            assert.match((yield* one("!wran @jo spam", "moderator")).text, /Did you mean !warn\?/)
            yield* quiet("!wran @jo spam", "member")

            // The server's own command keeps its name while it is on, and !mod still reaches the action
            for (const step of ['!custom create ban text "Our own ban command"', "!custom module on"]) yield* one(step)
            assert.equal((yield* one("!ban @jo spam", "moderator")).text, "Our own ban command")
            assert.equal((yield* cases()).length, before)
            yield* one("!custom delete ban")
            assert.match(
                (yield* one("!ban 7d spam", "moderator", spam.message)).text,
                new RegExp(`Ban of <@${ids.member}> for (?:7 days|1 week) succeeded`),
            )
            assert.equal((yield* cases()).at(-1)!.message!.messageId, spam.id)
            assert.ok(world.bans.has(ids.member) || [...world.bans.values()].some((ban) => ban.user.id === ids.member))
            assert.match((yield* one(`!unban ${ids.member} appeal accepted`, "moderator")).text, /Unban of/)

            // Someone outside the server cannot reach an action through a DM, while staff use the words there like !mod
            const inDm = { channel_id: world.dmChannel.id, guild_id: undefined }
            const cased = (yield* cases()).length
            for (const reply of yield* say(`!ban ${ids.moderator} spam`, "dm", inDm))
                assert.doesNotMatch(reply.text, /Case #/)
            assert.equal((yield* cases()).length, cased)

            // DEFCON says that it locks nothing, and staff words keep working at level 2
            const raised = (yield* one("!defcon set 2")).text
            assert.match(raised, /locks no channel.*`!lockdown on`/)
            assert.doesNotMatch(raised, /lockdown level/)
            assert.match((yield* one(`!warn <@${ids.moderator}> again`)).text, /^Case #\d+: Warning/)
            // The banned member left, which the answer says instead of asking for a second look
            assert.match((yield* one(`!warn ${ids.member} again`, "moderator")).text, /not in this server/)
            yield* quiet("!suggest Add a movie night", "member")
        }),
    )
})

test("sending a setup command again changes what it made, and nothing else is overwritten or posted twice", async (t) => {
    await server(t, (kit) =>
        Effect.gen(function* () {
            const { f, one, say, posted, acceptRules, heldRoles, world } = kit
            const templates = () =>
                Effect.promise(() => f.backend.run((ctx) => ctx.db.query("publishingDrafts").collect())).pipe(
                    Effect.map((rows) =>
                        Object.fromEntries(rows.map((row) => [`${row.kind} ${row.name}`, row.content.content])),
                    ),
                )
            // A template somebody wrote under the greeting's own name stays as it is
            yield* one("!publish template create welcome")
            yield* one('!publish template set welcome content "Written by hand"')
            yield* one("!welcome set #welcome Hi {user.name}\nRead <#1456074443980800104>")
            yield* one("!welcome set #welcome Hello {user.name}, it's good to see you")
            assert.deepEqual(yield* templates(), {
                "template welcome": "Written by hand",
                "template welcome-2": "Hello {user.name}, it's good to see you",
            })
            assert.match((yield* one("!welcome set Hi there")).text, /Name the channel.*!welcome set #channel/)
            assert.match(
                (yield* one("!welcome set #welcome Hi {member}")).text,
                /cannot fill in \{member\}.*\{user\.name\}/,
            )
            assert.match((yield* one("!welcome dm set Hi {channel.id}")).text, /cannot fill in \{channel\.id\}/)
            assert.match((yield* one("!welcome set #welcome Hi", "member")).text, /Only the server owner/)

            // New text goes into the posted rules and keeps everyone in. A new message is posted only on purpose, and asks everyone again
            yield* one('!verify set #rules @Member ✅ "Read the rules and react"')
            yield* acceptRules(posted("rules")[0]!)
            assert.deepEqual(heldRoles(ids.member), [roles.Member])
            assert.match(
                (yield* one('!verify set #rules @Member ✅ "Read the rules and react"')).text,
                /already on with that panel/,
            )
            assert.match(
                (yield* one("!verify set #rules @Member ✅ Be kind")).text,
                /have the new text.*stays verified/,
            )
            assert.deepEqual(
                posted("rules").map((message) => message.content),
                ["Be kind"],
            )
            assert.match(
                (yield* one("!verify set #announcements @Member ✅ Be kind")).text,
                /accept the rules again.*`!verify set confirm`/,
            )
            assert.equal(posted("announcements").length, 0)
            assert.match((yield* one("!verify status", "member")).text, /Rules accepted: Yes/)
            const moved = yield* one("!verify set confirm @Member #announcements ✅ Be kind,\nthen react to confirm")
            assert.equal(moved.title, "Rules verification is on")
            assert.match(moved.text, /Members accept the rules again/)
            assert.deepEqual(
                posted("announcements").map((message) => message.content),
                ["Be kind,\nthen react to confirm"],
            )
            assert.match((yield* one("!verify status", "member")).text, /Rules accepted: No/)

            // Two panels with the same text get a name each, and any number of roles may be picked without exclusive
            for (const name of ["pick-one", "pick-one-2"])
                assert.equal((yield* one('!roles post #roles "Pick one" 🔵 @Blue')).title, `Role panel ${name} is on`)
            // A role NeonFlux cannot give is refused before anything is saved or posted
            const refused = yield* one('!roles post #roles "Staff" 🔨 @Moderators')
            assert.match(refused.text, /permissions beyond an ordinary member's/)
            assert.match(
                (yield* one('!roles post #roles "Pick" 🔵 @Blue 🔵 @Green')).text,
                /each emoji and each role once/,
            )
            assert.match((yield* one('!roles post #roles "Pick a color"')).text, /each emoji and the role it gives/)
            assert.equal(posted("roles").length, 2)
            assert.doesNotMatch((yield* one("!roles list")).text, /staff/)
            assert.match((yield* one('!roles post #roles "Mine" 🔵 @Blue', "moderator")).text, /Only the server owner/)

            // The channel's own permissions are named, and the same command works once they are fixed
            const hidden = world.channels.get(channels.departures)!
            world.channels.set(channels.departures, {
                ...hidden,
                permission_overwrites: [
                    { id: world.botUser.id, type: 1, allow: "0", deny: String(Permissions.AddReactions) },
                ],
            })
            assert.match((yield* say('!roles post #departures "Later" 🔵 @Blue'))[0]!.text, /Grant Add reactions/)
            world.channels.set(channels.departures, { ...hidden, permission_overwrites: [] })
            assert.equal((yield* one('!roles post #departures "Later" 🔵 @Blue')).title, "Role panel later is on")
        }),
    )
})

test("a member opens a ticket with two clicks and plain messages, staff find it, and a channel deleted by hand frees the place", async (t) => {
    await server(t, (kit) =>
        Effect.gen(function* () {
            const { f, bot, world, say, one, posted, react } = kit
            const created = yield* one("!ticket category create help private none @Moderators")
            // Nothing opens yet, so the card names the command that is left
            assert.match(created.text, /`!ticket module on`/)
            yield* one("!ticket question help add What is the problem?")
            yield* one("!ticket module on")
            yield* one("!ticket panel help #rules")
            const [panel] = posted("rules")

            // A second click before the first answer goes on with the same request
            yield* react(panel!, "🎫")
            yield* react(panel!, "🎫")
            const questions = [...world.messages.values()].filter((message) =>
                JSON.stringify(message.embeds ?? []).includes("Question 1 of 1"),
            )
            assert.equal(questions.length, 2)
            const dm = { channel_id: questions[0]!.channel_id, guild_id: undefined }
            assert.match((yield* one("My role is gone", "member", dm)).title, /Ready to send/)
            // The member hears at once that it is on its way, and then where it is
            const [, opened] = yield* say("send", "member", dm)
            assert.ok(opened)
            const ticket = [...world.channels.values()].find((channel) => channel.name === "ticket-1")
            assert.ok(ticket && opened.text.includes(`<#${ticket.id}>`), opened.text)

            // The first message tells staff who needs help and with what
            const [first] = [...world.messages.values()].filter((message) => message.channel_id === ticket.id)
            for (const part of [`<@${ids.member}>`, "help", `<@&${roles.Moderators}>`, "!ticket intake 1"])
                assert.ok(
                    `${first!.content} ${JSON.stringify(first!.embeds)}`.includes(part),
                    JSON.stringify(first!.embeds),
                )
            assert.equal(first!.author.id, world.botUser.id)

            // Who opened it stays out of a channel everyone reads
            const abroad = yield* one("!ticket show 1", "moderator")
            assert.ok(!abroad.text.includes(ids.member) && !abroad.title, abroad.text)
            const inside = { channel_id: ticket.id }
            assert.match((yield* one("!ticket show", "moderator", inside)).text, new RegExp(`<@${ids.member}>`))
            const reply = yield* say("!ticket reply We are looking into it", "moderator", inside)
            assert.ok(reply.some(({ text }) => text.includes("We are looking into it")))

            // Someone deletes the channel in Fluxer
            const state = () =>
                Effect.promise(() =>
                    f.backend.run(async (ctx) => (await ctx.db.query("tickets").collect()).map((row) => row.state)),
                )
            assert.deepEqual(yield* state(), ["open"])
            world.channels.delete(ticket.id)
            yield* bot.emit("CHANNEL_DELETE", { ...ticket, guild_id: ids.server })
            yield* bot.idle()
            assert.deepEqual(yield* state(), ["retired"])
        }),
    )
})

test("staff let one more member into a private ticket, a close silences them too, a reopen lets them write again, and they can be taken out", async (t) => {
    await server(t, (kit) =>
        Effect.gen(function* () {
            const { f, bot, world, one, say } = kit
            // Without support roles the owner is the only staff, so the moderator is a member like any other here
            yield* one("!ticket category create help private none none")
            yield* one("!ticket module on")
            yield* say("!ticket open help", "member")
            const asked = [...world.messages.values()].find((message) =>
                JSON.stringify(message.embeds ?? []).includes("Reply `send`"),
            )!
            yield* say("send", "member", { channel_id: asked.channel_id, guild_id: undefined })
            const found = [...world.channels.values()].find((channel) => channel.name === "ticket-1")
            assert.ok(found)
            const inside = { channel_id: found.id },
                mara = `<@${ids.moderator}>`
            // What the channel gives Mara herself, by permission
            const may = (permission: bigint) => {
                const rows = world.channels.get(found.id)!.permission_overwrites as
                    readonly { id: string; allow: string }[] | undefined
                return (BigInt(rows?.find((row) => row.id === ids.moderator)?.allow ?? "0") & permission) !== 0n
            }
            const guests = () =>
                Effect.promise(() =>
                    f.backend.run(async (ctx) => (await ctx.db.query("tickets").collect())[0]!.guestIds ?? []),
                )

            assert.match((yield* one(`!ticket add ${mara}`, "member", inside)).text, /can't do that/)
            assert.deepEqual(yield* guests(), [])
            assert.match((yield* one(`!ticket add ${ids.outsider}`, "owner", inside)).text, /not in this server/)
            assert.match((yield* one(`!ticket add @jo`, "owner", inside)).text, /already in it/)

            // The notice in the ticket is what tells her about it
            const notice = yield* one(`!ticket add ${mara}`, "owner", inside)
            assert.ok(notice.text.startsWith(mara), notice.text)
            assert.ok(may(Permissions.ViewChannel) && may(Permissions.SendMessages))
            assert.match((yield* one("!ticket show", "owner", inside)).text, new RegExp(`Also in it: ${mara}`))
            // The channel still counts as private, so staff can answer in it and close it
            const reply = yield* say("!ticket reply We are on it", "owner", inside)
            assert.ok(reply.some(({ text }) => text.includes("We are on it")))

            assert.match((yield* one("!ticket close", "owner", inside)).text, /Ticket #1 closed/)
            assert.ok(may(Permissions.ViewChannel) && !may(Permissions.SendMessages))
            assert.match((yield* one(`!ticket add ${mara}`, "owner", inside)).text, /not open/)
            assert.match((yield* one("!ticket reopen", "owner", inside)).text, /Ticket #1 reopened$/)
            assert.ok(may(Permissions.SendMessages))

            assert.match((yield* one(`!ticket remove 1 ${mara}`, "owner")).text, /no longer in ticket #1/)
            assert.ok(!may(Permissions.ViewChannel) && !may(Permissions.SendMessages))
            assert.deepEqual(yield* guests(), [])
            assert.match((yield* one(`!ticket remove ${mara}`, "owner", inside)).text, /was not added/)
            assert.match((yield* one("!ticket close", "owner", inside)).text, /Ticket #1 closed/)
            yield* bot.idle()
        }),
    )
})

test("curly quotes, a new command while its feature is off and !setup words people use all work in chat", async (t) => {
    await server(t, (kit) =>
        Effect.gen(function* () {
            const { say, one } = kit
            const card = yield* one('!custom create hours text “We answer from 9 to 5, say "hello" first”')
            assert.match(card.text, /We answer from 9 to 5, say "hello" first/)
            assert.match(card.text, /`!custom module on`/)
            // The command exists, so a member gets no hint for another one
            assert.deepEqual(yield* say("!hours", "member"), [])
            yield* one("!custom module on")
            assert.match((yield* one("!hours", "member")).text, /say "hello" first/)
            // Quotes inside straight ones stay as typed
            assert.match((yield* one('!custom create quote text "He said “hi” to us"')).text, /He said “hi” to us/)
            for (const [word, title] of [
                ["automod", "Moderation"],
                ["birthdays", "Birthdays and anniversaries"],
                ["goodbye", "Welcome and goodbye"],
                ["bluesky", "Bluesky and X feeds"],
            ])
                assert.equal((yield* one(`!setup ${word}`)).title, title)
        }),
    )
})

test("a check settles a ban whose answer was lost, and an appeal reaches staff, its reviewer and the banned member", async (t) => {
    await server(t, (kit) =>
        Effect.gen(function* () {
            const { f, say, one, posted, world, bot } = kit
            const outcomes = () =>
                Effect.promise(() =>
                    f.backend.run(async (ctx) =>
                        (await ctx.db.query("moderationCases").collect())
                            .sort((a, b) => a.caseNo - b.caseNo)
                            .map((row) => row.outcome),
                    ),
                )
            for (const step of ["!mod module On", "!logs channel #announcements", "!appeal module On"]) yield* one(step)

            // Fluxer never applied this ban, and the person was never in the server
            const lost = bot.rest.respond("PUT /guilds/:id/bans/:id", { status: 500 })
            assert.match((yield* one(`!ban ${ids.outsider} spam`)).text, /not confirmed yet/)
            lost.remove()
            assert.match((yield* one("!mod recover 1")).text, /checked/)
            assert.deepEqual(yield* outcomes(), ["failed"])

            // This one did go through, and the bot stopped before it could write that down
            yield* one(`!ban ${ids.outsider} spam`)
            yield* Effect.promise(() =>
                f.backend.run(async (ctx) => {
                    const [row] = (await ctx.db.query("moderationCases").collect()).filter(
                        (entry) => entry.caseNo === 2,
                    )
                    await ctx.db.patch(row!._id, { outcome: "uncertain" })
                    await ctx.db.patch(row!.recoveryId!, { status: "uncertain" })
                }),
            )
            yield* one("!mod recover 2")
            assert.deepEqual(yield* outcomes(), ["failed", "succeeded"])

            // A clear no is a failure and nothing to check
            const refused = bot.rest.respond("DELETE /guilds/:id/members/:id", {
                status: 403,
                body: { code: "MISSING_PERMISSIONS", message: "Synthetic refusal" },
            })
            const kicked = (yield* one("!kick @jo spam")).text
            assert.match(kicked, /failed/)
            assert.doesNotMatch(kicked, /recover/)
            refused.remove()

            // Kit answers in the DM the ban notice came in
            const dm = [...world.dmChannels.values()].find(({ recipients }) => recipients[0]?.id === ids.outsider)!
            yield* say("!appeal submit 2 I was hacked", "dm", { channel_id: dm.id, guild_id: undefined })
            const announced = posted("announcements").map((message) => JSON.stringify(message.embeds))
            assert.ok(announced.some((card) => card.includes("New appeal #1")))
            assert.ok(!announced.some((card) => card.includes("I was hacked")))
            assert.match((yield* one("!appeal approve 1 Account is safe again")).text, /told by DM/)
            const cards = [...world.messages.values()].map((message) => ({
                channel: message.channel_id,
                text: JSON.stringify(message.embeds ?? []),
            }))
            assert.ok(
                cards.some((card) => card.channel === dm.id && /Your appeal #1.*Account is safe again/.test(card.text)),
            )
            assert.ok(cards.some((card) => card.text.includes(`!mod unban ${ids.outsider} case 2`)))
        }),
    )
})

test("a burst of spam is one case, every message goes and Fluxer is asked for nothing but the deletions", async (t) => {
    await server(t, (kit) =>
        Effect.gen(function* () {
            const { f, say, one, world, bot } = kit
            for (const step of ["!automod create flood spam delete", "!automod module on", "!automod mode Enforce"])
                yield* one(step)
            const send = (count: number) =>
                Effect.forEach(
                    Array.from({ length: count }, (_, index) => `buy now ${index}`),
                    (content) => say(content, "member"),
                    { discard: true },
                )
            yield* send(8)
            const reads = () => bot.requests().filter((request) => request.method === "GET").length
            const before = reads()
            yield* send(4)
            assert.equal(reads(), before)
            const left = [...world.messages.values()].filter((message) => message.author.id === ids.member)
            assert.equal(left.length, 7)
            const cases = yield* Effect.promise(() => f.backend.run((ctx) => ctx.db.query("moderationCases").collect()))
            assert.deepEqual(
                cases.map((row) => [row.action, row.outcome, row.caught]),
                [["delete", "succeeded", 5]],
            )
        }),
    )
})

test("commands that name two members or a channel second do what was meant or nothing, and DEFCON 1 says why it stops one", async (t) => {
    await server(t, (kit) =>
        Effect.gen(function* () {
            const { f, one, world } = kit
            const cases = () => Effect.promise(() => f.backend.run((ctx) => ctx.db.query("moderationCases").collect()))
            yield* one("!mod module on")
            for (const command of ["kick", "warn", "ban", "mute", "ban 7d", "mute 1h"])
                assert.match((yield* one(`!${command} @jo <@${ids.moderator}>`)).text, /one member/, command)
            assert.deepEqual(yield* cases(), [])

            yield* one("!slowmode 10s #welcome")
            assert.equal((yield* cases())[0]!.channelId, channels.welcome)
            assert.match((yield* one("!lock raid #welcome")).text, new RegExp(`<#${channels.welcome}>`))
            assert.equal((yield* cases()).length, 1)

            // Opened by hand in Fluxer, a locked channel can still be unlocked and locked again
            const channel = () => world.channels.get(channels.welcome)!
            const everyone = () =>
                (
                    channel().permission_overwrites as
                        readonly { readonly id: string; readonly allow: string; readonly deny: string }[] | undefined
                )?.find((item) => item.id === ids.server)
            const open = String(Permissions.SendMessages)
            yield* one("!lock #welcome")
            assert.notEqual(BigInt(everyone()!.deny) & Permissions.SendMessages, 0n)
            world.channels.set(channels.welcome, {
                ...channel(),
                permission_overwrites: [{ id: ids.server, type: 0, allow: open, deny: "0" }],
            } as never)
            assert.match((yield* one("!lock #welcome")).text, /succeeded/)
            world.channels.set(channels.welcome, {
                ...channel(),
                permission_overwrites: [{ id: ids.server, type: 0, allow: open, deny: "0" }],
            } as never)
            assert.match((yield* one("!unlock #welcome")).text, /succeeded/)
            assert.equal(everyone()!.allow, open)

            yield* one("!defcon set 1")
            const count = (yield* cases()).length
            assert.match((yield* one("!ban @jo spam")).text, /`!defcon set 3`/)
            assert.equal((yield* cases()).length, count)
            assert.match((yield* one("!lock #general")).text, /succeeded/)
            // NeonFlux may not change the server here, and the reply names the permission
            yield* one("!defcon set 3")
            assert.match((yield* one("!lockdown invites on")).text, /Manage community/)
        }),
    )
})

test("a followed game store mentions its role, moves with its channel, closes ended offers and gives up on a deleted card", async (t) => {
    await server(t, (kit) =>
        Effect.gen(function* () {
            const { f, bot, world, one, posted } = kit,
                end = f.now() + 3 * 3600000
            const offer = (slug: string) => ({
                title: `Game ${slug}`,
                status: "ACTIVE",
                id: slug,
                productSlug: slug,
                categories: [{ path: "games" }, { path: "freegames" }],
                price: { totalPrice: { originalPrice: 1299, discountPrice: 0 } },
                promotions: {
                    promotionalOffers: [
                        {
                            promotionalOffers: [
                                {
                                    discountSetting: { discountPercentage: 0 },
                                    startDate: new Date(f.now() - 3600000).toISOString(),
                                    endDate: new Date(end).toISOString(),
                                },
                            ],
                        },
                    ],
                },
            })
            const elements = [offer("first"), offer("second")]
            // The store answers every read of the backend. The test bot takes the global fetch away, so it cannot be mocked
            globalThis.fetch = async () => Response.json({ data: { Catalog: { searchStore: { elements } } } })
            const deliveries = () =>
                Effect.promise(() => f.backend.run((ctx) => ctx.db.query("feedDeliveries").collect()))
            // The bot's worker for due posts, run at once instead of at its next pass
            const store = createFeedStore(f.config),
                publishing = createPublishingStore(f.config)
            const due = Effect.gen(function* () {
                const listed = yield* store.work({ serverId: ids.server, operation: { type: "list" } })
                assert.equal(listed.type, "deliveries")
                for (const delivery of "deliveries" in listed ? listed.deliveries : [])
                    yield* processFeedDelivery(store, publishing, ids.server, bot.client as Client, delivery)
            })
            const cards = (channel: Parameters<typeof posted>[0]) =>
                posted(channel).filter((message) => embedOf(message)?.title?.startsWith("Game"))

            assert.match((yield* one("!feed add epic DE #welcome @Arcade")).text, new RegExp(roles.Arcade))
            // The store is read in the background right after the follow
            for (let round = 0; (yield* deliveries()).length < 2; round++) {
                assert.ok(round < 300, "The store was read")
                yield* Effect.sleep(10)
            }
            yield* due
            assert.equal(cards("welcome").length, 2)
            // The card notifies the role it names and nobody else
            const sends = bot
                .requests()
                .filter((call) => call.method === "POST" && call.path === `/channels/${channels.welcome}/messages`)
                .map(
                    (call) =>
                        call.body as { content: string; allowed_mentions?: { roles?: string[]; users?: string[] } },
                )
            assert.deepEqual(
                sends.map((body) => [body.content, body.allowed_mentions?.roles]),
                Array(2).fill([`<@&${roles.Arcade}>`, [roles.Arcade]]),
            )
            // Another country is refused with what to do, not as a change on the website
            assert.match((yield* one("!feed add epic US #welcome")).text, /Remove that follow first/)

            // The same store in another channel shows the offers that run now there too, and keeps the role
            yield* one("!feed add epic DE #announcements")
            yield* due
            assert.equal(cards("announcements").length, 2)
            assert.ok(cards("announcements").every((message) => message.content === `<@&${roles.Arcade}>`))

            // Staff delete one card, then both offers end
            const [kept, deleted] = cards("announcements")
            world.messages.delete([...world.messages].find(([, message]) => message.id === deleted!.id)![0])
            f.advance(end - f.now() + 1000)
            for (const row of yield* deliveries())
                yield* Effect.promise(() =>
                    f.backend.mutation(internal.feedPolling.fanOut, {
                        provider: row.provider,
                        accountId: row.accountId,
                        itemId: row.itemId,
                        afterServerId: "",
                    }),
                )
            yield* due
            assert.deepEqual((yield* deliveries()).map((row) => row.state).sort(), ["sent", "skipped"])
            const closed = [...world.messages.values()].find((message) => message.id === kept!.id)!
            assert.match(embedOf(closed)!.description!, /ended/)
            // A day later nothing about them is due
            f.advance(86400000)
            assert.deepEqual(yield* store.work({ serverId: ids.server, operation: { type: "list" } }), {
                type: "deliveries",
                deliveries: [],
            })
        }),
    )
})

/** Waits for the bot's workers, which act some time after a signal */
const settled = (what: string, done: () => boolean) =>
    Effect.gen(function* () {
        for (let round = 0; !done(); round++) {
            if (round === 800) assert.fail(`${what} did not happen`)
            yield* Effect.sleep(10)
        }
    })

test("a role panel keeps working through a waiting change and a cleared message, names who got what, and goes with its message", async (t) => {
    await server(t, (kit) =>
        Effect.gen(function* () {
            const { bot, world, say, one, posted, heldRoles, react } = kit
            yield* one('!roles post #roles "Pick a color" 🔵 @Blue 🟢 @Green')
            const [message] = posted("roles"),
                own = () =>
                    world
                        .reactions(message!.id)
                        .filter((reaction) => reaction.byBot)
                        .map((reaction) => reaction.emoji)
            yield* react(message!, "🔵")
            assert.deepEqual(heldRoles(ids.member), [roles.Blue])

            // One choice waits for a new message, so the posted one still gives any number of roles
            assert.match((yield* one("!roles mode pick-a-color exclusive")).text, /works as before until then/)
            yield* react(message!, "🟢")
            assert.deepEqual([...heldRoles(ids.member)].sort(), [roles.Blue, roles.Green])

            // Someone clears every reaction. The bot's come back, and everyone keeps their roles, also when they pick again
            world.clearReactions(message!.id)
            yield* bot.emit("MESSAGE_REACTION_REMOVE_ALL", {
                guild_id: ids.server,
                channel_id: channels.roles,
                message_id: message!.id,
            })
            yield* bot.idle()
            assert.deepEqual(own().sort(), ["🔵", "🟢"].sort())
            yield* react(message!, "🟢")
            yield* react(message!, "🟢", "remove")
            assert.deepEqual(heldRoles(ids.member), [roles.Blue])

            const history = yield* one("!roles history pick-a-color")
            assert.deepEqual(
                history.text
                    .split("\n")
                    .filter((line) => line.startsWith("<@"))
                    .map((line) => line.replace(/, <t:.*$/, "")),
                [
                    `<@${ids.member}> lost <@&${roles.Green}>`,
                    `<@${ids.member}> got <@&${roles.Green}>`,
                    `<@${ids.member}> got <@&${roles.Blue}>`,
                ],
            )

            // A mistyped name says so, and a taken one names the next step
            assert.match((yield* one("!roles show pick-a-colour")).text, /no role panel named pick-a-colour/)
            assert.match((yield* one("!roles choose colors 🔵", "member")).text, /pick-a-color/)
            assert.match((yield* one("!roles create pick-a-color toggle")).text, /already exists/)

            const replies = yield* say("!roles delete pick-a-color")
            assert.match(replies.at(-1)!.text, /^Deleted/)
            assert.deepEqual(heldRoles(ids.member), [])
            assert.deepEqual(posted("roles"), [])
        }),
    )
})

test("names for panels without Latin letters, and a panel prepared by hand that a post never takes over", async (t) => {
    await server(t, (kit) =>
        Effect.gen(function* () {
            const { one } = kit
            for (const [command, name] of [
                ['!roles post #roles "Выбери цвет" 🔵 @Blue', "roles"],
                ['!roles post #roles "色を選んでください" 🟢 @Green', "roles-2"],
            ] as const)
                assert.equal((yield* one(command)).title, `Role panel ${name} is on`)
            yield* one("!roles create games toggle")
            yield* one("!roles map games 🎲 @Green")
            assert.equal((yield* one('!roles post #roles "Games" 🎮 @Arcade')).title, "Role panel games-2 is on")
            assert.match((yield* one("!roles show games")).text, /🎲/)
        }),
    )
})

test("a member with closed direct messages reads under the rules what to do, for a moment", async (t) => {
    await server(t, (kit) =>
        Effect.gen(function* () {
            const { bot, world, one, posted, react } = kit
            for (const step of [
                "!publish create rules",
                '!publish set rules content "Read the rules"',
                "!verify configure @Member ✅",
                "!verify publish #rules rules",
            ])
                yield* one(step)
            const [rules] = posted("rules")
            assert.deepEqual(
                world.reactions(rules!.id).map((reaction) => [reaction.emoji, reaction.byBot]),
                [["✅", true]],
            )
            assert.match((yield* one("!verify on")).text, /^Rules verification is on$/)
            bot.rest.respond("POST /users/@me/channels", {
                status: 403,
                body: { code: "CANNOT_SEND_MESSAGES_TO_USER", message: "Cannot send messages to this user" },
            })
            yield* react(rules!, "✅")
            const [, note] = posted("rules")
            assert.match(note!.content!, new RegExp(`^<@${ids.member}> .*[Dd]irect messages`))
        }),
    )
})

test("a reaction made while the bot was away gets its role later, and a role staff took back stays away", async (t) => {
    await server(t, (kit) =>
        Effect.gen(function* () {
            const { f, bot, world, say, one, posted, heldRoles, react } = kit
            yield* one('!roles post #roles "Pick a color" 🔵 @Blue 🟢 @Green')
            const [message] = posted("roles"),
                store = createRolesStore(f.config),
                client = bot.client as Client
            const look = followMissedRoleReactions(store, ids.server, client, (target, userId) =>
                liveRoleReaction(store, ids.server, client, target, userId, undefined, undefined, true),
            ).pipe(Effect.andThen(bot.idle()))
            yield* react(message!, "🔵")
            // No event tells the bot of these
            world.recordReaction(message!.id, "🟢", ids.member, "add")
            world.recordReaction(message!.id, "🟢", ids.moderator, "add")
            yield* look
            assert.deepEqual([...heldRoles(ids.member)].sort(), [roles.Blue, roles.Green])
            assert.ok(heldRoles(ids.moderator).includes(roles.Green))

            const taken = yield* say("!roles withdraw pick-a-color @jo")
            yield* settled(`Taking the roles back (${JSON.stringify(taken)})`, () => !heldRoles(ids.member).length)
            yield* look
            assert.deepEqual(heldRoles(ids.member), [])
        }),
    )
})

test("a member who comes back while DEFCON is raised gets the temporary role again once it ends", async (t) => {
    await server(t, (kit) =>
        Effect.gen(function* () {
            const { f, bot, world, one, heldRoles, pushWork } = kit
            assert.match((yield* one("!temprole add @jo @Arcade 7d")).text, /^Gave/)
            const [key, before] = [...world.members].find(([, member]) => member.user?.id === ids.member)!
            world.members.delete(key)
            yield* bot.emit("GUILD_MEMBER_REMOVE", { guild_id: ids.server, user: before.user! })
            yield* one("!defcon set 2")
            const back = { ...before, roles: [], joined_at: new Date(f.now()).toISOString() }
            world.members.set(key, back)
            yield* bot.emit("GUILD_MEMBER_ADD", { ...back, guild_id: ids.server })
            yield* bot.idle()
            assert.deepEqual(heldRoles(ids.member), [])
            yield* one("!defcon set 3")
            f.advance(600000)
            pushWork()
            yield* settled("The temporary role", () => heldRoles(ids.member).includes(roles.Arcade))
        }),
    )
})

test("a member held by DEFCON gets the autoroles once it ends, and a catch-up gives them to everyone who lacks them", async (t) => {
    await server(t, (kit) =>
        Effect.gen(function* () {
            const { f, bot, world, say, one, heldRoles, pushWork } = kit
            assert.match((yield* one("!autorole on")).text, /no role to give yet.*!autorole add/)
            assert.match((yield* one("!autorole add @Blue @Green")).text, new RegExp(`${roles.Blue}.*${roles.Green}`))
            yield* one("!defcon set 2")

            // Kit joins while DEFCON is raised
            const joinedAt = new Date(f.now()).toISOString(),
                newcomer = {
                    ...world.fixtures.member({ user: world.users.get(ids.outsider)!, roles: [] }),
                    joined_at: joinedAt,
                    communication_disabled_until: null,
                }
            const [key] = [...world.members].find(([, member]) => member.user?.id === ids.member)!
            world.members.set(key.replace(ids.member, ids.outsider), newcomer)
            yield* bot.emit("GUILD_MEMBER_ADD", { ...newcomer, guild_id: ids.server })
            yield* bot.idle()
            assert.deepEqual(heldRoles(ids.outsider), [])

            yield* one("!defcon set 3")
            // The dispatcher keeps a few seconds between two looks
            f.advance(5000)
            pushWork()
            yield* settled("Autorole after DEFCON", () => heldRoles(ids.outsider).length === 2)
            assert.deepEqual(heldRoles(ids.member), [])

            // Everyone else was there before autorole was on
            yield* one("!autorole remove @Blue")
            const waits = () => Effect.promise(() => f.backend.run((ctx) => ctx.db.query("autoroleWaits").collect())),
                lacking = [...world.members.values()].filter(
                    (member) => !member.user?.bot && !member.roles.includes(roles.Green),
                ).length
            const found = (yield* say("!autorole catchup")).at(-1)!.text
            assert.ok(found.startsWith(`${lacking} members get the autoroles`), found)
            assert.equal((yield* waits()).length, lacking)
            f.advance(5000)
            pushWork()
            yield* settled("The catch-up", () => heldRoles(ids.owner).includes(roles.Green))
            assert.match((yield* one("!autorole catchup stop")).text, /^Stopped/)
            assert.deepEqual(yield* waits(), [])
            assert.match((yield* one("!autorole catchup status")).text, /^Nobody is waiting/)
        }),
    )
})

test("a repeating event takes answers, moves its card to the next date, comes back after a deletion and says that it was cancelled", async (t) => {
    await server(t, (kit) =>
        Effect.gen(function* () {
            const { f, bot, world, one, posted, react, pushWork } = kit
            const HOUR = 3600000,
                first = Math.ceil((f.now() + 2 * HOUR) / HOUR) * HOUR
            for (const step of [
                "!event module on",
                '!event create raid #announcements "Raid night"',
                `!event time raid ${new Date(first).toISOString().slice(0, 16)} UTC 60`,
                "!event repeat raid daily 1 5",
                "!event capacity raid 1",
                "!event reminders raid 60",
                "!event publish raid",
            ])
                assert.doesNotMatch((yield* one(step)).text, /could not|not valid|refused/, step)
            // The reminder has the same title, and a line that mentions who is going
            const card = () =>
                    posted("announcements").findLast(
                        (message) => embedOf(message)?.title === "Raid night" && !message.content,
                    )!,
                field = (name: string) => embedOf(card())?.fields?.find((entry) => entry.name === name)?.value,
                reactors = () =>
                    world
                        .reactions(card().id)
                        .map(({ emoji, userIds }) => [emoji, userIds.filter((id) => id !== world.botUser.id)] as const),
                bare = [
                    ["✅", []],
                    ["❔", []],
                    ["❌", []],
                ],
                told = (userId: string, text: RegExp) =>
                    [...world.messages.values()].some(
                        (message) =>
                            text.test(`${embedOf(message)?.title}\n${embedOf(message)?.description}`) &&
                            [...world.dmChannels.values()].some(
                                (dm) =>
                                    dm.id === message.channel_id &&
                                    dm.recipients?.some((recipient: { id: string }) => recipient.id === userId),
                            ),
                    )
            assert.ok(field("Next date")!.includes(`<t:${first / 1000}:f>`))
            assert.deepEqual(reactors(), bare)

            // One seat: Jo takes it and Mara waits, until Jo takes the answer back
            yield* react(card(), "✅")
            const mara = [...world.members.values()].find((member) => member.user?.id === ids.moderator)!
            f.advance(1000)
            yield* bot.react(card(), "✅", { persona: "moderator", action: "add", member: mara, timeoutMs: 15000 })
            assert.ok(told(ids.moderator, /^You are on the waiting list\n\*\*Raid night\*\*/))
            yield* react(card(), "✅", "remove")
            pushWork()
            yield* settled("Mara's seat", () => told(ids.moderator, /^You have a seat\n.*\*\*Raid night\*\*/))

            // A moderator clears the card. The emojis come back, and Mara keeps the seat
            world.clearReactions(card().id)
            yield* bot.emit("MESSAGE_REACTION_REMOVE_ALL", {
                guild_id: ids.server,
                channel_id: channels.announcements,
                message_id: card().id,
            })
            yield* bot.idle()
            assert.deepEqual(reactors(), bare)

            // An hour before, the reminder mentions Mara, who is going
            f.advance(first - HOUR - f.now())
            pushWork()
            yield* settled("The reminder", () =>
                posted("announcements").some((message) => message.content === `<@${ids.moderator}>`),
            )
            assert.deepEqual(
                bot
                    .requests()
                    .map((request) => request.body as { content?: string; allowed_mentions?: { users?: string[] } })
                    .findLast((body) => body?.content === `<@${ids.moderator}>`)?.allowed_mentions?.users,
                [ids.moderator],
            )

            // The date starts, and the reactions for it go with it
            yield* react(card(), "❔")
            f.advance(first - f.now())
            pushWork()
            yield* settled("The next date", () => field("Next date")!.includes(`<t:${first / 1000 + 86400}:f>`))
            yield* settled("The bot's emojis", () => reactors().length === 3)
            assert.deepEqual(reactors(), bare)
            yield* react(card(), "✅")
            assert.match((yield* one("!event dates raid")).text, /#2\*\* .*1 going/)

            // While DEFCON is raised an answer is taken back, and Jo reads why under the card
            yield* one("!defcon set 2")
            f.advance(1000)
            yield* react(card(), "❌")
            assert.ok(posted("announcements").at(-1)!.content!.startsWith(`<@${ids.member}> `))
            assert.deepEqual(reactors().find(([emoji]) => emoji === "❌")?.[1], [])
            yield* one("!defcon set 3")

            // The card stands, so it is not posted twice. Once it was deleted, the same command posts it again, and Jo is still going
            const old = card()
            assert.match((yield* one("!event publish raid")).text, new RegExp(`still in .*${old.id}`))
            world.messages.delete([...world.messages].find(([, message]) => message.id === old.id)![0])
            assert.match((yield* one('!event title raid "Raid night"')).text, /was deleted.*!event publish raid/)
            assert.match((yield* one("!event publish raid")).text, /^The card of event raid/)
            assert.notEqual(card().id, old.id)
            assert.deepEqual(reactors(), bare)
            assert.match((yield* one("!event dates raid")).text, /#2\*\* .*1 going/)

            yield* one("!event cancel raid")
            pushWork()
            yield* settled("The cancelled card", () => field("Cancelled") !== undefined)
            assert.equal(field("RSVP"), undefined)
            yield* settled("Jo's message", () => told(ids.member, /^Event cancelled\n\*\*Raid night\*\*/))
        }),
    )
})

test("roles that a member clicks in a row on the website all arrive together, and the website ends with all of them", async (t) => {
    await server(t, (kit) =>
        Effect.gen(function* () {
            const { f, one, heldRoles, pushWork } = kit
            for (const step of [
                "!rolepicker menu add games multi",
                "!rolepicker menu role add games @Blue @Green @Arcade",
                "!rolepicker menu add rank single",
                "!rolepicker menu role add rank @Member",
                "!rolepicker on",
            ])
                yield* one(step)
            const sessionId = yield* Effect.promise(() =>
                f.backend.run((ctx) =>
                    ctx.db.insert("dashboardSessions", {
                        tokenHash: "a".repeat(64),
                        accessToken: "synthetic-provider-token",
                        userId: ids.member,
                        userName: "Jo",
                        servers: [],
                        memberServers: [{ id: ids.server, name: "Pixel Camp" }],
                        expiresAt: f.now() + 300000,
                        lifetimeAt: f.now() + 28800000,
                    }),
                ),
            )
            let requestNo = 0
            const pick = (picks: readonly (readonly ["claim" | "drop", string, string])[]) =>
                Effect.gen(function* () {
                    const jobs = yield* Effect.promise(() =>
                        f.backend.run((ctx) =>
                            Promise.all(
                                picks.map(([type, menu, roleId]) =>
                                    ctx.db.insert("dashboardConfigurationJobs", {
                                        serverId: ids.server,
                                        family: "member",
                                        actorId: ids.member,
                                        sessionId,
                                        requestId: `00000000-0000-4000-8000-${String(++requestNo).padStart(12, "0")}`,
                                        expectedConfigRevision: 0,
                                        operation: { type, menu, roleId },
                                        state: "queued",
                                        createdAt: f.now(),
                                        expiresAt: f.now() + 120000,
                                        cleanupAt: f.now() + 86400000,
                                    }),
                                ),
                            ),
                        ),
                    )
                    pushWork()
                    for (;;) {
                        const rows = yield* Effect.promise(() =>
                            f.backend.run((ctx) => Promise.all(jobs.map((id) => ctx.db.get(id)))),
                        )
                        if (rows.every((row) => row!.state !== "queued")) {
                            assert.deepEqual(
                                rows.map((row) => [row!.state, "error" in row! ? row.error : undefined]),
                                rows.map(() => ["applied", undefined]),
                            )
                            return
                        }
                        yield* Effect.sleep(5)
                    }
                })
            const shown = Effect.promise(async () => {
                const [row] = await f.backend.run((ctx) => ctx.db.query("rolePickerSnapshots").collect())
                return row!.roleIds.toSorted()
            })
            const all = [roles.Blue, roles.Green, roles.Arcade, roles.Member].toSorted()
            yield* pick([
                ["claim", "games", roles.Blue],
                ["claim", "games", roles.Green],
                ["claim", "games", roles.Arcade],
                ["claim", "rank", roles.Member],
            ])
            assert.deepEqual(heldRoles(ids.member).toSorted(), all)
            assert.deepEqual(yield* shown, all)
            // They run side by side, so the first change is not finished before the last one starts
            const steps = f.calls.map((call) => call.path).filter((path) => path.startsWith("/rolepicker/"))
            assert.ok(steps.lastIndexOf("/rolepicker/start") < steps.indexOf("/rolepicker/complete"))
            // Changing your mind goes in order for each role
            yield* pick([
                ["drop", "games", roles.Green],
                ["claim", "games", roles.Green],
                ["drop", "games", roles.Arcade],
            ])
            const rest = all.filter((id) => id !== roles.Arcade)
            assert.deepEqual(heldRoles(ids.member).toSorted(), rest)
            assert.deepEqual(yield* shown, rest)
        }),
    )
})
