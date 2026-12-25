import assert from "node:assert/strict"
import test from "node:test"
import { LINK_HOST_DEFAULTS, type LinkHosts, type LinkPreviewSettings } from "@neonflux/contracts/link-previews"
import { MessageFlags, Permissions, type Client } from "@neontechspace/fluxerly/effect"
import { createTestBot, createTestWorld } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Redacted } from "effect"
import { TestClock } from "effect/testing"
import { createBotOptions, type BotStores } from "../src/bot.ts"
import { parsePreviewsCommand } from "../src/links-command.ts"
import { LinkPreviewStoreError, type LinkPreviewStore } from "../src/links-store.ts"
import { linkPreviewWaitMs } from "../src/links-worker.ts"
import { reloadServerRuntime } from "../src/runtime-reload.ts"
import { findSocialLinks, previewUrl, socialLink } from "../src/social-links.ts"
import { ownCommands } from "./own-commands-fixture.ts"

const token = Redacted.make("synthetic-links-test-token"),
    hosts: LinkHosts = { ...LINK_HOST_DEFAULTS },
    tweet = "https://x.com/synthetic/status/1234567890",
    fixed = "https://fxtwitter.com/synthetic/status/1234567890"

test("every form of a post's address becomes the same post on its preview host", () => {
    const table: Record<string, string | undefined> = {
        "https://x.com/user/status/123": "https://fxtwitter.com/user/status/123",
        "https://twitter.com/user/status/123?s=20&t=abc": "https://fxtwitter.com/user/status/123",
        "https://mobile.twitter.com/user/status/123/photo/1": "https://fxtwitter.com/user/status/123",
        "https://x.com/i/web/status/123": "https://fxtwitter.com/i/web/status/123",
        "https://x.com/user": undefined,
        "https://x.com/search?q=status/123": undefined,
        "https://www.tiktok.com/@some.one/video/7123456789012345678?lang=en":
            "https://tnktok.com/@some.one/video/7123456789012345678",
        "https://www.tiktok.com/@some.one/photo/7123456789012345678":
            "https://tnktok.com/@some.one/photo/7123456789012345678",
        "https://vm.tiktok.com/ZMabcdEFG/": "https://vm.tnktok.com/ZMabcdEFG",
        "https://www.tiktok.com/t/ZTabcdEFG/": "https://tnktok.com/t/ZTabcdEFG",
        "https://www.tiktok.com/@some.one": undefined,
        "https://www.instagram.com/p/AbC-d_123/?igsh=tracking": "https://kkinstagram.com/p/AbC-d_123/",
        "https://instagram.com/some.one/reel/AbCd1234/": "https://kkinstagram.com/reel/AbCd1234/",
        "https://www.instagram.com/some.one/": undefined,
        "https://www.instagram.com/stories/some.one/123/": undefined,
        "https://www.reddit.com/r/test/comments/1abcde/a_title/?utm_source=share":
            "https://rxddit.com/r/test/comments/1abcde/a_title",
        "https://old.reddit.com/r/test/comments/1abcde/a_title/kxyz12/":
            "https://rxddit.com/r/test/comments/1abcde/a_title/kxyz12",
        "https://www.reddit.com/r/test/s/AbCdEfGhIj": "https://rxddit.com/r/test/s/AbCdEfGhIj",
        "https://redd.it/1abcde": "https://rxddit.com/comments/1abcde",
        "https://www.reddit.com/r/test/": undefined,
        "https://bsky.app/profile/some.one/post/3kabcdefgh2x": "https://fxbsky.app/profile/some.one/post/3kabcdefgh2x",
        "https://bsky.app/profile/did:plc:abc123/post/3kabcdefgh2x":
            "https://fxbsky.app/profile/did:plc:abc123/post/3kabcdefgh2x",
        "https://bsky.app/profile/some.one": undefined,
        // Neither another site nor a preview host is answered, so an answer never leads to another
        "https://notx.com/user/status/123": undefined,
        "https://x.com.example.com/user/status/123": undefined,
        "https://fxtwitter.com/user/status/123": undefined,
        "http://x.com/user/status/123": undefined,
        "https://x.com:8443/user/status/123": undefined,
        "https://user:pass@x.com/user/status/123": undefined,
    }
    for (const [address, expected] of Object.entries(table)) {
        const link = socialLink(address)
        assert.equal(link && previewUrl(link, hosts), expected, address)
    }
    assert.equal(previewUrl(socialLink(tweet)!, { ...hosts, x: null }), undefined)
    assert.equal(
        previewUrl(socialLink(tweet)!, { ...hosts, x: "preview.example.com" }),
        "https://preview.example.com/synthetic/status/1234567890",
    )
})

