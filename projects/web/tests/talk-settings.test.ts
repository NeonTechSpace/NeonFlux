import assert from "node:assert/strict"
import { test } from "node:test"
import type { DashboardConfigurationDataMap } from "@neonflux/backend/dashboard-contracts"
import type { SchedulesDefinition } from "@neonflux/contracts/schedules"
import { PublishingSettings } from "../src/publishing-settings.tsx"
import { ResponseSettings } from "../src/response-settings.tsx"
import { ScheduleSettings } from "../src/schedule-settings.tsx"
import { SuggestionSettings } from "../src/suggestion-settings.tsx"
import { TicketSettings } from "../src/ticket-settings.tsx"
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

type Data = DashboardConfigurationDataMap
/** Clicks a form's button once and checks the form asks for no confirmation tick first */
async function clickOnce(form: Scope, name: string | RegExp) {
    assert.equal(form.queryAllByRole("checkbox", { hidden: true }).length, 0)
    const button = form.getByRole("button", { name, hidden: true }) as HTMLButtonElement
    assert.equal(button.disabled, false)
    await act(async () => {
        fireEvent.click(button)
    })
}
const alertOf = (form: Scope) => form.getByRole("alert", { hidden: true }).textContent ?? ""

const responseData = (...definitions: Data["responses"]["definitions"]): Data["responses"] => ({
    settings: { customEnabled: true, autoEnabled: true },
    definitions,
})
const hello: Data["responses"]["definitions"][number] = {
    name: "hello",
    kind: "custom",
    reply: { type: "text", text: "Original reply" },
    enabled: true,
    channelIds: [],
    roleIds: [],
    cooldownSeconds: 0,
    priority: 0,
    createdAt: 1,
    updatedAt: 1,
}

