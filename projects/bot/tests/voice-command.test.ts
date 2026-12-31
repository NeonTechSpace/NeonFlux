import assert from "node:assert/strict"
import test from "node:test"
import { parseVoiceCommand, voiceHelp, voiceHelpAll, voicePublic } from "../src/voice-command.ts"

test("voice commands use plain verbs for generators and room owners", () => {
    assert.deepEqual(parseVoiceCommand([]), { type: "help" })
    assert.deepEqual(parseVoiceCommand(["generator", "add", "Join to create"]), {
        type: "generator-add",
        channelName: "Join to create",
        categoryId: null,
    })
    assert.deepEqual(parseVoiceCommand(["generator", "add", "Join", "to", "create", "123"]), {
        type: "generator-add",
        channelName: "Join to create",
        categoryId: "123",
    })
    assert.deepEqual(parseVoiceCommand(["generator", "add", "Join", "none"]), {
        type: "generator-add",
        channelName: "Join",
        categoryId: null,
    })
    assert.deepEqual(parseVoiceCommand(["generator", "list"]), { type: "generator-list" })
    assert.deepEqual(parseVoiceCommand(["generator", "remove", "<#55>"]), { type: "generator-remove", channelId: "55" })
    assert.deepEqual(parseVoiceCommand(["generator", "set", "<#55>", "name", "Gaming", "lounge"]), {
        type: "generator-set",
        channelId: "55",
        patch: { channelName: "Gaming lounge" },
    })
    assert.deepEqual(parseVoiceCommand(["generator", "set", "55", "category", "none"]), {
        type: "generator-set",
        channelId: "55",
        patch: { categoryId: null },
    })
    assert.deepEqual(parseVoiceCommand(["generator", "set", "55", "template", "{owner}'s", "room"]), {
        type: "generator-set",
        channelId: "55",
        patch: { template: "{owner}'s room" },
    })
    assert.deepEqual(parseVoiceCommand(["generator", "set", "55", "limit", "none"]), {
        type: "generator-set",
        channelId: "55",
        patch: { userLimit: null },
    })
    assert.deepEqual(parseVoiceCommand(["generator", "set", "55", "limit", "8"]), {
        type: "generator-set",
        channelId: "55",
        patch: { userLimit: 8 },
    })
    assert.deepEqual(parseVoiceCommand(["generator", "set", "55", "region", "auto"]), {
        type: "generator-set",
        channelId: "55",
        patch: { region: null },
    })
    assert.deepEqual(parseVoiceCommand(["generator", "set", "55", "region", "eu-west"]), {
        type: "generator-set",
        channelId: "55",
        patch: { region: "eu-west" },
    })
    assert.deepEqual(parseVoiceCommand(["rename", "Study", "room"]), { type: "rename", name: "Study room" })
    assert.deepEqual(parseVoiceCommand(["rename", "<#77>", "Study"]), { type: "rename", roomId: "77", name: "Study" })
    // A name that starts with a number stays a name, while a bare room ID has a snowflake's length
    assert.deepEqual(parseVoiceCommand(["rename", "5", "stack"]), { type: "rename", name: "5 stack" })
    assert.deepEqual(parseVoiceCommand(["rename", "123456789012345678", "Study"]), {
        type: "rename",
        roomId: "123456789012345678",
        name: "Study",
    })
    assert.deepEqual(parseVoiceCommand(["hide"]), { type: "hide" })
    assert.deepEqual(parseVoiceCommand(["show", "<#77>"]), { type: "show", roomId: "77" })
    assert.deepEqual(parseVoiceCommand(["allow", "<@88>"]), { type: "allow", userId: "88" })
    assert.deepEqual(parseVoiceCommand(["block", "<#77>", "<@!88>"]), { type: "block", roomId: "77", userId: "88" })
    assert.deepEqual(parseVoiceCommand(["limit", "0"]), { type: "limit", limit: 0 })
    assert.deepEqual(parseVoiceCommand(["limit", "-0"]), { type: "limit", limit: 0 })
    assert.deepEqual(parseVoiceCommand(["limit", "<#77>", "99"]), { type: "limit", roomId: "77", limit: 99 })
    assert.deepEqual(parseVoiceCommand(["claim"]), { type: "claim" })
    assert.deepEqual(parseVoiceCommand(["transfer", "<@88>"]), { type: "transfer", userId: "88" })
    assert.equal(voicePublic(parseVoiceCommand(["claim"])), true)
    assert.match(
        voiceHelp,
        /^!voice claim: Take over the room you are in when its owner left, or at any time with Manage roles$/m,
    )
    assert.match(voiceHelpAll.join("\n"), /^!voice transfer @member: Give your room to someone in it$/m)
})

