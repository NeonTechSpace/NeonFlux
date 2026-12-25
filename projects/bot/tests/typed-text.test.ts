import assert from "node:assert/strict"
import test from "node:test"
import { commands } from "@neontechspace/fluxerly/effect"
import { createFixtures } from "@neontechspace/fluxerly/effect/testing"
import { typedText } from "../src/command-arguments.ts"
import { parseLfgCommand } from "../src/lfg-command.ts"
import { parseRoleCommand } from "../src/role-command.ts"
import { parseTicketCommand } from "../src/ticket-command.ts"
import { parseGreetingsCommand } from "../src/welcome-command.ts"

// Commands whose last argument is text take it as typed, with quotes only where they would be ambiguous without
const channel = "1456074443980800100",
    blue = "1456074443980800201",
    green = "1456074443980800202"
const words = (source: string) => {
    const parsed = commands.parseQuoted({ message: createFixtures().message(), prefix: "!", source } as never, {
        allowUnmatchedQuotes: true,
    })
    assert(parsed && !("reason" in parsed), source)
    return parsed.args
}
const refused = (value: object, reason: RegExp, source: string) => {
    assert("error" in value && typeof value.error === "string", source)
    assert.match(value.error, reason, source)
}

test("text at the end of a command keeps what was typed and loses only quotes around all of it", () => {
    for (const [source, from, text] of [
        ["say hello there", 0, "hello there"],
        ['say "hello there"', 0, "hello there"],
        ["say one\n  two", 0, "one\n  two"],
        ['say "a" and "b"', 0, '"a" and "b"'],
        ["say to <#1> it's here", 2, "it's here"],
        ["say   to   <#1>   spaced", 2, "spaced"],
        ["say", 0, ""],
    ] as const)
        assert.equal(typedText(words(source), from, source), text, source)
})

test("one greeting command names the text, its channel and its route", () => {
    const parse = (name: "welcome" | "goodbye", rest: string) =>
        parseGreetingsCommand(name, words(`${name} ${rest}`), `${name} ${rest}`)
    assert.deepEqual(parse("welcome", `set <#${channel}> Hi {user.mention},\nit's "great" to see you`), {
        type: "set",
        route: "welcome",
        channelId: channel,
        text: 'Hi {user.mention},\nit\'s "great" to see you',
    })
    assert.deepEqual(parse("welcome", "dm set Hi {user.name}"), { type: "set", route: "dm", text: "Hi {user.name}" })
    assert.deepEqual(parse("goodbye", `set <#${channel}> "Bye"`), {
        type: "set",
        route: "goodbye",
        channelId: channel,
        text: "Bye",
    })
    refused(parse("welcome", "set Hi there"), /Name the channel/, "no channel")
    refused(parse("welcome", `set <#${channel}>`), /Write the text after the channel/, "no text")
    refused(parse("welcome", "dm set"), /Write the text after set/, "no DM text")
    refused(parse("goodbye", `set <#${channel}> ${"x".repeat(2001)}`), /up to 2000 characters/, "long")
})

test("one role panel command reads its emojis and roles from the end, with or without quotes", () => {
    const parse = (rest: string) => parseRoleCommand("roles", words(`roles post ${rest}`))
    const mappings = [
        { emoji: "🔵", roleId: blue },
        { emoji: "🟢", roleId: green },
    ]
    const pairs = `🔵 <@&${blue}> 🟢 <@&${green}>`
    for (const [rest, exclusive, text] of [
        [`<#${channel}> "Pick a color" ${pairs}`, false, "Pick a color"],
        [`<#${channel}> Pick a color ${pairs}`, false, "Pick a color"],
        [`<#${channel}> exclusive "Pick a color" ${pairs}`, true, "Pick a color"],
        [`<#${channel}> toggle "Pick\none" ${pairs}`, false, "Pick\none"],
        [`<#${channel}> "Pick a color" 🔵<@&${blue}> 🟢<@&${green}>`, false, "Pick a color"],
    ] as const)
        assert.deepEqual(parse(rest), { type: "post", channelId: channel, exclusive, text, mappings }, rest)
    assert.deepEqual(parse(`<#${channel}> Games <:arcade:123>  <@&${blue}>`), {
        type: "post",
        channelId: channel,
        exclusive: false,
        text: "Games",
        mappings: [{ emoji: "<:arcade:123>", roleId: blue }],
    })
    for (const [rest, reason] of [
        [`"Pick" ${pairs}`, /Name the channel first/],
        [`<#${channel}> "Pick"`, /each emoji and the role it gives/],
        [`<#${channel}> ${pairs}`, /Write the text before/],
        [`<#${channel}> "Pick" <@&${blue}> 🔵`, /each emoji and the role it gives/],
        [`<#${channel}> "Pick" 🔵 <@&${blue}> 🔵 <@&${green}>`, /each emoji and each role once/],
        [`<#${channel}> "Pick" 🔵 <@&${blue}> 🟢 <@&${blue}>`, /each emoji and each role once/],
    ] as const)
        refused(parse(rest), reason, rest)
})

