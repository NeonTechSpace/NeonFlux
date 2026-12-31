import assert from "node:assert/strict"
import test from "node:test"
import { createTestBot } from "@neontechspace/fluxerly/effect/testing"
import {
    cardContent,
    noticeCard,
    notVerifiedCard,
    ticketPanelCard,
    ticketStepCard,
    verificationLinkCard,
} from "@neonflux/contracts/member-notices"
import { Effect } from "effect"
import {
    ACCENT,
    ago,
    at,
    clip,
    code,
    commandHelp,
    duration,
    notSetUp,
    onOff,
    postCard,
    renderEmbeds,
    renderText,
    replyCard,
    sendMemberCard,
    type Card,
} from "../src/reply-style.ts"
import { shown } from "./shown.ts"

const embedsOf = (card: Card) =>
    renderEmbeds(card).map((body) => {
        assert.ok("embeds" in body)
        return body.embeds[0]
    })
const textOf = (card: Card) =>
    renderText(card).map((body) => {
        assert.ok("content" in body)
        return body.content
    })

test("times render as Fluxer timestamp markup, mentions pass through and small helpers read as words", () => {
    assert.equal(ago(1_700_000_000_999), "<t:1700000000:R>")
    assert.equal(at(1_700_000_000_000), "<t:1700000000:f>")
    assert.deepEqual(
        [duration(600), duration(3600), duration(86400), duration(1_209_600), duration(90), duration(1)],
        ["10 minutes", "1 hour", "1 day", "2 weeks", "90 seconds", "1 second"],
    )
    assert.deepEqual([onOff(true), onOff(false), code("!custom list next")], ["On", "Off", "`!custom list next`"])
    assert.equal(
        notSetUp("Custom commands"),
        "Custom commands isn't available on this NeonFlux yet. The bot operator needs to finish setting it up",
    )
})

test("both renderers show the same title, description, labelled fields and footer", () => {
    const card: Card = {
        title: "Custom command hello",
        description: "Synthetic text",
        fields: [
            ["Author", "<@1514700735009259520>"],
            ["Changed", "<t:1700000000:R>"],
        ],
        footer: "Synthetic footer",
    }
    assert.deepEqual(embedsOf(card), [
        {
            color: ACCENT,
            title: "Custom command hello",
            description: "Synthetic text",
            fields: [
                { name: "Author", value: "<@1514700735009259520>" },
                { name: "Changed", value: "<t:1700000000:R>" },
            ],
            footer: { text: "Synthetic footer" },
        },
    ])
    assert.deepEqual(textOf(card), [
        "**Custom command hello**\nSynthetic text\n**Author:** <@1514700735009259520>\n**Changed:** <t:1700000000:R>\nSynthetic footer",
    ])
    assert.ok(!textOf(card)[0]!.includes("```"))
    assert.deepEqual(embedsOf({ title: "Empty" }), [{ color: ACCENT, title: "Empty" }])
})

test("a field value over 1024 characters continues in further fields, and message text keeps it whole", () => {
    const value = `${"a".repeat(1500)} END`,
        card: Card = { title: "Custom command hello", fields: [["Answer", value]] }
    const fields = embedsOf(card).flatMap((embed) => embed.fields ?? [])
    assert.deepEqual(
        fields.map((field) => field.name),
        ["Answer", "Answer (continued)"],
    )
    assert.ok(fields.every((field) => field.value.length <= 1024))
    assert.equal(fields.map((field) => field.value).join(""), value)
    assert.ok(textOf(card).join("").includes(value))
})

test("a note with commands, mentions or times closes the description in both styles and never reaches the footer", () => {
    const note = "Reply with `!custom show hello` by <t:1700000000:f>, or ask <@1514700735009259520>"
    const card: Card = {
        title: "Autoresponder hello",
        description: "Answer 1",
        fields: [["Next", "`!auto list next`"]],
        note,
        footer: "Plain footer",
    }
    assert.deepEqual(embedsOf(card), [
        {
            color: ACCENT,
            title: "Autoresponder hello",
            description: `Answer 1\n${note}`,
            fields: [{ name: "Next", value: "`!auto list next`" }],
            footer: { text: "Plain footer" },
        },
    ])
    assert.deepEqual(textOf(card), [
        `**Autoresponder hello**\nAnswer 1\n${note}\n**Next:** \`!auto list next\`\nPlain footer`,
    ])
    // Without a description the note is the whole description
    assert.deepEqual(embedsOf({ title: "Commands", fields: [["general", "!prefix"]], note }), [
        { color: ACCENT, title: "Commands", description: note, fields: [{ name: "general", value: "!prefix" }] },
    ])
    assert.deepEqual(textOf({ title: "Commands", note }), [`**Commands**\n${note}`])
})