test("voice values are validated like other text settings, with clear errors", () => {
    for (const args of [
        ["generator", "add", "x".repeat(101)],
        ["rename", " \u202e "],
        ["generator", "set", "55", "template", "{user}"],
        ["generator", "set", "55", "limit", "0"],
        ["generator", "set", "55", "limit", "100"],
        ["generator", "set", "55", "region", "eu", "west"],
        ["generator", "set", "55", "region", "-bad"],
        ["limit", "100"],
        ["limit", "-1"],
        ["allow"],
        ["block", "<#77>", "someone"],
        ["transfer"],
        ["transfer", "<#77>"],
        ["transfer", "<@88>", "<@89>"],
        ["claim", "<#77>"],
        ["kick", "<@88>"],
        ["lock", "now"],
        ["generator", "set", "55", "unknown", "x"],
        ["generator", "remove"],
    ]) {
        const parsed = parseVoiceCommand(args)
        assert("error" in parsed, JSON.stringify(args))
    }
    assert.equal(voicePublic(parseVoiceCommand(["rename", "Room"])), true)
    assert.equal(voicePublic(parseVoiceCommand(["generator", "list"])), false)
    assert.equal(voicePublic(parseVoiceCommand(["bogus"])), false)
})

test("lock, unlock, panel and region parse with an optional room, and generators set the card", () => {
    assert.deepEqual(parseVoiceCommand(["lock"]), { type: "lock" })
    assert.deepEqual(parseVoiceCommand(["UNLOCK", "<#100000000000001>"]), {
        type: "unlock",
        roomId: "100000000000001",
    })
    assert.deepEqual(parseVoiceCommand(["panel"]), { type: "panel" })
    assert.deepEqual(parseVoiceCommand(["panel", "<#100000000000001>"]), { type: "panel", roomId: "100000000000001" })
    assert.deepEqual(parseVoiceCommand(["lock", "now"]), { error: "Check the voice command syntax. Use !voice help" })
    assert.deepEqual(parseVoiceCommand(["region", "eu-west"]), { type: "region", region: "eu-west" })
    assert.deepEqual(parseVoiceCommand(["region", "AUTO"]), { type: "region", region: null })
    assert.deepEqual(parseVoiceCommand(["region", "<#100000000000001>", "auto"]), {
        type: "region",
        roomId: "100000000000001",
        region: null,
    })
    for (const args of [["region"], ["region", "not*valid"], ["region", "a", "b"]])
        assert.match((parseVoiceCommand(args) as { error: string }).error, /^Regions are auto/)
    assert.deepEqual(parseVoiceCommand(["generator", "set", "<#100000000000001>", "panel", "OFF"]), {
        type: "generator-set",
        channelId: "100000000000001",
        patch: { panel: false },
    })
    assert.deepEqual(parseVoiceCommand(["generator", "set", "<#100000000000001>", "panel", "maybe"]), {
        error: "Check the voice command syntax. Use !voice help",
    })
    assert.ok(voicePublic({ type: "lock" }))
    assert.ok(voicePublic({ type: "region", region: null }))
})

test("generator attach and add with a channel mention or snowflake ID attach an existing voice channel", () => {
    assert.deepEqual(parseVoiceCommand(["generator", "attach", "<#55>"]), {
        type: "generator-attach",
        channelId: "55",
    })
    assert.deepEqual(parseVoiceCommand(["generator", "attach", "55", "789"]), {
        type: "generator-attach",
        channelId: "55",
        categoryId: "789",
    })
    assert.deepEqual(parseVoiceCommand(["generator", "attach", "<#55>", "none"]), {
        type: "generator-attach",
        channelId: "55",
        categoryId: null,
    })
    assert.deepEqual(parseVoiceCommand(["generator", "add", "<#55>"]), {
        type: "generator-attach",
        channelId: "55",
    })
    assert.deepEqual(parseVoiceCommand(["generator", "add", "123456789012345678"]), {
        type: "generator-attach",
        channelId: "123456789012345678",
    })
    assert.deepEqual(parseVoiceCommand(["generator", "add", "<#55>", "789"]), {
        type: "generator-attach",
        channelId: "55",
        categoryId: "789",
    })
    assert.deepEqual(parseVoiceCommand(["generator", "add", "<#55>", "none"]), {
        type: "generator-attach",
        channelId: "55",
        categoryId: null,
    })
    // A name starting with a short number still creates a new generator
    assert.deepEqual(parseVoiceCommand(["generator", "add", "5", "stack"]), {
        type: "generator-add",
        channelName: "5 stack",
        categoryId: null,
    })
    assert.equal(voicePublic(parseVoiceCommand(["generator", "attach", "<#55>"])), false)
    for (const args of [
        ["generator", "attach"],
        ["generator", "attach", "not-a-channel"],
        ["generator", "attach", "<#55>", "not-a-category"],
        ["generator", "attach", "<#55>", "789", "extra"],
        ["generator", "add", "<#55>", "extra", "words"],
    ])
        assert.ok("error" in parseVoiceCommand(args), JSON.stringify(args))
})