test("one rules command takes the channel and role in either order, and only a final confirm replaces a panel", () => {
    const parse = (rest: string) => parseRoleCommand("verify", words(`verify set ${rest}`), `verify set ${rest}`)
    const expected = { type: "set", channelId: channel, roleId: blue, emoji: "✅" }
    for (const [rest, text, confirmed] of [
        [`<#${channel}> <@&${blue}> ✅ "Read the rules and react"`, "Read the rules and react", false],
        [`<@&${blue}> <#${channel}> ✅ Be kind,\nthen react`, "Be kind,\nthen react", false],
        [`<#${channel}> <@&${blue}> ✅ "Read the rules" confirm`, "Read the rules", true],
        [`<#${channel}> <@&${blue}> ✅ Be kind,\nthen react confirm`, "Be kind,\nthen react", true],
        [`<#${channel}> <@&${blue}> ✅ confirm`, "confirm", false],
    ] as const)
        assert.deepEqual(parse(rest), { ...expected, text, confirmed }, rest)
    for (const rest of [`<#${channel}> ✅ "Rules"`, `<#${channel}> <@&${blue}> ✅`, ""])
        refused(parse(rest), /Name the channel, the access role, the emoji and the text/, rest)
})

test("ticket text and group activities need no quotes, except where a number could mean two things", () => {
    const ticket = (rest: string) => parseTicketCommand(words(`ticket ${rest}`), `ticket ${rest}`)
    for (const [rest, expected] of [
        ["reply Fixed, please check again", { type: "reply", text: "Fixed, please check again" }],
        ["reply It's done", { type: "reply", text: "It's done" }],
        ['reply 5 "All good"', { type: "reply", ticketNo: 5, text: "All good" }],
        ["reply 5 canned thanks", { type: "reply-canned", ticketNo: 5, name: "thanks" }],
        ["answer 3 1 It\nstopped", { type: "answer", intakeNo: 3, index: 1, text: "It\nstopped" }],
        ["note 5 add Call back later", { type: "note", ticketNo: 5, text: "Call back later" }],
        [
            "question help add What is the problem?",
            { type: "question", name: "help", operation: "add", text: "What is the problem?" },
        ],
        [
            "category set help description Ask us anything",
            { type: "category-set", name: "help", field: "description", value: "Ask us anything" },
        ],
    ] as const)
        assert.deepEqual(ticket(rest), expected, rest)
    refused(ticket("reply 5 minutes please"), /quotes after a ticket number/, "a number before text")

    const group = (rest: string) => parseLfgCommand(words(`lfg ${rest}`))
    for (const rest of ["Deep Rock 4 in 30m bring mics", '"Deep Rock" 4 in 30m bring mics'])
        assert.deepEqual(group(rest), {
            type: "create",
            activity: "Deep Rock",
            size: 4,
            startsInMinutes: 30,
            note: "bring mics",
        })
    assert.deepEqual(group('"Portal 2" 2'), { type: "create", activity: "Portal 2", size: 2 })
    assert.deepEqual(group("join 3"), { type: "join", groupNo: 3 })
    refused(group("Deep Rock"), /Give the group size/, "no size")
})