test("over-long titles, labels and footers are cut the same way in both styles, and pairs of UTF-16 units stay whole", () => {
    const card: Card = {
        title: "T".repeat(300),
        fields: [["L".repeat(300), "V".repeat(2000)]],
        footer: "F".repeat(1500),
    }
    const [embed] = embedsOf(card)
    assert.equal(embed!.title, `${"T".repeat(255)}…`)
    assert.equal(embed!.fields![0]!.name.length, 256)
    assert.equal(embed!.fields![0]!.value, "V".repeat(1024))
    assert.equal(embed!.footer!.text.length, 1024)
    assert.ok(
        textOf(card)
            .join("")
            .includes(`**${"L".repeat(255)}…:** ${"V".repeat(2000)}`),
    )
    assert.equal(embedsOf({ title: `${"x".repeat(254)}😀😀` })[0]!.title, `${"x".repeat(254)}…`)
})

test("many fields continue in further embeds within 25 fields and the total length, with the title first and the footer last", () => {
    const fields = Array.from(
        { length: 60 },
        (_, index) => [`Field ${index}`, "v".repeat(index < 30 ? 10 : 900)] as const,
    )
    const embeds = embedsOf({ title: "Many", fields, footer: "End" })
    assert.deepEqual(
        embeds.flatMap((embed) => embed.fields!.map((field) => field.name)),
        fields.map(([name]) => name),
    )
    for (const [index, embed] of embeds.entries()) {
        assert.ok(embed.fields!.length <= 25)
        assert.ok(
            (embed.title?.length ?? 0) +
                (embed.description?.length ?? 0) +
                embed.fields!.reduce((sum, f) => sum + f.name.length + f.value.length, 0) +
                (embed.footer?.text.length ?? 0) <=
                6000,
        )
        assert.equal(embed.title, index === 0 ? "Many" : undefined)
        assert.equal(embed.footer?.text, index === embeds.length - 1 ? "End" : undefined)
    }
    assert.ok(embeds.length >= 3)
})

test("a long description splits at line breaks across embeds and long text splits into messages of at most 1900 characters", () => {
    const lines = Array.from({ length: 400 }, (_, index) => `Line ${index} ${"w".repeat(30)}`),
        description = lines.join("\n")
    const embeds = embedsOf({ title: "Long", description, fields: [["After", "value"]] })
    assert.ok(embeds.length >= 4)
    assert.equal(embeds.map((embed) => embed.description).join(""), description)
    for (const embed of embeds) assert.ok(embed.description!.length <= 4096)
    assert.deepEqual(embeds.at(-1)!.fields, [{ name: "After", value: "value" }])
    const messages = textOf({ title: "Long", description, fields: [["After", "value"]] })
    assert.ok(messages.length >= 8)
    for (const message of messages) assert.ok(message.length <= 1900)
    assert.equal(messages.join(""), `**Long**\n${description}\n**After:** value`)
})

test("clipped text ends with an ellipsis, never splits an emoji and replaces a lone surrogate", () => {
    assert.equal(clip("short", 10), "short")
    assert.equal(clip("abcdef", 4), "abc…")
    assert.equal(clip("ab😀cd", 4), "ab…")
    assert.equal(clip("ab🇩🇪cd", 5), "ab…")
    assert.equal(clip("ab😀", 4), "ab😀")
    assert.equal(clip("a\ud800b", 5), "a\ufffdb")
})

test("a command's help shows each form as code in the server's prefix, with closing lines apart from the forms", () => {
    const help = [
        "!lfg <activity> <size>: Post a group, such as !lfg Chess 2",
        "Sizes: 2 to 25",
        "!lfg list: The open groups",
        "Members see them in the group channel",
        "Send !lfg help all for the other commands",
    ].join("\n")
    assert.deepEqual(embedsOf(commandHelp("?", "lfg", help)), [
        {
            color: ACCENT,
            title: "?lfg commands",
            description: [
                "`?lfg <activity> <size>`: Post a group, such as ?lfg Chess 2",
                "Sizes: 2 to 25",
                "`?lfg list`: The open groups",
                "",
                "Members see them in the group channel",
                "Send ?lfg help all for the other commands",
            ].join("\n"),
        },
    ])
    assert.equal(commandHelp("!", "lfg", help, true).title, "More !lfg commands")
})