test("links in code, spoilers and angle brackets are left alone, and a repeated post counts once", () => {
    const count = (content: string) => findSocialLinks(content).links.length
    for (const hidden of [
        `\`${tweet}\``,
        `\`\`\`\n${tweet}\n\`\`\``,
        `||${tweet}||`,
        `|| look ${tweet} ||`,
        `<${tweet}>`,
        `[a post](<${tweet}>)`,
        "no link, just x.com and status/123",
    ])
        assert.equal(count(hidden), 0, hidden)
    for (const open of [tweet, `**${tweet}**`, `Look at ${tweet}.`, `> ${tweet}`, `[a post](${tweet})`])
        assert.equal(count(open), 1, open)
    assert.equal(count(`${tweet} ${tweet}?s=20 https://twitter.com/synthetic/status/1234567890`), 1)
    assert.equal(findSocialLinks(tweet).only, true)
    assert.equal(findSocialLinks(`${tweet} https://example.com/page`).only, false)
})

test("!previews names platforms, hosts and channels, and refuses hosts that lead nowhere new", () => {
    assert.deepEqual(parsePreviewsCommand([]), { type: "status" })
    assert.deepEqual(parsePreviewsCommand(["on"]), { type: "change", patch: { enabled: true } })
    assert.deepEqual(parsePreviewsCommand(["host", "X", "Preview.Example.com"]), {
        type: "change",
        platform: "x",
        patch: { hosts: { x: "preview.example.com" } },
    })
    assert.deepEqual(parsePreviewsCommand(["host", "tiktok", "off"]), {
        type: "change",
        platform: "tiktok",
        patch: { hosts: { tiktok: null } },
    })
    assert.deepEqual(parsePreviewsCommand(["ignore", "<#5001>", "5002", "5001"]), {
        type: "change",
        patch: { ignoredChannelIds: ["5001", "5002"] },
    })
    assert.deepEqual(parsePreviewsCommand(["ignore", "none"]), { type: "change", patch: { ignoredChannelIds: [] } })
    for (const args of [
        ["host", "youtube", "example.com"],
        ["host", "x", "https://example.com"],
        ["host", "x", "localhost"],
        ["host", "x", "x.com"],
        ["host", "x", "www.reddit.com"],
        ["ignore"],
        ["ignore", "general"],
        ["maybe"],
    ])
        assert("error" in parsePreviewsCommand(args), args.join(" "))
})

function memoryStore(initial: Partial<LinkPreviewSettings> = {}) {
    const calls: string[] = []
    let settings: LinkPreviewSettings = { enabled: true, hosts, ignoredChannelIds: [], ...initial },
        fails = false
    const store: LinkPreviewStore = {
        get: () =>
            Effect.suspend(() => {
                calls.push("get")
                return fails
                    ? Effect.fail(new LinkPreviewStoreError({ operation: "get", status: null }))
                    : Effect.succeed({ settings })
            }),
        manage: (input) =>
            Effect.sync(() => {
                calls.push("manage")
                const { hosts: changed, ...patch } = input.operation.patch
                settings = {
                    ...settings,
                    ...patch,
                    hosts: { ...settings.hosts, ...changed } as LinkHosts,
                }
                return { settings }
            }),
    }
    return {
        store,
        calls,
        set: (next: Partial<LinkPreviewSettings>) => {
            settings = { ...settings, ...next }
        },
        setFails: (value: boolean) => {
            fails = value
        },
    }
}
type Bot = Effect.Success<ReturnType<typeof createTestBot>>
type World = ReturnType<typeof createTestWorld>
const usual =
    Permissions.ViewChannel |
    Permissions.SendMessages |
    Permissions.ReadMessageHistory |
    Permissions.EmbedLinks |
    Permissions.SendMessagesInThreads
