import assert from "node:assert/strict"
import { test } from "node:test"
import type { LevelingLevelUp, LevelingSettings as Leveling } from "@neonflux/contracts/leveling"
import { LevelingSettings, MilestoneSettings } from "../src/community-settings.tsx"
import {
    act,
    catalog,
    choose,
    cleanup,
    fireEvent,
    openAll,
    pick,
    section,
    setup,
    submit,
    type,
    within,
} from "./play-harness.ts"
import type { Scope } from "./play-harness.ts"

const patchOf = (call: { operation: unknown } | undefined) =>
    (call?.operation as { patch: Record<string, unknown> } | undefined)?.patch

const leveling: Leveling = {
    enabled: true,
    xpPerMessage: 10,
    cooldownSeconds: 60,
    excludedChannelIds: [],
    excludedRoleIds: [],
    revision: 2,
    mappingRevision: 4,
    scoreEpoch: 1,
    mappings: [],
}
const openLevels = (settings: Partial<Leveling> = {}, server = catalog) =>
    setup(LevelingSettings, "leveling", { settings: { ...leveling, ...settings } }, { catalog: server })

test("The Levels switch changes nothing else", async () => {
    const { ui, calls } = openLevels()
    const form = section(ui, "Levels")
    fireEvent.click(form.getByLabelText("Levels"))
    await submit(form)
    assert.deepEqual(calls[0]?.operation, { type: "settings", expectedRevision: 2, patch: { enabled: false } })
    assert.deepEqual(calls[0]?.base, { enabled: true })
})
test("A speed sends only its own numbers, with what they were before, so a change made elsewhere survives", async () => {
    const { ui, calls } = openLevels({ onlyChannelIds: ["123"], excludedRoleIds: ["55"], rewardMode: "replace" })
    const form = section(ui, "How fast levels come")
    choose(form, "Writing messages", "Quick")
    assert.equal((form.getByLabelText("XP for a message") as HTMLInputElement).value, "20")
    assert.equal(calls.length, 0)
    await submit(form)
    // The seconds were 60 before and stay as they are
    assert.deepEqual(calls[0]?.operation, { type: "settings", expectedRevision: 2, patch: { xpPerMessage: 20 } })
    assert.deepEqual(calls[0]?.base, { xpPerMessage: 10 })
})
test("A speed shows how many messages levels take", () => {
    const { ui } = openLevels({ xpPerMessage: 20 })
    const table = within(section(ui, "How fast levels come").getByRole("table", { name: "Messages each level takes" }))
    // Level N begins at 100 times N squared XP
    const messages = (level: string) =>
        table.getByRole("rowheader", { name: level }).closest("tr")!.querySelector("td")!.textContent
    assert.deepEqual([messages("5"), messages("10")], ["125", "500"])
})
test("Time in calls earns XP up to a daily limit that follows the speed until it is set by hand", async () => {
    const timeInCalls = /^Time in calls earns XP/
    const { ui, calls } = openLevels()
    const form = section(ui, "How fast levels come")
    assert.equal(form.queryByRole("group", { name: "How much" }), null)
    fireEvent.click(form.getByLabelText(timeInCalls))
    choose(form, "How much", /^A lot/)
    choose(form, "How much", /^Some/)
    await submit(form)
    assert.deepEqual(patchOf(calls[0]), { voice: { xp: 10, dailyXp: 480 } })
    assert.deepEqual(calls[0]?.base, { voice: null })
    cleanup()
    const own = openLevels({ voice: { xp: 5, dailyXp: 90 } }),
        ownForm = section(own.ui, "How fast levels come")
    choose(ownForm, "How much", /^A lot/)
    await submit(ownForm)
    assert.deepEqual(patchOf(own.calls[0]), { voice: { xp: 20, dailyXp: 90 } })
    cleanup()
    const off = openLevels({ voice: { xp: 5, dailyXp: 90 } }),
        offForm = section(off.ui, "How fast levels come")
    fireEvent.click(offForm.getByLabelText(timeInCalls))
    await submit(offForm)
    assert.deepEqual(patchOf(off.calls[0]), { voice: null })
})
test("Level-up messages go nowhere, where members wrote or in one picked channel, optionally only for rewards", async () => {
    const levelUp = async (saved: LevelingLevelUp | undefined, change: (form: Scope) => void) => {
        const { ui, calls } = openLevels(saved ? { levelUp: saved } : {})
        const form = section(ui, "When someone levels up")
        change(form)
        await submit(form)
        cleanup()
        return patchOf(calls[0])
    }
    const only = "Only for levels with a reward"
    assert.deepEqual(
        await levelUp(undefined, (form) => {
            assert.equal((form.getByRole("radio", { name: "Nowhere" }) as HTMLInputElement).checked, true)
            assert.equal(form.queryByLabelText(only) === null, true)
            choose(form, "Say it", "Where they wrote")
            fireEvent.click(form.getByLabelText(only))
        }),
        { levelUp: { channelId: null, rewardsOnly: true } },
    )
    // Forum and media channels take no plain message, so only text and announcement channels are offered
    assert.deepEqual(
        await levelUp(undefined, (form) => {
            choose(form, "Say it", "In one channel")
            const picker = form.getByRole("combobox", { name: "Channel", hidden: true })
            for (const [name, offered] of [
                ["Ideas", false],
                ["Gallery", false],
                ["Calendar", true],
                ["News", true],
            ] as const) {
                fireEvent.change(picker, { target: { value: name } })
                assert.equal(
                    form.queryAllByRole("option", { name: new RegExp(name), hidden: true }).length,
                    offered ? 1 : 0,
                    name,
                )
            }
            fireEvent.keyDown(picker, { key: "Enter" })
        }),
        { levelUp: { channelId: "987", rewardsOnly: false } },
    )
    // A saved channel shows as chosen, and choosing nowhere sends null
    assert.deepEqual(
        await levelUp({ channelId: "456", rewardsOnly: true }, (form) => {
            assert.equal((form.getByRole("radio", { name: "In one channel" }) as HTMLInputElement).checked, true)
            assert.equal((form.getByLabelText(only) as HTMLInputElement).checked, true)
            choose(form, "Say it", "Nowhere")
        }),
        { levelUp: null },
    )
})
test("Earlier reward roles stay unless only the highest is kept", async () => {
    const { ui, calls } = openLevels()
    const form = section(ui, "Only the highest reward"),
        box = form.getByRole("checkbox", { hidden: true }) as HTMLInputElement
    assert.equal(box.checked, false)
    fireEvent.click(box)
    await submit(form)
    assert.deepEqual(patchOf(calls[0]), { rewardMode: "replace" })
    // Settings from before this choice hold no value, which the server compares as null
    assert.deepEqual(calls[0]?.base, { rewardMode: null })
    cleanup()
    const saved = openLevels({ rewardMode: "replace" }),
        savedForm = section(saved.ui, "Only the highest reward")
    fireEvent.click(savedForm.getByRole("checkbox", { hidden: true }))
    await submit(savedForm)
    assert.deepEqual(patchOf(saved.calls[0]), { rewardMode: "stack" })
    assert.deepEqual(saved.calls[0]?.base, { rewardMode: "replace" })
})
test("Rewards stand from the lowest level up, keep their own revision and offer each role once", async () => {
    const { ui, calls } = openLevels({
        mappings: [
            { level: 20, roleId: "56" },
            { level: 5, roleId: "55" },
        ],
    })
    const form = section(ui, "Level rewards"),
        level = (no: number) => form.getByLabelText(`Reward level ${no}`) as HTMLInputElement
    assert.deepEqual([level(1).value, level(2).value], ["5", "20"])
    const role = form.getByRole("combobox", { name: "Reward role 1", hidden: true }) as HTMLInputElement
    assert.equal(role.value, "🌿 Support")
    // The role of the other reward is not offered a second time
    fireEvent.focus(role)
    fireEvent.change(role, { target: { value: "Regular" } })
    assert.equal(form.queryAllByRole("option", { name: /Regular/, hidden: true }).length, 0)
    fireEvent.keyDown(role, { key: "Escape" })
    fireEvent.change(level(1), { target: { value: "30" } })
    fireEvent.blur(level(1))
    assert.deepEqual([level(1).value, level(2).value], ["20", "30"])
    await submit(form)
    assert.deepEqual(calls[0]?.operation, {
        type: "mappings",
        expectedMappingRevision: 4,
        mappings: [
            { level: 20, roleId: "56" },
            { level: 30, roleId: "55" },
        ],
    })
})
test("A new reward comes after the highest one and needs a role", async () => {
    const { ui, calls } = openLevels({ mappings: [{ level: 5, roleId: "55" }] })
    const form = section(ui, "Level rewards")
    fireEvent.click(form.getByRole("button", { name: "Add a reward", hidden: true }))
    assert.ok(Number((form.getByLabelText("Reward level 2") as HTMLInputElement).value) > 5)
    await submit(form)
    assert.match(form.getByRole("alert").textContent ?? "", /reward role/)
    assert.equal(calls.length, 0)
    pick(form, "Reward role 2", "Regular")
    await submit(form)
    assert.equal((calls[0]?.operation as { mappings: unknown[] }).mappings.length, 2)
})
test("More than 20 rewards are pasted at once, invalid ones stay in the box, and the list clears or is replaced", async () => {
    const { ui, calls } = openLevels({ mappings: [{ level: 5, roleId: "55" }] })
    const form = section(ui, "Level rewards"),
        box = form.getByLabelText(/^One reward per line/) as HTMLTextAreaElement,
        rows = () => form.queryAllByLabelText(/^Reward level \d+$/).length,
        press = (name: string) => fireEvent.click(form.getByRole("button", { name, hidden: true })),
        many = Array.from({ length: 30 }, (_, index) => `${index + 10} <@&${3000 + index}>`)
    fireEvent.change(box, { target: { value: `${many.join(", ")}\n0 3100\n6 55\n7 abc` } })
    press("Add rewards")
    // A level out of range, a role already used and a line without a role ID stay in the box
    assert.equal(box.value, "0 3100\n6 55\n7 abc")
    assert.ok(form.getByText(/^The list now holds 31\. 3 left in the box/))
    fireEvent.change(box, { target: { value: "3 56\n4 57" } })
    press("Replace the rewards with these")
    assert.equal(rows(), 2)
    press("Remove all rewards")
    assert.equal(rows(), 0)
    fireEvent.change(box, { target: { value: many.join("\n") } })
    press("Add rewards")
    await submit(form)
    assert.deepEqual(calls[0]?.operation, {
        type: "mappings",
        expectedMappingRevision: 4,
        mappings: many.map((_, index) => ({ level: index + 10, roleId: String(3000 + index) })),
    })
})
test("Channels and roles without XP take more than 50 pasted ones, and each list clears at once", async () => {
    const channelIds = Array.from({ length: 51 }, (_, index) => String(1000 + index)),
        roleIds = Array.from({ length: 51 }, (_, index) => String(2000 + index))
    const { ui, calls } = openLevels(
        { excludedChannelIds: ["1000", "1001"], excludedRoleIds: ["2049", "2050"] },
        {
            serverId: "2",
            roles: roleIds.map((id, index) => ({ id, name: `Role ${index}`, position: index + 1 })),
            channels: channelIds.map((id, index) => ({ id, name: `Room ${index}`, type: 0 })),
        },
    )
    const form = section(ui, "Where it counts"),
        paste = (name: string, text: string) =>
            fireEvent.paste(form.getByRole("combobox", { name, hidden: true }), {
                clipboardData: { getData: () => text },
            })
    // Replacing a list is clearing it and pasting the new one, and an ID that matches no channel stays in the box
    for (const name of ["Clear Channels without XP", "Clear Roles without XP"]) {
        fireEvent.click(form.getByRole("button", { name, hidden: true }))
        assert.equal(form.queryByRole("button", { name, hidden: true }) === null, true)
    }
    paste("Channels without XP", `${channelIds.map((id) => `<#${id}>`).join(", ")}\n9999`)
    assert.equal(
        (form.getByRole("combobox", { name: "Channels without XP", hidden: true }) as HTMLInputElement).value,
        "9999",
    )
    paste("Roles without XP", roleIds.join("\n"))
    await submit(form)
    assert.deepEqual(patchOf(calls[0]), { excludedChannelIds: channelIds, excludedRoleIds: roleIds })
})
test("Only chosen channels earn XP once some are chosen, and none chosen or every channel means all of them", async () => {
    const { ui, calls } = openLevels()
    const form = section(ui, "Where it counts"),
        name = "Channels that earn XP"
    assert.equal(form.queryByRole("combobox", { name, hidden: true }) === null, true)
    choose(form, "People earn XP in", "Only chosen channels")
    pick(form, name, "wel")
    await submit(form)
    assert.deepEqual(patchOf(calls[0]), { onlyChannelIds: ["123"] })
    // The server keeps no list while every channel earns XP
    assert.deepEqual(calls[0]?.base, { onlyChannelIds: null })
    for (const change of [
        (saved: Scope) => choose(saved, "People earn XP in", "Every channel"),
        (saved: Scope) => fireEvent.click(saved.getByRole("button", { name: "Remove ⭐ Calendar", hidden: true })),
    ]) {
        cleanup()
        const saved = openLevels({ onlyChannelIds: ["456"] }),
            savedForm = section(saved.ui, "Where it counts")
        change(savedForm)
        await submit(savedForm)
        assert.deepEqual(patchOf(saved.calls[0]), { onlyChannelIds: [] })
        assert.deepEqual(saved.calls[0]?.base, { onlyChannelIds: ["456"] })
    }
})
test("A member's XP takes a reason, zero needs a tick, and starting over for everyone needs the typed word", async () => {
    const change = () => {
        const opened = openLevels(),
            form = section(opened.ui, "Change a member's XP")
        type(form, "Member ID", "501")
        type(form, "Reason", "Event prize")
        return { ...opened, form }
    }
    const set = change()
    type(set.form, "Total XP", "250")
    await submit(set.form)
    assert.deepEqual(set.calls[0]?.operation, { type: "adjust", userId: "501", xp: 250, reason: "Event prize" })
    cleanup()
    const zero = change()
    choose(zero.form, "New XP", "Back to zero")
    await submit(zero.form)
    assert.match(zero.form.getByRole("alert").textContent ?? "", /Confirm/)
    assert.equal(zero.calls.length, 0)
    fireEvent.click(zero.form.getByRole("checkbox", { hidden: true }))
    await submit(zero.form)
    assert.deepEqual(zero.calls[0]?.operation, {
        type: "reset-member",
        userId: "501",
        confirm: "reset-member",
        reason: "Event prize",
    })
    cleanup()
    const all = openLevels(),
        reset = section(all.ui, "Reset server XP")
    type(reset, "Reason", "Season 2")
    type(reset, "Type RESET to confirm", "nope")
    await submit(reset)
    assert.equal(all.calls.length, 0)
    assert.match(reset.getByRole("alert").textContent ?? "", /Type RESET/)
    type(reset, "Type RESET to confirm", "RESET")
    await submit(reset)
    assert.deepEqual(all.calls[0]?.operation, { type: "reset-server", confirm: "reset-server", reason: "Season 2" })
})

const route = {
    kind: "birthday" as const,
    revision: 5,
    intentRevision: 5,
    audienceGeneration: 1,
    createdBy: "99",
    channelId: "123",
    zone: "UTC",
    time: "09:00",
    fold: "reject" as const,
    template: { name: "welcome", revision: 9 },
    content: { content: "Hello" },
    canonicalContent: { content: "Hello" },
    enabled: true,
    activatedAt: 1,
    createdAt: 1,
    updatedAt: 2,
}
const celebrations = { enabled: true, revision: 2, activatedAt: 1 }
test("Birthdays start with one save, which sets them up and then turns them on", async () => {
    const { ui, calls, settle } = setup(MilestoneSettings, "milestones", { settings: celebrations, routes: [] })
    await openAll(ui)
    const form = section(ui, "Birthdays")
    pick(form, "Channel", "wel")
    pick(form, "Message", "wel")
    pick(form, "Time zone", "UTC")
    await submit(form)
    assert.deepEqual(calls[0]?.operation, {
        type: "configure",
        kind: "birthday",
        expectedRevision: 0,
        channelId: "123",
        zone: "UTC",
        time: "09:00",
        fold: "earlier",
        template: { name: "welcome", revision: 9 },
    })
    assert.equal(calls.length, 1)
    await settle({ settings: celebrations, routes: [{ ...route, enabled: false, revision: 1 }] })
    assert.deepEqual(calls[1]?.operation, { type: "enable", kind: "birthday", expectedRevision: 1 })
    assert.equal(calls[1]?.revision, 8)
})
test("Changing birthdays that are paused leaves them paused", async () => {
    const { ui, calls, settle } = setup(MilestoneSettings, "milestones", {
        settings: celebrations,
        routes: [{ ...route, enabled: false }],
    })
    await openAll(ui)
    const form = section(ui, "Birthdays")
    type(form, /^Time of day/, "10:30")
    await submit(form)
    await settle({ settings: celebrations, routes: [{ ...route, enabled: false, time: "10:30", revision: 6 }] })
    assert.equal(calls.length, 1)
    assert.equal((calls[0]?.operation as { time: string }).time, "10:30")
})
test("Birthdays need no saved message: Their own text is saved first and then used", async () => {
    const saved: unknown[] = []
    const client = {
        query: async () => ({
            family: "publishing",
            configRevision: 3,
            data: {
                drafts: [{ kind: "template", name: "birthday", revision: 4, content: { content: "Someone else's" } }],
            },
        }),
        action: async (_: unknown, args: { operation: unknown }) => {
            saved.push(args.operation)
            return { queued: false, applied: true, conflict: false, revision: 4 }
        },
    }
    const { ui, calls } = setup(
        MilestoneSettings,
        "milestones",
        { settings: celebrations, routes: [] },
        { templates: [], previewConnection: { client, sessionToken: "synthetic" } as never },
    )
    await openAll(ui)
    const form = section(ui, "Birthdays")
    pick(form, "Channel", "wel")
    type(form, "Message text", "Cake for {years}")
    await submit(form)
    assert.match(form.getByRole("alert").textContent ?? "", /\{years\} cannot be filled in here/)
    assert.deepEqual([saved, calls], [[], []])
    type(form, "Message text", "Cake for {user}")
    assert.match(
        form.getByRole("region", { name: "Message preview" }).textContent ?? "",
        /Birthday celebration.*Cake for Rin/s,
    )
    await submit(form)
    // The name birthday belongs to another message, which stays as it is
    assert.deepEqual(saved, [
        { type: "draft-create", kind: "template", name: "birthday-2", content: { content: "Cake for {user}" } },
    ])
    assert.deepEqual((calls[0]?.operation as { template: unknown }).template, { name: "birthday-2", revision: 1 })
})
test("Another saved message for birthdays shows its own text before it is saved", async () => {
    const asked: unknown[] = []
    const client = {
        query: async (_: unknown, args: { name: string; revision: number }) => {
            asked.push([args.name, args.revision])
            return { content: "Three cheers for {user}" }
        },
    }
    const { ui } = setup(
        MilestoneSettings,
        "milestones",
        { settings: celebrations, routes: [{ ...route, template: { name: "party", revision: 2 } }] },
        { previewConnection: { client, sessionToken: "synthetic" } as never },
    )
    await openAll(ui)
    const form = section(ui, "Birthdays"),
        preview = () => form.getByRole("region", { name: "Message preview" }).textContent ?? ""
    assert.match(preview(), /Hello/)
    await act(async () => pick(form, "Message", "wel"))
    assert.deepEqual(asked, [["welcome", 9]])
    assert.match(preview(), /Birthday celebration.*Three cheers for Rin/s)
})
test("Birthdays clear on the first click and show members how to sign up", async () => {
    const { ui, calls } = setup(MilestoneSettings, "milestones", { settings: celebrations, routes: [route] })
    await openAll(ui)
    assert.match(ui.container.querySelector("code")?.textContent ?? "", /!milestone birthday set MM-DD confirm 123/)
    const form = section(ui, "Clear birthdays")
    assert.equal(form.queryAllByRole("checkbox", { hidden: true }).length, 0)
    await submit(form)
    assert.deepEqual(calls[0]?.operation, { type: "clear", kind: "birthday", expectedRevision: 5 })
})
test("Levels reached in a call are said only in one fixed channel, which shows where that choice is made", () => {
    const note = /reached in a call/
    for (const [voice, levelUp, told] of [
        [{ xp: 10, dailyXp: 480 }, { channelId: null, rewardsOnly: false }, true],
        [{ xp: 10, dailyXp: 480 }, { channelId: "456", rewardsOnly: false }, false],
        [undefined, { channelId: null, rewardsOnly: false }, false],
    ] as const) {
        const { ui } = openLevels({ ...(voice ? { voice } : {}), levelUp })
        assert.equal(section(ui, "When someone levels up").queryByText(note) !== null, told)
        cleanup()
    }
})
