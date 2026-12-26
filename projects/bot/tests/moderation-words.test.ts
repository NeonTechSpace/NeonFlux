import assert from "node:assert/strict"
import test from "node:test"
import { MODERATION_WORDS, isResponseName, type ModerationWord } from "@neonflux/contracts/responses"
import {
    jailsMember,
    parseModerationWord,
    parseSafetyCommand,
    safetyGateClass,
    wordFeature,
    wordHelp,
    type RepliedMessage,
} from "../src/moderation-command.ts"

const channel = "1456074443980800100",
    other = "1456074443980800101",
    jo = "1456074443980800012",
    alex = "1456074443980800013"
const replied: RepliedMessage = { userId: jo, channelId: channel, messageId: "1456074443980809999" }
const about = { channelId: replied.channelId, messageId: replied.messageId }
const parse = (line: string, reply?: RepliedMessage) => {
    const [word, ...args] = line.split(" ")
    return parseModerationWord(word as ModerationWord, args, channel, reply)
}
const action = (value: Record<string, unknown>) => ({ kind: "action", action: value })

test("each moderation word reads as the !mod or !security action it stands for, in the orders people type", () => {
    const at = `<@${jo}>`
    for (const [line, expected] of [
        [`ban ${at}`, { type: "ban", targetId: jo }],
        [`ban ${at} 7d spam`, { type: "ban", targetId: jo, durationSeconds: 604800, reason: "spam" }],
        [`ban 7d ${at} spam`, { type: "ban", targetId: jo, durationSeconds: 604800, reason: "spam" }],
        [`ban ${jo} posting scam links`, { type: "ban", targetId: jo, reason: "posting scam links" }],
        [`tempban ${at} 1d`, { type: "ban", targetId: jo, durationSeconds: 86400 }],
        [`unban ${jo} appeal accepted`, { type: "unban", targetId: jo, reason: "appeal accepted" }],
        [`kick ${at} spam`, { type: "kick", targetId: jo, reason: "spam" }],
        [`warn ${at} 3 strikes`, { type: "warn", targetId: jo, reason: "3 strikes" }],
        [`warn ${at} case 12 again`, { type: "warn", targetId: jo, linkedCaseNo: 12, reason: "again" }],
        [`mute ${at} 1h`, { type: "timeout", targetId: jo, durationSeconds: 3600 }],
        [`mute 1h30m ${at} spam`, { type: "timeout", targetId: jo, durationSeconds: 5400, reason: "spam" }],
        [`tempmute ${at} 10m`, { type: "timeout", targetId: jo, durationSeconds: 600 }],
        [`timeout ${at} 10m`, { type: "timeout", targetId: jo, durationSeconds: 600 }],
        [`unmute ${at}`, { type: "untimeout", targetId: jo }],
        [`untimeout ${at} sorry`, { type: "untimeout", targetId: jo, reason: "sorry" }],
        [`unjail ${at}`, { type: "unjail", targetId: jo }],
        ["slowmode 10s", { type: "slowmode", channelId: channel, slowmodeSeconds: 10 }],
        ["slowmode 5 raid", { type: "slowmode", channelId: channel, slowmodeSeconds: 5, reason: "raid" }],
        [`slowmode <#${other}> off`, { type: "slowmode", channelId: other, slowmodeSeconds: 0 }],
        ["lock", { type: "lock", channelId: channel }],
        ["lock raid in progress", { type: "lock", channelId: channel, reason: "raid in progress" }],
        [`unlock <#${other}>`, { type: "unlock", channelId: other }],
    ] as const)
        assert.deepEqual(parse(line), action(expected), line)

    assert.deepEqual(parse("purge 20"), { kind: "purge", count: 20, reason: "", confirmed: false })
    assert.deepEqual(parse("purge 20 confirm"), { kind: "purge", count: 20, reason: "", confirmed: true })
    for (const line of [`purge 20 ${at} spam`, `purge ${at} 20 spam`])
        assert.deepEqual(parse(line), { kind: "purge", count: 20, userId: jo, reason: "spam", confirmed: false }, line)
    assert.deepEqual(parse("case #12"), parseSafetyCommand("mod", ["show", "12"]))
    assert.deepEqual(parse(`cases ${at} next`), parseSafetyCommand("mod", ["list", at, "next"]))
    assert.deepEqual(parse("warnings"), parseSafetyCommand("mod", ["list"]))
    // !mod knows the same words
    assert.deepEqual(parseSafetyCommand("mod", ["mute", at, "1h", "spam"]), parse(`mute ${at} 1h spam`))
    assert.deepEqual(parseSafetyCommand("mod", ["unmute", at]), parse(`unmute ${at}`))
})

test("a reply names its author, links the message and lets a named member win", () => {
    for (const [line, expected] of [
        ["warn", { type: "warn", targetId: jo, message: about }],
        ["warn spam", { type: "warn", targetId: jo, reason: "spam", message: about }],
        // A short number is text in a reply, not somebody's ID
        ["warn 3 strikes", { type: "warn", targetId: jo, reason: "3 strikes", message: about }],
        ["ban 7d spam", { type: "ban", targetId: jo, durationSeconds: 604800, reason: "spam", message: about }],
        ["mute 1h", { type: "timeout", targetId: jo, durationSeconds: 3600, message: about }],
        [`kick <@${jo}> spam`, { type: "kick", targetId: jo, reason: "spam", message: about }],
        // Another member was named, so the message is not what the case is about
        [`warn <@${alex}> spam`, { type: "warn", targetId: alex, reason: "spam" }],
        ["lock", { type: "lock", channelId: channel }],
    ] as const)
        assert.deepEqual(parse(line, replied), action(expected), line)
    assert.deepEqual(parse("cases next", replied), parseSafetyCommand("mod", ["list", jo, "next"]))
    assert.deepEqual(parseSafetyCommand("mod", ["warn", "spam"], replied), parse("warn spam", replied))
    // A purge never guesses a member from a reply
    assert.deepEqual(parse("purge 5", replied), { kind: "purge", count: 5, reason: "", confirmed: false })
})