test("A new automatic reply saves its answer, trigger, limits and usual wait as one definition", async () => {
    const { ui, calls } = setup(ResponseSettings, "responses", responseData())
    const form = section(ui, "Create autoresponder")
    type(form, "Name for chat commands", "Greeting")
    type(form, "Message text", "Hello {user.name}")
    type(form, "Words", " hello ")
    choose(form, "Answer when a message", "Contains these words")
    choose(form, "When several replies fit", "Other")
    type(form, "Rank, higher goes first", "8")
    pick(form, "Only these channels", "welc")
    pick(form, "Only these roles", "sup")
    await submit(form)
    assert.deepEqual(calls[0], {
        base: undefined,
        revision: 7,
        operation: {
            kind: "auto",
            operation: {
                type: "definition-create",
                definition: {
                    name: "greeting",
                    reply: { type: "text", text: "Hello {user.name}" },
                    enabled: true,
                    trigger: { mode: "contains", text: "hello" },
                    channelIds: ["123"],
                    roleIds: ["55"],
                    cooldownSeconds: 5,
                    priority: 8,
                },
            },
        },
    })
})
test("An automatic reply nobody named takes a free name from its words", async () => {
    const { ui, calls } = setup(ResponseSettings, "responses", responseData({ ...hello, name: "how-do-i-join" }))
    const form = section(ui, "Create autoresponder")
    type(form, "Message text", "Press Join")
    type(form, "Words", "How do I join?")
    await submit(form)
    const { definition } = (calls[0]!.operation as { operation: { definition: { name: string } } }).operation
    assert.equal(definition.name, "how-do-i-join-2")
})
test("A response scope takes more than 20 channels and roles, pasted at once", async () => {
    const channelIds = Array.from({ length: 30 }, (_, index) => String(1000 + index)),
        roleIds = Array.from({ length: 30 }, (_, index) => String(2000 + index))
    const { ui, calls } = setup(ResponseSettings, "responses", responseData(), {
        catalog: {
            serverId: "2",
            roles: roleIds.map((id, index) => ({ id, name: `Role ${index}`, position: index + 1 })),
            channels: channelIds.map((id, index) => ({ id, name: `Room ${index}`, type: 0 })),
        },
    })
    const form = section(ui, "Create autoresponder")
    const paste = (name: string, text: string) =>
        fireEvent.paste(form.getByRole("combobox", { name, hidden: true }), { clipboardData: { getData: () => text } })
    type(form, "Message text", "Hello")
    type(form, "Words", "hello")
    paste("Only these channels", channelIds.map((id) => `<#${id}>`).join(", "))
    paste("Only these roles", roleIds.join("\n"))
    await submit(form)
    const { definition } = (
        calls[0]!.operation as { operation: { definition: { channelIds: string[]; roleIds: string[] } } }
    ).operation
    assert.deepEqual([definition.channelIds, definition.roleIds], [channelIds, roleIds])
})
test("A pasted message with parts a response cannot have is refused and never sent", async () => {
    const { ui, calls } = setup(ResponseSettings, "responses", responseData())
    const form = section(ui, "Create custom command")
    type(form, /^Command/, "hello")
    fireEvent.click(form.getByRole("button", { name: "Import / export JSON", hidden: true }))
    type(form, "Message JSON", '{"embed":{"description":"Hello","fields":[{"name":"secret","value":"rich"}]}}')
    fireEvent.click(form.getByRole("button", { name: "Import JSON", hidden: true }))
    assert.ok(form.getByRole("alert", { hidden: true }))
    assert.equal(calls.length, 0)
})
test("Switching between text and an embed carries what was written along", async () => {
    const { ui, calls } = setup(ResponseSettings, "responses", responseData())
    const form = section(ui, "Create custom command")
    type(form, /^Command/, "about")
    type(form, "Message text", "We make games")
    fireEvent.click(form.getByRole("button", { name: "Embed", hidden: true }))
    assert.equal((form.getByLabelText("Embed description") as HTMLTextAreaElement).value, "We make games")
    type(form, "Embed title", "About us")
    fireEvent.click(form.getByRole("button", { name: "Text", hidden: true }))
    assert.equal((form.getByLabelText("Message text") as HTMLTextAreaElement).value, "We make games")
    fireEvent.click(form.getByRole("button", { name: "Embed", hidden: true }))
    await submit(form)
    const { definition } = (calls[0]!.operation as { operation: { definition: { reply: unknown } } }).operation
    assert.deepEqual(definition.reply, {
        type: "embed",
        embed: { title: "About us", description: "We make games", color: 0x648ccc },
    })
})
test("A command is switched off by itself and keeps everything else when it is edited later", async () => {
    const off = { ...hello, enabled: false, cooldownSeconds: 30 }
    const { ui, calls } = setup(ResponseSettings, "responses", responseData(off), { kind: "custom" } as object)
    await openAll(ui)
    const power = section(ui, "Response on: hello")
    fireEvent.click(power.getByRole("checkbox", { hidden: true }))
    await submit(power)
    assert.deepEqual(calls[0]!.operation, { kind: "custom", operation: { type: "enable", name: "hello" } })
    cleanup()
    const again = setup(ResponseSettings, "responses", responseData(off), { kind: "custom" } as object)
    await openAll(again.ui)
    const form = section(again.ui, "Response: hello")
    type(form, "Message text", "New reply")
    await submit(form)
    const { definition } = (
        again.calls[0]!.operation as { operation: { definition: { enabled: boolean; cooldownSeconds: number } } }
    ).operation
    assert.deepEqual([definition.enabled, definition.cooldownSeconds], [false, 30])
})
test("A removed command keeps its unsaved text for copying and blocks its saves, but not the section's switch", async () => {
    const data = responseData(hello)
    const { ui, calls, show } = setup(ResponseSettings, "responses", data, { kind: "custom" } as object)
    await openAll(ui)
    const form = section(ui, "Response: hello")
    type(form, "Message text", "Keep my unsaved reply")
    await show(data, { removedDefinitions: ["custom:hello"] })
    assert.equal((form.getByLabelText("Message text") as HTMLTextAreaElement).value, "Keep my unsaved reply")
    assert.ok(ui.getByText(/gone from the list/))
    // The revision move alone is no conflict, so there is nothing to review away
    assert.equal(form.queryByRole("button", { name: "Keep my draft after review", hidden: true }), null)
    assert.equal((form.getByRole("button", { name: "Save changes", hidden: true }) as HTMLButtonElement).disabled, true)
    await submit(form)
    assert.equal(calls.length, 0)
    const power = section(ui, "Custom commands")
    fireEvent.click(power.getByRole("checkbox", { hidden: true }))
    await submit(power)
    assert.deepEqual(calls[0]?.operation, { kind: "custom", operation: { type: "module", enabled: false } })
})
test("A command is deleted on the first click", async () => {
    const { ui, calls } = setup(ResponseSettings, "responses", responseData(hello))
    await openAll(ui)
    await clickOnce(section(ui, "Delete response: hello"), "Delete !hello")
    assert.deepEqual(calls[0]?.operation, { kind: "custom", operation: { type: "delete", name: "hello" } })
})
test("Trying a sentence trims spaces, respects the prefix and sends nothing, and the preview shows the command as typed", () => {
    const { ui, calls } = setup(ResponseSettings, "responses", responseData(), { prefix: "??" })
    const auto = section(ui, "Create autoresponder")
    choose(auto, "Answer when a message", "Is exactly this")
    type(auto, "Words", " Hello ")
    const sample = auto.getByLabelText("Try a sentence")
    const answers = (text: string, expected: RegExp) => {
        fireEvent.change(sample, { target: { value: text } })
        assert.ok(auto.getAllByRole("status", { hidden: true }).some((line) => expected.test(line.textContent ?? "")))
    }
    answers(" HELLO ", /NeonFlux answers this/)
    answers("hello Alex", /No answer to this/)
    choose(auto, "Answer when a message", "Contains these words")
    answers("hello Alex", /NeonFlux answers this/)
    answers(" ??hello Alex", /start with \?\? are commands/)
    const custom = section(ui, "Create custom command")
    type(custom, /^Command/, "Greet")
    type(custom, "Message text", "Hi {args}")
    const preview = within(custom.getByRole("region", { name: "Message preview", hidden: true }))
    assert.ok(preview.getByText("??greet everyone"))
    const untyped = () => custom.queryByLabelText("When nothing is typed after the command, say") as HTMLInputElement
    fireEvent.change(untyped(), { target: { value: "all {of} you" } })
    assert.equal((custom.getByLabelText("Message text") as HTMLTextAreaElement).value, "Hi {args|all of you}")
    assert.equal(untyped().value, "all of you")
    assert.ok(preview.getByText("??greet everyone") && !preview.queryByText(/\{args/))
    fireEvent.change(untyped(), { target: { value: "" } })
    assert.equal((custom.getByLabelText("Message text") as HTMLTextAreaElement).value, "Hi {args}")
    type(custom, "Message text", "Hi")
    assert.equal(untyped(), null)
    assert.deepEqual(calls, [])
})

const saved = {
    kind: "template" as const,
    name: "welcome",
    revision: 9,
    content: { content: "Hello" },
    canonicalContent: { content: "Hello" },
    createdAt: 1,
    updatedAt: 2,
}
test("Editing a saved message keeps the parts nobody touched and names the exact version it changes", async () => {
    const embed = { description: "Info", fields: [{ name: "A", value: "B", inline: true }] }
    const { ui, calls } = setup(PublishingSettings, "publishing", {
        settings: { enabled: true },
        drafts: [{ ...saved, content: { content: "Before", embed } }],
    })
    await openAll(ui)
    const form = section(ui, "Template: welcome")
    type(form, "Message text", "After")
    await submit(form)
    assert.deepEqual(calls[0]?.operation, {
        type: "draft-set",
        kind: "template",
        name: "welcome",
        expectedRevision: 9,
        content: { content: "After", embed },
    })
})
test("A saved message is copied under a new name and deleted on the first click", async () => {
    const { ui, calls } = setup(PublishingSettings, "publishing", { settings: { enabled: true }, drafts: [saved] })
    await openAll(ui)
    const copy = section(ui, "Clone: welcome")
    type(copy, "Name of the copy", "welcome-back")
    await submit(copy)
    assert.deepEqual(calls[0]?.operation, {
        type: "draft-clone",
        kind: "template",
        name: "welcome",
        expectedRevision: 9,
        toKind: "template",
        toName: "welcome-back",
    })
    cleanup()
    const again = setup(PublishingSettings, "publishing", { settings: { enabled: true }, drafts: [saved] })
    await openAll(again.ui)
    await clickOnce(section(again.ui, "Delete template: welcome"), "Delete")
    assert.deepEqual(again.calls[0]?.operation, {
        type: "draft-delete",
        kind: "template",
        name: "welcome",
        expectedRevision: 9,
    })
})
test("A sent post is replaced, an unclear one is settled and a finished one forgotten, while posts of other features stay out", async () => {
    const attempt = {
        sourceId: "src",
        actorId: "99",
        botId: "1",
        action: "send" as const,
        channelId: "123",
        dispatchExpiresAt: 180001,
        nativeDeadlineMs: 5000,
        createdAt: 1,
    }
    const post = (
        postNo: number,
        generation: number,
        outcome: "sent" | "uncertain",
        text: string,
        more: object = {},
    ) => ({
        postNo,
        generation,
        channelId: "123",
        botId: "1",
        attempt: {
            ...attempt,
            attemptId: `attempt-${postNo}`,
            postNo,
            generation,
            content: { content: text },
            canonicalContent: { content: text },
            outcome,
            ...more,
        },
        outcome,
        createdAt: 1,
        updatedAt: 2,
        ...more,
    })
    const { ui, calls } = setup(PublishingSettings, "publishing", {
        settings: { enabled: true },
        drafts: [{ ...saved, kind: "draft", name: "announcement", revision: 2 }],
        posts: [
            post(10, 1, "sent", "Old", { messageId: "888" }),
            post(11, 2, "uncertain", "Maybe"),
            post(12, 1, "sent", "From a schedule", {
                messageId: "889",
                consumer: { type: "suggestion", suggestionNo: 1 },
            }),
        ] as unknown as NonNullable<Data["publishing"]["posts"]>,
    })
    await openAll(ui)
    assert.equal(ui.queryByText("From a schedule"), null)
    const replace = section(ui, "Edit post #10")
    await submit(replace)
    assert.equal(calls.length, 0)
    assert.match(alertOf(replace), /Choose a saved message/)
    type(
        replace,
        "Replace it with a saved message",
        JSON.stringify({ kind: "draft", name: "announcement", revision: 2 }),
    )
    await submit(replace)
    assert.deepEqual(calls[0]?.operation, {
        type: "edit",
        kind: "draft",
        name: "announcement",
        expectedRevision: 2,
        postNo: 10,
        expectedGeneration: 1,
    })
    const settle = section(ui, "Resolve outcome for post #11")
    type(settle, "Is the message in the channel?", "sent")
    assert.ok(settle.getByLabelText("Message ID"))
    assert.equal(ui.queryByRole("region", { name: "Forget post #11", hidden: true }), null)
    cleanup()
    const again = setup(PublishingSettings, "publishing", {
        settings: { enabled: true },
        drafts: [],
        posts: [
            post(10, 1, "sent", "Old", { messageId: "888" }),
            post(11, 2, "uncertain", "Maybe"),
        ] as unknown as NonNullable<Data["publishing"]["posts"]>,
    })
    await openAll(again.ui)
    const answer = section(again.ui, "Resolve outcome for post #11")
    type(answer, "Is the message in the channel?", "sent")
    await submit(answer)
    assert.equal(again.calls.length, 0)
    type(answer, "Message ID", "999")
    await submit(answer)
    assert.deepEqual(again.calls[0]?.operation, {
        type: "resolve",
        postNo: 11,
        expectedGeneration: 2,
        outcome: "sent",
        messageId: "999",
    })
    cleanup()
    const last = setup(PublishingSettings, "publishing", {
        settings: { enabled: true },
        drafts: [],
        posts: [post(10, 1, "sent", "Old", { messageId: "888" })] as unknown as NonNullable<
            Data["publishing"]["posts"]
        >,
    })
    await openAll(last.ui)
    await clickOnce(section(last.ui, "Forget post #10"), "Forget it, keep the message")
    assert.deepEqual(last.calls[0]?.operation, { type: "forget", postNo: 10, expectedGeneration: 1 })
    cleanup()
    // A check found the message of a post whose send got no answer, so nothing is left to answer
    const found = post(11, 2, "uncertain", "Maybe", { messageId: "999" }),
        checked = setup(PublishingSettings, "publishing", {
            settings: { enabled: true },
            drafts: [{ ...saved, kind: "draft", name: "announcement", revision: 2 }],
            posts: [
                { ...found, attempt: { ...found.attempt, resolution: { matched: "intended" } } },
            ] as unknown as NonNullable<Data["publishing"]["posts"]>,
        })
    await openAll(checked.ui)
    assert.equal(checked.ui.queryByText(/to check$/), null)
    assert.ok(checked.ui.getByText("Sent"))
    assert.equal(checked.ui.queryByRole("region", { name: "Resolve outcome for post #11", hidden: true }), null)
    assert.ok(section(checked.ui, "Edit post #11"))
    assert.ok(section(checked.ui, "Forget post #11"))
})

const withCategory = {
    ...catalog,
    channels: [...catalog.channels, { id: "789", name: "🎫 Tickets", type: 4 }],
}
type Category = Data["tickets"]["categories"][number]
const help: Category = {
    name: "help",
    revision: 3,
    enabled: true,
    visibility: "private",
    description: "Help",
    parentId: null,
    supportRoleIds: [],
    questions: ["What happened?"],
    cannedReplies: [],
}
const helpPanel = { categoryName: "help", channelId: "123", messageId: "777", createdAt: 1 }
const ticketData = (categories: Category[] = [help], more: Partial<Data["tickets"]> = {}): Data["tickets"] => ({
    settings: { enabled: true, retentionDays: 7 },
    categories,
    ...more,
})
test("The ticket switch keeps how long closed tickets are stored, and that is saved apart from it", async () => {
    const { ui, calls } = setup(TicketSettings, "tickets", ticketData())
    await openAll(ui)
    const power = section(ui, "Tickets")
    fireEvent.click(power.getByRole("checkbox", { hidden: true }))
    await submit(power)
    assert.deepEqual(calls[0]?.operation, { type: "settings", enabled: false, retentionDays: 7 })
    cleanup()
    const again = setup(TicketSettings, "tickets", ticketData())
    await openAll(again.ui)
    const closed = section(again.ui, "Closed tickets")
    choose(closed, "Keep what was written in a closed ticket for", "90 days")
    await submit(closed)
    assert.deepEqual(again.calls[0]?.operation, { type: "settings", enabled: true, retentionDays: 90 })
})
test("Editing a ticket category sends only what changed, and leaves its posted message to the bot", async () => {
    const { ui, calls, settle } = setup(TicketSettings, "tickets", ticketData([help], { panels: [helpPanel] }), {
        catalog: withCategory,
    })
    await openAll(ui)
    const form = section(ui, "Ticket category: help")
    type(form, /^Questions to ask first/, "What do you need?")
    pick(form, "Team roles", "sup")
    pick(form, "Where new tickets open", "tckt")
    type(form, "What it is for", "Ask the team")
    // A category from before the setting mentions nobody until someone turns it on
    fireEvent.click(form.getByRole("checkbox", { name: "Mention the team in a new ticket", hidden: true }))
    await submit(form)
    const patch = {
        description: "Ask the team",
        supportRoleIds: ["55"],
        mentionSupport: true,
        questions: ["What do you need?"],
        parentId: "789",
    }
    assert.deepEqual(calls[0]?.operation, { type: "category-update", name: "help", expectedRevision: 3, patch })
    await settle(ticketData([{ ...help, ...patch, revision: 4 }], { panels: [helpPanel] }))
    assert.equal(calls.length, 1, "the bot writes the new text into the message it posted")
})
test("A ticket category someone else changed in the meantime is not written over", async () => {
    const { ui, calls, show } = setup(TicketSettings, "tickets", ticketData())
    await openAll(ui)
    const form = section(ui, "Ticket category: help")
    type(form, "What it is for", "Mine")
    await show(ticketData([{ ...help, description: "Theirs", revision: 4 }]))
    await submit(form)
    assert.equal(calls.length, 0)
    assert.match(alertOf(form), /Changed elsewhere/)
})
test("The ticket form shows the open ticket as its member, the team and everyone else see it", async () => {
    const { ui } = setup(TicketSettings, "tickets", ticketData())
    await openAll(ui)
    const form = section(ui, "Ticket category: help"),
        room = within(form.getByRole("region", { name: "An open ticket", hidden: true })),
        look = (who: string) => {
            fireEvent.click(room.getByRole("radio", { name: who, hidden: true }))
            return room.getByText(/ticket #12$/).closest("[aria-hidden]") === null
        }
    assert.deepEqual([look("Alex"), look("Team"), look("Others")], [true, true, false])
    fireEvent.click(form.getByRole("radio", { name: "Everyone", hidden: true }))
    assert.equal(look("Others"), true, "Everyone sees a ticket that everyone can read")
})
test("A new ticket category gets its questions and its message from the same form, and the first one turns tickets on", async () => {
    const off = { settings: { enabled: false, retentionDays: 7 } }
    const { ui, calls, settle } = setup(TicketSettings, "tickets", ticketData([], off))
    const form = section(ui, "Create ticket category")
    type(form, "Name", "Help")
    type(form, "What it is for", "Help")
    type(form, /^Questions to ask first/, "What happened?")
    pick(form, "Channel with the ticket message", "wel")
    const [panel, questions] = form.getAllByRole("region", { name: "Message preview", hidden: true })
    assert.match(panel!.textContent ?? "", /Help tickets.*React with 🎫 to open a ticket/s)
    assert.match(questions!.textContent ?? "", /What happened\?.*Question 1 of 1/s)
    await submit(form)
    assert.deepEqual(calls.at(-1)?.operation, {
        type: "category-create",
        name: "help",
        description: "Help",
        visibility: "private",
        supportRoleIds: [],
        mentionSupport: true,
        parentId: null,
    })
    await settle(ticketData([{ ...help, revision: 1, questions: [] }], off))
    assert.deepEqual(calls.at(-1)?.operation, {
        type: "category-update",
        name: "help",
        expectedRevision: 1,
        patch: { questions: ["What happened?"] },
    })
    await settle(ticketData([{ ...help, revision: 2 }], off))
    assert.deepEqual(calls.at(-1)?.operation, { type: "panel-post", categoryName: "help", channelId: "123" })
    await settle(ticketData([{ ...help, revision: 2 }], { ...off, panels: [helpPanel] }))
    assert.deepEqual(calls.at(-1)?.operation, { type: "settings", enabled: true, retentionDays: 7 })
    assert.equal(calls.length, 4)
})
test("A category whose message could not be posted says why, and a second try does not create it again", async () => {
    const { ui, calls, settle } = setup(TicketSettings, "tickets", ticketData([{ ...help, name: "other" }]))
    const other = { ...help, name: "other" },
        form = section(ui, "Create ticket category")
    type(form, "Name", "help")
    pick(form, "Channel with the ticket message", "wel")
    await submit(form)
    const made = { ...help, revision: 1, questions: [] }
    await settle(ticketData([other, made]))
    assert.equal(calls.at(-1)?.operation.type, "panel-post")
    await settle(ticketData([other, made]), "failed", "NeonFlux may not post in that channel")
    assert.match(alertOf(form), /may not post in that channel/)
    await submit(form)
    assert.deepEqual(
        calls.map((call) => call.operation.type),
        ["category-create", "panel-post", "panel-post"],
    )
})
test("A ticket category saves 25 questions, and its message is posted again or taken down", async () => {
    const questions = Array.from({ length: 25 }, (_, index) => `Question ${index + 1}`),
        data = ticketData([{ ...help, questions }], { panels: [helpPanel] })
    const { ui, calls } = setup(TicketSettings, "tickets", data)
    await openAll(ui)
    const form = section(ui, "Ticket category: help"),
        next = [...questions.slice(0, 24), "Last question"]
    type(form, /^Questions to ask first/, next.join("\n"))
    await submit(form)
    assert.deepEqual((calls[0]?.operation as { patch: object }).patch, { questions: next })
    cleanup()
    const again = setup(TicketSettings, "tickets", data)
    await openAll(again.ui)
    await clickOnce(section(again.ui, "Reaction panel: help"), "Replace the old message")
    assert.deepEqual(again.calls[0]?.operation, { type: "panel-post", categoryName: "help", channelId: "123" })
    cleanup()
    const down = setup(TicketSettings, "tickets", data)
    await openAll(down.ui)
    const edit = section(down.ui, "Ticket category: help")
    fireEvent.click(edit.getByRole("button", { name: /Remove .*Welcome/, hidden: true }))
    await submit(edit)
    assert.deepEqual(down.calls[0]?.operation, { type: "panel-remove", categoryName: "help" })
})
test("Ready answers follow a saved message, are removed by name, and 20 of them still leave room for another", async () => {
    const cannedReplies = Array.from({ length: 20 }, (_, index) => ({
        name: `reply${index}`,
        templateName: "answer",
        templateRevision: 1,
        content: { content: "Synthetic reply" },
    }))
    const { ui, calls } = setup(TicketSettings, "tickets", ticketData([{ ...help, cannedReplies }]))
    await openAll(ui)
    await openAll(ui)
    const add = section(ui, "Add canned reply: help")
    pick(add, "Saved message to add", "wel")
    await submit(add)
    assert.deepEqual(calls[0]?.operation, {
        type: "canned-set",
        name: "help",
        expectedRevision: 3,
        cannedName: "welcome",
        templateName: "welcome",
        expectedTemplateRevision: 9,
    })
    cleanup()
    const again = setup(TicketSettings, "tickets", ticketData([{ ...help, cannedReplies }]))
    await openAll(again.ui)
    await openAll(again.ui)
    await clickOnce(section(again.ui, "Remove canned reply: help/reply3"), "Remove answer")
    assert.deepEqual(again.calls[0]?.operation, {
        type: "canned-remove",
        name: "help",
        expectedRevision: 3,
        cannedName: "reply3",
    })
})
test("A ticket category is deleted on the first click", async () => {
    const { ui, calls } = setup(TicketSettings, "tickets", ticketData())
    await openAll(ui)
    await clickOnce(section(ui, "Delete ticket category: help"), "Delete category")
    assert.deepEqual(calls[0]?.operation, { type: "category-delete", name: "help", expectedRevision: 3 })
})

const suggestionSettings: Data["suggestions"]["settings"] = {
    enabled: true,
    revision: 3,
    suggestions: 0,
    voters: 0,
    staffReceipts: 0,
    memberReceipts: 0,
    dirty: 0,
    blocked: 0,
}
test("The first suggestion channel is checked against the server owner, not the person signed in, and turns suggestions on", async () => {
    const settings = { ...suggestionSettings, enabled: false }
    const { ui, calls, settle } = setup(SuggestionSettings, "suggestions", { settings })
    const form = section(ui, "Suggestion destination")
    // A forum is offered too, where each suggestion becomes a post
    pick(form, "Channel", "ide")
    await submit(form)
    assert.deepEqual(calls[0]?.operation, { type: "configure", expectedRevision: 3, channelId: "321", ownerId: "99" })
    await settle({ settings: { ...settings, channelId: "321", revision: 4 } })
    assert.deepEqual(calls[1]?.operation, { type: "settings", expectedRevision: 4, enabled: true })
})
test("Moving suggestions leaves their switch alone, and taking the channel away says what follows before it is saved", async () => {
    const settings = { ...suggestionSettings, channelId: "321", enabled: false }
    const { ui, calls, settle } = setup(SuggestionSettings, "suggestions", { settings })
    const form = section(ui, "Suggestion destination")
    pick(form, "Channel", "cal")
    await submit(form)
    await settle({ settings: { ...settings, channelId: "456", revision: 4 } })
    assert.deepEqual(
        calls.map((call) => call.operation),
        [{ type: "configure", expectedRevision: 3, channelId: "456", ownerId: "99" }],
    )
    cleanup()
    const clear = setup(SuggestionSettings, "suggestions", { settings })
    const gone = section(clear.ui, "Suggestion destination")
    fireEvent.click(gone.getByRole("button", { name: /Remove .*Ideas/, hidden: true }))
    assert.ok(gone.getByText(/suggestions turn off/))
    await submit(gone)
    assert.deepEqual(clear.calls[0]?.operation, { type: "configure", expectedRevision: 3, channelId: null })
})
test("A suggestion's status needs a reason, and only a closed one can be deleted, once confirmed", async () => {
    const row = {
        suggestionNo: 1,
        revision: 1,
        authorId: "88",
        channelId: "123",
        text: "Add dark theme",
        state: "under-review" as const,
        up: 4,
        down: 1,
        voters: 5,
        desiredRevision: 1,
        publishedRevision: 1,
        cardGeneration: 1,
        cardState: "current" as const,
        cardStale: false,
        forgetting: false,
        createdAt: 1,
        updatedAt: 2,
    }
    const data = {
        settings: { ...suggestionSettings, channelId: "123" },
        suggestions: [
            row,
            { ...row, suggestionNo: 2, revision: 3, text: "Shipped idea", state: "completed" as const, reason: "Done" },
        ],
    }
    const { ui, calls } = setup(SuggestionSettings, "suggestions", data)
    await openAll(ui)
    assert.equal(ui.queryByRole("region", { name: "Forget suggestion #1", hidden: true }), null)
    const status = section(ui, "Update status for suggestion #1")
    choose(status, "What happens with it", "Planned")
    await submit(status)
    assert.equal(calls.length, 0)
    type(status, /^Why/, "Reviewing")
    await submit(status)
    assert.deepEqual(calls[0]?.operation, {
        type: "status",
        suggestionNo: 1,
        expectedRevision: 1,
        state: "planned",
        reason: "Reviewing",
    })
    cleanup()
    const again = setup(SuggestionSettings, "suggestions", data)
    await openAll(again.ui)
    const forget = section(again.ui, "Forget suggestion #2")
    await submit(forget)
    assert.equal(again.calls.length, 0)
    fireEvent.click(forget.getByRole("checkbox", { hidden: true }))
    await submit(forget)
    assert.deepEqual(again.calls[0]?.operation, {
        type: "forget",
        suggestionNo: 2,
        expectedRevision: 3,
        confirm: true,
    })
})

const at = (localMinute: string, offsetMinutes = 0) => Date.parse(`${localMinute}:00Z`) - offsetMinutes * 60000
const planned = (localMinute: string, offsetMinutes = 0) => ({
    localMinute,
    offsetMinutes,
    dueAt: at(localMinute, offsetMinutes),
})
type Schedule = Data["schedules"]["schedules"][number]
const weekly: Schedule = {
    scheduleNo: 7,
    name: "weekly",
    revision: 2,
    planRevision: 2,
    createdBy: "99",
    channelId: "456",
    source: { kind: "template", name: "welcome", revision: 9 },
    content: { content: "Weekly digest" },
    canonicalContent: { content: "Weekly digest" },
    calendar: {
        localMinute: "2030-01-10T09:00",
        zone: "UTC",
        fold: "reject",
        recurrence: { type: "weekly", interval: 1 },
        dates: [planned("2030-01-10T09:00")],
    },
    enabled: true,
    cancelled: false,
    activatedAt: 1,
    createdAt: 1,
    updatedAt: 2,
}
const scheduleData = (schedules: Schedule[] = [weekly], enabled = true): Data["schedules"] => ({
    settings: { enabled, revision: 1, activatedAt: 1 },
    schedules,
})
const civil = { localMinute: "2030-01-10T09:00", zone: "UTC", fold: "earlier" }

test("A new schedule is made from the chosen message, starts by itself, and the first one turns scheduling on", async () => {
    const { ui, calls, settle } = setup(ScheduleSettings, "schedules", scheduleData([], false))
    const form = section(ui, "Create schedule")
    pick(form, "Message", "wel")
    pick(form, "Channel", "cal")
    type(form, /^When/, "2030-01-10T09:00")
    pick(form, "Time zone", "UTC")
    choose(form, "How often", "Every week")
    assert.equal(
        within(form.getByRole("list", { name: "Next posts", hidden: true })).getAllByRole("listitem", { hidden: true })
            .length,
        3,
    )
    await submit(form)
    // Only the civil time goes out. The bot resolves the dates and proves who asked
    assert.deepEqual(calls[0]?.operation, {
        type: "create",
        name: "welcome",
        source: { kind: "template", name: "welcome", revision: 9 },
        channelId: "456",
        calendar: { ...civil, recurrence: { type: "weekly", interval: 1 } },
    })
    const made = { ...weekly, scheduleNo: 1, name: "welcome", revision: 1, enabled: false }
    await settle(scheduleData([made], false))
    assert.deepEqual(calls[1]?.operation, { type: "enable", scheduleNo: 1, expectedRevision: 1 })
    await settle(scheduleData([{ ...made, enabled: true, revision: 2 }], false))
    assert.deepEqual(calls[2]?.operation, { type: "settings", expectedRevision: 1, enabled: true })
})
test("A first schedule that runs before scheduling could be turned on is finished by another try", async () => {
    const { ui, calls, settle } = setup(ScheduleSettings, "schedules", scheduleData([], false))
    const form = section(ui, "Create schedule")
    pick(form, "Message", "welcome")
    pick(form, "Channel", "wel")
    type(form, /^When/, "2030-01-10T20:00")
    await submit(form)
    const made = { ...weekly, scheduleNo: 1, name: "welcome", revision: 1, enabled: false },
        started = { ...made, enabled: true, revision: 2 }
    await settle(scheduleData([made], false))
    await settle(scheduleData([started], false))
    await settle(scheduleData([started], false), "failed", "The bot was offline")
    await submit(form)
    assert.deepEqual(
        calls.map(({ operation }) => operation.type),
        ["create", "enable", "settings", "settings"],
    )
})
test("While scheduling is off on purpose, a new schedule says so and does not start the others", async () => {
    const { ui, calls, settle } = setup(ScheduleSettings, "schedules", scheduleData([weekly], false))
    const form = section(ui, "Create schedule")
    assert.ok(ui.getByText(/Scheduling is off/))
    pick(form, "Message", "wel")
    pick(form, "Channel", "cal")
    type(form, /^When/, "2030-01-10T09:00")
    await submit(form)
    const made = { ...weekly, scheduleNo: 8, name: "welcome", revision: 1, enabled: false }
    await settle(scheduleData([weekly, made], false))
    await settle(scheduleData([weekly, { ...made, enabled: true, revision: 2 }], false))
    assert.deepEqual(
        calls.map((call) => call.operation.type),
        ["create", "enable"],
    )
})
test("Changing a schedule's message, channel and time saves each part on the version the one before it left", async () => {
    const { ui, calls, settle } = setup(ScheduleSettings, "schedules", scheduleData())
    await openAll(ui)
    const form = section(ui, "Schedule weekly")
    pick(form, "Channel", "wel")
    type(form, /^When/, "2030-01-10T10:00")
    await submit(form)
    assert.deepEqual(calls[0]?.operation, {
        type: "destination",
        scheduleNo: 7,
        expectedRevision: 2,
        channelId: "123",
    })
    await settle(scheduleData([{ ...weekly, channelId: "123", revision: 3 }]))
    assert.deepEqual(calls[1]?.operation, {
        type: "calendar",
        scheduleNo: 7,
        expectedRevision: 3,
        calendar: {
            localMinute: "2030-01-10T10:00",
            zone: "UTC",
            fold: "reject",
            recurrence: { type: "weekly", interval: 1 },
        },
    })
})
test("A time that is over is refused before it is sent, and shows no next post", async () => {
    const { ui, calls } = setup(ScheduleSettings, "schedules", scheduleData([], true))
    const form = section(ui, "Create schedule")
    pick(form, "Message", "wel")
    pick(form, "Channel", "cal")
    type(form, /^When/, "2020-01-10T09:00")
    pick(form, "Time zone", "UTC")
    assert.equal(form.queryByRole("list", { name: "Next posts", hidden: true }), null)
    await submit(form)
    assert.equal(calls.length, 0)
    assert.match(alertOf(form), /That time is over/)
})
test("A finished schedule says what became of its last post", async () => {
    const done = (state: "sent" | "failed"): Schedule =>
        ({
            ...weekly,
            calendar: { ...weekly.calendar, recurrence: { type: "none" }, dates: [planned("2026-01-10T09:00")] },
            deliveries: [
                {
                    localMinute: "2026-01-10T09:00",
                    dueAt: at("2026-01-10T09:00"),
                    state,
                    ...(state === "failed" ? { reason: "permission" } : {}),
                },
            ],
        }) as Schedule
    const failed = setup(ScheduleSettings, "schedules", scheduleData([done("failed")]))
    await openAll(failed.ui)
    assert.equal(failed.ui.queryByText("All sent"), null)
    assert.ok(failed.ui.getByText(/The last post was not sent\. NeonFlux may not post in that channel/))
    cleanup()
    const sent = setup(ScheduleSettings, "schedules", scheduleData([done("sent")]))
    assert.ok(sent.ui.getByText("All sent"))
})
test("Commands of a feature that is off read as off, and the feature can be turned on beside them", async () => {
    const off = { ...responseData(hello), settings: { customEnabled: false, autoEnabled: true } }
    const { ui, calls } = setup(ResponseSettings, "responses", off, {}, true)
    const summary = ui.getByText("!hello").closest("summary")!
    assert.match(summary.textContent!, /Off/)
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Turn on" }))
    })
    assert.deepEqual(calls[0]?.operation, { kind: "custom", operation: { type: "module", enabled: true } })
})
test("A repeat that started goes on from its next date, and one with no post left asks for a new end", async () => {
    const counted = {
        ...weekly,
        calendar: { ...weekly.calendar, recurrence: { type: "weekly" as const, interval: 1, count: 5 } },
    }
    const { ui, show } = setup(
        ScheduleSettings,
        "schedules",
        scheduleData([{ ...counted, resume: { localMinute: "2030-01-24T09:00", count: 3 } }]),
    )
    await openAll(ui)
    const form = section(ui, "Schedule weekly")
    assert.equal((form.getByLabelText(/^When/) as HTMLInputElement).value, "2030-01-24T09:00")
    assert.equal((form.getByLabelText("Number of posts") as HTMLInputElement).value, "3")
    await show(scheduleData([{ ...counted, resume: { localMinute: "2030-02-14T09:00", count: 0 } }]))
    assert.ok(ui.getByText(/Choose how it ends/))
    assert.equal(form.queryByLabelText("Number of posts"), null)
})
test("A saved schedule shows its own copy of the message and its stored dates, with the schedule's time when it differs", async (context) => {
    const dates = [planned("2027-01-10T09:00", 60), planned("2027-07-10T09:00", 120), planned("2027-12-10T09:00", -330)]
    context.mock.method(Date, "now", () => dates[1]!.dueAt - 1)
    const { ui } = setup(
        ScheduleSettings,
        "schedules",
        scheduleData([
            {
                ...weekly,
                calendar: { ...weekly.calendar, zone: "Europe/Paris", dates: [dates[0]!] },
                // Later dates the backend added, which the calendar's first dates do not hold
                upcoming: dates.slice(1),
            },
        ]),
    )
    assert.equal(ui.queryByText("Weekly digest"), null, "nothing mounts until it is opened")
    await openAll(ui)
    const form = section(ui, "Schedule weekly")
    const preview = within(form.getByRole("region", { name: "Message preview", hidden: true }))
    assert.ok(preview.getByText("Weekly digest"))
    const rows = within(form.getByRole("list", { name: "Next posts", hidden: true })).getAllByRole("listitem", {
        hidden: true,
    })
    assert.deepEqual(
        rows.map((row) => row.querySelector("time")?.dateTime),
        dates.slice(1).map((date) => new Date(date.dueAt).toISOString()),
    )
    // No machine is at both offsets, so at least one of the two also names the schedule's own time
    assert.ok(rows.some((row) => /09:00 in Paris/.test(row.textContent ?? "")))
})
test("Clearing past posts takes ticked and typed ones once each, and never the whole schedule by accident", async () => {
    const schedule = {
        ...weekly,
        cancelled: true,
        enabled: false,
        deliveries: [
            { occurrenceNo: 10, localMinute: "2026-10-01T10:00", state: "sent" as const },
            { occurrenceNo: 11, localMinute: "2026-10-08T10:00", state: "queued" as const },
        ],
    } as Schedule
    const { ui, calls } = setup(ScheduleSettings, "schedules", scheduleData([schedule]))
    await openAll(ui)
    const form = section(ui, "End schedule weekly")
    choose(form, "What should happen", "Only clear some past posts")
    fireEvent.click(form.getByLabelText("This cannot be undone"))
    await submit(form)
    assert.equal(calls.length, 0)
    assert.match(alertOf(form), /Choose at least one post/)
    assert.equal((form.getByLabelText(/#11/) as HTMLInputElement).disabled, true)
    type(form, "Older ones, by number", "0, nope")
    await submit(form)
    assert.equal(calls.length, 0)
    fireEvent.click(form.getByLabelText(/#10/))
    type(form, "Older ones, by number", "10, 15 18")
    await submit(form)
    assert.deepEqual(calls[0]?.operation, {
        type: "forget",
        scheduleNo: 7,
        expectedRevision: 2,
        confirm: "forget",
        occurrenceNos: [10, 15, 18],
    })
})
test("Deleting a running schedule needs a tick, stops it first and then forgets it", async () => {
    const { ui, calls, settle } = setup(ScheduleSettings, "schedules", scheduleData())
    await openAll(ui)
    const form = section(ui, "End schedule weekly")
    choose(form, "What should happen", "Stop and delete it")
    await submit(form)
    assert.equal(calls.length, 0)
    fireEvent.click(form.getByLabelText("This cannot be undone"))
    await submit(form)
    assert.deepEqual(calls[0]?.operation, { type: "cancel", scheduleNo: 7, expectedRevision: 2 })
    const stopped: SchedulesDefinition = { ...weekly, enabled: false, cancelled: true, revision: 3 }
    await settle(scheduleData([stopped]))
    assert.deepEqual(calls[1]?.operation, {
        type: "forget",
        scheduleNo: 7,
        expectedRevision: 3,
        confirm: "forget",
    })
})