interface Scene {
    readonly bot: Bot
    readonly world: World
    readonly memory: ReturnType<typeof memoryStore>
    readonly post: (content: string, channelId?: string) => Effect.Effect<string, unknown>
    readonly wait: Effect.Effect<void, unknown>
    /** What the bot wrote, with the message each answers */
    readonly answers: () => { id: string; content: string; to: string | undefined }[]
}
function scene(
    work: (scene: Scene) => Effect.Effect<unknown, unknown>,
    options: {
        settings?: Partial<LinkPreviewSettings>
        world?: Parameters<typeof createTestWorld>[0]
        /** What every member may do */
        members?: bigint
        stores?: BotStores
    } = {},
) {
    return Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(Date.parse("2026-12-01T12:00:00Z"))
                const world = createTestWorld({ botPermissions: usual | Permissions.ManageMessages, ...options.world }),
                    memory = memoryStore(options.settings),
                    serverId = world.fixtures.ids.guild
                world.roles.set(serverId, {
                    ...world.roles.get(serverId)!,
                    permissions: (options.members ?? usual).toString(),
                })
                const bot = yield* createTestBot({
                    ...createBotOptions({ token, serverId }, { links: memory.store, ...options.stores }),
                    world,
                })
                yield* bot.ready()
                yield* bot.emit("GUILD_CREATE", world.guildCreate())
                yield* bot.idle()
                yield* work({
                    bot,
                    world,
                    memory,
                    post: (content, channelId) =>
                        Effect.gen(function* () {
                            const id = world.fixtures.nextId()
                            yield* bot.say(content, {
                                persona: "member",
                                message: { id, ...(channelId ? { channel_id: channelId } : {}) },
                            })
                            return id
                        }),
                    wait: TestClock.adjust(`${linkPreviewWaitMs} millis`).pipe(Effect.andThen(bot.idle())),
                    answers: () =>
                        [...world.messages.values()]
                            .filter((message) => message.author.id === world.botUser.id)
                            .map((message) => ({
                                id: message.id,
                                content: message.content,
                                to: message.message_reference?.message_id ?? undefined,
                            })),
                })
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
}
/** Sets the previews Fluxer added to a message */
const preview = (world: World, id: string, embeds: Record<string, unknown>[]) =>
    void world.messages.set(id, { ...world.messages.get(id)!, embeds } as never)

test("a link without a preview is answered once after Fluxer had its time, without a notification", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            const id = yield* s.post(`Look at this ${tweet}?s=20`)
            yield* s.bot.idle()
            assert.deepEqual(s.answers(), [])
            yield* s.wait
            assert.deepEqual(
                s.answers().map(({ content, to }) => ({ content, to })),
                [{ content: fixed, to: id }],
            )
            const sent = s.bot
                .requests()
                .filter((request) => request.method === "POST" && request.path.endsWith("/messages"))
            assert.deepEqual(
                (sent[0]!.body as { allowed_mentions: { replied_user: boolean } }).allowed_mentions.replied_user,
                false,
            )
            // An edit is no new message, however often it comes
            yield* s.bot.emit("MESSAGE_UPDATE", {
                ...s.world.messages.get(id)!,
                content: `${tweet} edited`,
                edited_timestamp: "2026-12-01T12:01:00.000Z",
            } as never)
            yield* s.wait
            assert.equal(s.answers().length, 1)
            assert.deepEqual(s.memory.calls, ["get"])
        }),
    )
})