test("an answer goes out as text where NeonFlux may not post embeds, so a command that worked never reads as failed", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-token" }),
                    { guild, channel } = bot.fixtures.ids
                const posts = bot.rest.respond("POST /channels/:id/messages", (request) =>
                    (request.body as { embeds?: unknown }).embeds
                        ? { status: 403, body: { code: "MISSING_PERMISSIONS", message: "Synthetic refusal" } }
                        : { body: bot.fixtures.message({ channel_id: channel, author: bot.fixtures.botUser() }) },
                )
                const reply = (body: Parameters<typeof bot.client.messages.send>[1]) =>
                    bot.client.messages.send(channel, body)
                yield* replyCard({ reply } as Parameters<typeof replyCard>[0], guild, {
                    title: "Done",
                    description: "It worked",
                })
                assert.deepEqual(
                    posts.requests().map((request) => shown(request.body)),
                    ["Done\nIt worked", "**Done**\nIt worked"],
                )
            }),
        ),
    )
})

test("a card NeonFlux posts goes out as text where it may not post embeds, and calls one member in the message text", async () => {
    const card: Card = { title: "No reply yet", note: "Send `!solved`" }
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-token" }),
                    { guild, channel, user } = bot.fixtures.ids
                const posts = bot.rest.respond("POST /channels/:id/messages", (request) =>
                    (request.body as { embeds?: unknown }).embeds
                        ? { status: 403, body: { code: "MISSING_PERMISSIONS", message: "Synthetic refusal" } }
                        : { body: bot.fixtures.message({ channel_id: channel, author: bot.fixtures.botUser() }) },
                )
                yield* postCard(bot.client, guild, channel, card, user)
                const [embed, text] = posts.requests().map((request) => request.body as Record<string, unknown>)
                assert.equal(embed!["content"], `<@${user}>`)
                assert.equal(shown(embed), `<@${user}>\nNo reply yet\nSend \`!solved\``)
                assert.equal(text!["content"], `<@${user}>\n**No reply yet**\nSend \`!solved\``)
                for (const body of [embed, text])
                    assert.deepEqual((body!["allowed_mentions"] as { users: string[] }).users, [user])
                assert.equal(posts.requests().length, 2)
            }),
        ),
    )
})

test("a card sent to a member names its server and shows role names, since a DM knows no roles", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-token" }),
                    f = bot.fixtures,
                    role = f.role({ name: "Movie night" })
                bot.rest.respond("GET /guilds/:id/roles", { body: [role] })
                bot.rest.respond("POST /users/@me/channels", { body: f.dmChannel() })
                const posts = bot.rest.respond("POST /channels/:id/messages", (request) => {
                    const { guild_id: _guildId, ...sent } = f.message({
                        channel_id: request.path.split("/")[2]!,
                        author: f.botUser(),
                    })
                    return { body: sent }
                })
                yield* sendMemberCard(bot.client, f.ids.guild, f.ids.user, {
                    title: "Your suggestion #1 is now planned",
                    fields: [["Reason", `Ask <@&${role.id}>`]],
                })
                assert.equal(
                    shown(posts.requests()[0]!.body),
                    `Your suggestion #1 is now planned\nReason: Ask **Movie night**\nServer ${f.ids.guild}`,
                )
            }),
        ),
    )
})

test("The dashboard's previews show the messages members get exactly as the bot sends them, in both reply styles", () => {
    const cards: Card[] = [
        noticeCard({
            action: "delete",
            server: "Neon Harbor",
            reason: "Spam",
            caseNo: 4,
            channel: "<#5>",
            appeals: false,
        }),
        noticeCard({
            action: "timeout",
            server: "Neon Harbor",
            reason: "Spam",
            caseNo: 4,
            until: at(1_800_000_000_000),
            appeals: true,
            option: " --server 9",
        }),
        verificationLinkCard("Neon Harbor", "https://example.com/verify?token=1", "a1b2c3"),
        notVerifiedCard("Neon Harbor", 48),
        ticketPanelCard("help", "Something broke"),
        ticketStepCard({
            category: "help",
            questions: ["What broke?"],
            answers: [],
            before: "Private",
            server: "Harbor",
        }),
        ticketStepCard({ category: "help", questions: ["What broke?"], answers: ["The bot"] }),
    ]
    for (const card of cards) {
        const { embed } = cardContent(card)
        assert.deepEqual(renderEmbeds(card), [{ embeds: [embed] }], card.title)
        assert.deepEqual(renderText(card), [cardContent(card, "text")], card.title)
    }
})