test("a word that cannot be read says what to type, and never turns a missing length into a permanent ban", () => {
    for (const line of ["warn", "warn spam", "ban 2 people", "mute", "purge", "case", "slowmode", "slowmode soon"]) {
        const parsed = parse(line)
        assert.ok("error" in parsed && parsed.error.startsWith("Use !"), line)
    }
    for (const line of [`mute <@${jo}> spam`, `tempban <@${jo}>`, `tempban <@${jo}> spam`])
        assert.deepEqual(parse(line), { error: wordHelp(line.split(" ")[0] as ModerationWord) }, line)
    for (const line of [`ban <@${jo}> 7 days`, `ban <@${jo}> 30s`]) {
        const parsed = parse(line)
        assert.ok("error" in parsed && /A ban length is a whole number/.test(parsed.error), line)
    }
})

test("every word has help, keeps its command's gate class and stays free as a custom command name", () => {
    for (const word of MODERATION_WORDS) {
        assert.deepEqual(parse(`${word} help`), { error: wordHelp(word) })
        assert.match(wordHelp(word), new RegExp(`^Use !${word}`))
        assert.ok(isResponseName(word), word)
        assert.ok(["mod", "security"].includes(wordFeature(word)))
    }
    assert.equal(safetyGateClass("mod", parse(`unban ${jo}`)), "critical")
    assert.equal(safetyGateClass("mod", parse(`ban ${jo}`)), "staff")
    assert.equal(safetyGateClass("security", parse("unlock")), "critical")
})

test("!jail acts on a named member or the author of a replied message, and its settings keep their forms", () => {
    for (const args of [[`<@${jo}>`], [jo, "1d", "spam"], ["1d", `<@${jo}>`]]) assert.ok(jailsMember(args, undefined))
    for (const args of [["1d", "spam"], ["spam"]]) {
        assert.ok(jailsMember(args, replied))
        assert.ok(!jailsMember(args, undefined))
    }
    for (const args of [[], ["status"], ["setup"], ["channel", other], ["role", alex], ["module", "on"]])
        assert.ok(!jailsMember(args, replied), args.join(" "))
})

test("words a phone wrote with a capital letter work, and names and reasons stay as typed", () => {
    for (const [name, args, patch] of [
        ["mod", ["module", "On"], { manualModerationEnabled: true }],
        ["mod", ["retention", "Keep"], { caseRetentionDays: null }],
        ["mod", ["staff", "Cases", "None"], { staffRoleIds: { cases: [] } }],
        ["logs", ["channel", "Off"], { logChannelId: null }],
        ["automod", ["mode", "Enforce"], { automodMode: "enforce" }],
        ["security", ["mode", "Dry-Run"], { securityMode: "dry-run" }],
        ["security", ["joins", "Raid-Mode", "Defcon2"], { joinDefcon2: true }],
        ["security", ["honeypot", "Module", "On"], { honeypotEnabled: true }],
    ] as const)
        assert.deepEqual(parseSafetyCommand(name, args), { kind: "manage", operation: { type: "settings", patch } })
    const rule = parseSafetyCommand("automod", ["create", "Links", "Domains", "Delete", "Example.com"])
    assert.ok("kind" in rule && rule.kind === "manage" && rule.operation.type === "rule-create")
    assert.deepEqual(
        [rule.operation.rule.type, rule.operation.rule.action, rule.operation.rule.patterns],
        ["domains", "delete", ["Example.com"]],
    )
    const listed = parseSafetyCommand("mod", ["list", "Next"])
    assert.ok("kind" in listed && listed.kind === "query" && listed.page?.next)
    const warned = parseSafetyCommand("mod", ["warn", "<@123456789012345678>", "Posting Ads"])
    assert.ok("kind" in warned && warned.kind === "action")
    assert.equal(warned.action.reason, "Posting Ads")
})

test("all clears where a filter applies, and never the staff roles or the roles left out of a limit", () => {
    const cleared = parseSafetyCommand("automod", ["update", "spam", "channels", "All"])
    assert.ok("kind" in cleared && cleared.kind === "manage" && cleared.operation.type === "rule-update")
    assert.deepEqual(cleared.operation.patch, { channelIds: [] })
    for (const [name, args] of [
        ["mod", ["staff", "moderation", "all"]],
        ["security", ["probation", "exempt-roles", "all"]],
    ] as const)
        assert.ok("error" in parseSafetyCommand(name, args))
})

test("a second member is never taken for the reason, and a reason may still name the same member", () => {
    const [first, second] = ["<@123456789012345678>", "<@123456789012345679>"]
    for (const args of [
        ["warn", first, second],
        ["kick", first, "123456789012345679", "spam"],
        ["ban", first, "7d", second],
        ["mute", first, second, "1h"],
        ["mute", "1h", first, second],
        ["jail", first, "case", "4", second],
    ]) {
        const parsed = parseSafetyCommand("mod", args)
        assert.ok("error" in parsed && parsed.said, args.join(" "))
    }
    for (const args of [
        ["warn", first, "insulted", second],
        ["kick", first, first],
        ["unban", first],
    ])
        assert.ok("kind" in parseSafetyCommand("mod", args), args.join(" "))
})