test("a preview that shows the post keeps the bot quiet, and one that shows only a sign-in page does not", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            const good = yield* s.post(tweet)
            preview(s.world, good, [{ type: "rich", url: tweet, title: "Someone", description: "What they wrote" }])
            yield* s.wait
            assert.deepEqual(s.answers(), [])
            const broken = yield* s.post("https://www.instagram.com/p/AbCd1234/")
            preview(s.world, broken, [
                {
                    type: "link",
                    url: "https://www.instagram.com/p/AbCd1234/",
                    title: "Instagram",
                    description: "Create an account or log in",
                },
            ])
            yield* s.wait
            assert.deepEqual(
                s.answers().map((answer) => answer.content),
                ["https://kkinstagram.com/p/AbCd1234/"],
            )
            // The broken preview goes, since it is the message's only one
            assert.equal((s.world.messages.get(broken)!.flags ?? 0) & MessageFlags.SuppressEmbeds, 4)
            assert.equal((s.world.messages.get(good)!.flags ?? 0) & MessageFlags.SuppressEmbeds, 0)
        }),
    )
})

test("a broken preview stays while hiding it would hide another link's, or without Manage messages", async () => {
    const broken = { type: "link", url: tweet, title: "X" }
    await scene((s) =>
        Effect.gen(function* () {
            const id = yield* s.post(`${tweet} https://example.com/article`)
            preview(s.world, id, [broken, { type: "link", url: "https://example.com/article", title: "Article" }])
            yield* s.wait
            assert.equal(s.answers().length, 1)
            assert.equal((s.world.messages.get(id)!.flags ?? 0) & MessageFlags.SuppressEmbeds, 0)
        }),
    )
    await scene(
        (s) =>
            Effect.gen(function* () {
                const id = yield* s.post(tweet)
                preview(s.world, id, [broken])
                yield* s.wait
                assert.equal(s.answers().length, 1)
                assert(!s.bot.requests().some((request) => request.method === "PATCH"))
            }),
        { world: { botPermissions: 0n } },
    )
})

test("nothing is answered while off, in an ignored channel, or where someone may not show previews", async () => {
    const silent = (options: Parameters<typeof scene>[1], reads: number) =>
        scene(
            (s) =>
                Effect.gen(function* () {
                    yield* s.post(tweet)
                    yield* s.wait
                    yield* s.post(tweet)
                    yield* s.wait
                    assert.deepEqual(s.answers(), [])
                    assert.equal(s.memory.calls.length, reads)
                }),
            options,
        )
    await silent({ settings: { enabled: false } }, 1)
    await silent({ settings: { hosts: { ...hosts, x: null } } }, 1)
    // Only NeonFlux may show previews here, so a member's link stays as they are allowed to post it
    await silent({ members: usual & ~Permissions.EmbedLinks }, 1)
    await scene((s) =>
        Effect.gen(function* () {
            s.memory.set({ ignoredChannelIds: [s.world.channel.id] })
            yield* s.post(tweet)
            yield* s.wait
            assert.deepEqual(s.answers(), [])
        }),
    )
})

test("messages without a post's link cost no request of any kind", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            const before = s.bot.requests().length
            for (const content of ["hello", "https://example.com/", "https://x.com/someone", `<${tweet}>`]) {
                yield* s.post(content)
                yield* s.wait
            }
            assert.equal(s.bot.requests().length, before)
            assert.deepEqual(s.memory.calls, [])
        }),
    )
})

test("deleting a message takes its answer along, and one deleted early gets none", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            const remove = (id: string) =>
                Effect.gen(function* () {
                    s.world.messages.delete(id)
                    yield* s.bot.emit("MESSAGE_DELETE", {
                        id,
                        channel_id: s.world.channel.id,
                        guild_id: s.world.fixtures.ids.guild,
                    } as never)
                    yield* s.bot.idle()
                })
            const answered = yield* s.post(tweet)
            yield* s.wait
            assert.equal(s.answers().length, 1)
            yield* remove(answered)
            assert.equal(s.answers().length, 0)
            const early = yield* s.post(tweet)
            yield* remove(early)
            yield* s.wait
            assert.equal(s.answers().length, 0)
        }),
    )
})

