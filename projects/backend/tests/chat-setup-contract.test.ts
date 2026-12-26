import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import nodeTest, { type TestContext } from "node:test"
import { Permissions } from "@neontechspace/fluxerly/effect"
import { createTestBot, createTestWorld } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Layer, Logger, Redacted, type Scope } from "effect"
import { createBotOptions } from "../../bot/src/bot.ts"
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
            const link = [...world.messages.values()].findLast((sent) => /\/verify\?token=/.test(sent.content ?? ""))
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
    return { f, world, bot, say, one, posted, heldRoles, react, acceptRules }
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
            assert.match(warned.text, new RegExp(`^Case #2: Warning of <@${ids.member}> succeeded`))
            assert.match(warned.text, /The case links the message you replied to/)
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

            // Members accept the exact rules they saw, so a panel is replaced only on purpose, and they accept again on the new message
            yield* one('!verify set #rules @Member ✅ "Read the rules and react"')
            yield* acceptRules(posted("rules")[0]!)
            assert.deepEqual(heldRoles(ids.member), [roles.Member])
            assert.match(
                (yield* one('!verify set #rules @Member ✅ "Read the rules and react"')).text,
                /already on with that panel/,
            )
            assert.match(
                (yield* one("!verify set #rules @Member ✅ Be kind")).text,
                /accept the rules again.*`confirm`/,
            )
            assert.equal(posted("rules").length, 1)
            assert.match((yield* one("!verify status", "member")).text, /Rules accepted: Yes/)
            const moved = yield* one("!verify set @Member #announcements ✅ Be kind,\nthen react confirm")
            assert.equal(moved.title, "Rules verification is on")
            assert.match(moved.text, /Members accept the rules again/)
            assert.deepEqual(
                posted("announcements").map((message) => message.content),
                ["Be kind,\nthen react"],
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