test("one message gets one answer with at most three links", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            yield* s.post([1, 2, 3, 4, 5].map((n) => `https://x.com/user/status/${n}`).join(" "))
            yield* s.wait
            assert.deepEqual(
                s.answers().map((answer) => answer.content),
                [[1, 2, 3].map((n) => `https://fxtwitter.com/user/status/${n}`).join("\n")],
            )
        }),
    )
})

test("a flood of links is answered up to the server's limit and then 30 a minute", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            for (let n = 1; n <= 30; n++) yield* s.post(`https://x.com/user/status/${n}`)
            yield* s.wait
            assert.equal(s.answers().length, 20)
            yield* TestClock.adjust("1 minute")
            yield* s.post("https://x.com/user/status/99")
            yield* s.wait
            assert.equal(s.answers().length, 21)
        }),
    )
})

test("a failed settings read is tried again a minute later, and a dashboard change is read at the next link", async () => {
    await scene((s) =>
        Effect.gen(function* () {
            s.memory.setFails(true)
            yield* s.post(tweet)
            yield* s.wait
            yield* s.post(tweet)
            yield* s.wait
            assert.equal(s.memory.calls.length, 1)
            s.memory.setFails(false)
            yield* TestClock.adjust("1 minute")
            yield* s.post(tweet)
            yield* s.wait
            assert.equal(s.memory.calls.length, 2)
            assert.equal(s.answers().length, 1)
            s.memory.set({ enabled: false })
            yield* reloadServerRuntime(s.bot.client as unknown as Client, s.world.fixtures.ids.guild, "links")
            yield* s.post(tweet)
            yield* s.wait
            assert.equal(s.answers().length, 1)
        }),
    )
})

test("managers turn previews on and choose hosts, and members cannot", async () => {
    await scene(
        (s) =>
            Effect.gen(function* () {
                const say = (content: string, persona: string) =>
                    s.bot.say(content, { persona }).pipe(Effect.map((replies) => replies.map((reply) => reply.content)))
                assert.deepEqual(yield* say("!previews on", "member"), [
                    "Only the server owner or members with Manage community can manage link previews",
                ])
                assert.deepEqual(yield* say("!previews on", "owner"), [
                    "Link previews are on for X, TikTok, Instagram, Reddit, Bluesky. NeonFlux answers a link only when Fluxer shows no preview for it",
                ])
                assert.deepEqual(yield* say("!previews host x preview.example.com", "owner"), [
                    "X links now use preview.example.com",
                ])
                yield* s.post(tweet)
                yield* s.wait
                assert.equal(s.answers().at(-1)!.content, "https://preview.example.com/synthetic/status/1234567890")
                assert.deepEqual(yield* say(`!previews ignore <#${s.world.channel.id}>`, "owner"), [
                    `Links in <#${s.world.channel.id}> get no answer now`,
                ])
                assert.deepEqual(yield* say("!previews off", "owner"), ["Link previews are off"])
            }),
        { settings: { enabled: false } },
    )
})

test("a server's own custom command keeps the name previews, and links stays free", async () => {
    const own = ownCommands(["previews"])
    await scene(
        (s) =>
            Effect.gen(function* () {
                const say = (content: string) =>
                    s.bot
                        .say(content, { persona: "owner" })
                        .pipe(Effect.map((replies) => replies.map((reply) => reply.content)))
                assert.deepEqual(yield* say("!previews on"), ["Our own previews"])
                assert.deepEqual(yield* say("!links"), ["Our own links"])
                assert.deepEqual(s.memory.calls, [])
                // The settings read that names the command serves every later message
                assert.equal(own.reads(), 1)
            }),
        { settings: { enabled: false }, stores: own.stores },
    )
    await scene(
        (s) =>
            Effect.gen(function* () {
                const [reply] = yield* s.bot.say("!previews off", { persona: "owner" })
                assert.equal(reply!.content, "Link previews are off")
            }),
        { stores: ownCommands([]).stores },
    )
})
