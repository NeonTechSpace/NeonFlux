import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { ConvexError } from "convex/values"
import { JSDOM } from "jsdom"
import { createElement, useState } from "react"
import type { ConvexReactClient } from "convex/react"
import type { PublishingDraft } from "@neonflux/contracts/publishing"
import type { DashboardMessageJob } from "@neonflux/backend/dashboard-contracts"
import { MessageBuilder, MessagePreview, safeHttpsUrl } from "../src/message-builder.tsx"
import { FluxerMarkdown, FluxerMessagePreview, hasVisibleEmbed } from "../src/fluxer-preview.tsx"
import { mentionText } from "../src/mentions.ts"
import { Messages, MessagesSection } from "../src/messages.tsx"
import { SavedMessageSend } from "../src/saved-message-send.tsx"
import { DraftScopeProvider } from "../src/drafts.ts"
import { SearchPicker, fuzzyOptions } from "../src/search-picker.tsx"
import {
    importMessage,
    validateMessage,
    validateResponseMessage,
    responseMessage,
    responseReplyMessage,
} from "../src/message-content.ts"
import { publicationChannels, selectableRoles } from "../src/catalog-options.ts"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
const { render, fireEvent, cleanup, act, within } = await import("@testing-library/react")
afterEach(() => {
    cleanup()
    dom.window.sessionStorage.clear()
})
const catalog = { serverId: "2", roles: [], channels: [{ id: "123", name: "Announcements", type: 0 }] }

test("Channel search ignores capitalization and emoji presentation while preserving original names", () => {
    const options = [
        { id: "12345", name: "📢 Announcements" },
        { id: "67890", name: "☀️ Summer Café" },
        { id: "24680", name: "🏳️\u200d🌈 Community" },
    ]
    assert.deepEqual(fuzzyOptions(options, "ANNOUNCE"), [options[0]])
    assert.deepEqual(fuzzyOptions(options, "📢 ANCM"), [options[0]])
    assert.deepEqual(fuzzyOptions(options, "☀ SUMMER CAFE\u0301"), [options[1]])
    assert.deepEqual(fuzzyOptions(options, "🏳\u200d🌈 COMMUNITY"), [options[2]])
    assert.deepEqual(fuzzyOptions(options, "123"), [options[0]])
    // A channel or role as people write it, or as Fluxer copies it
    assert.deepEqual(fuzzyOptions(options, "#announce"), [options[0]])
    assert.deepEqual(fuzzyOptions(options, "@summer"), [options[1]])
    assert.deepEqual(fuzzyOptions(options, " <#123> "), [options[0]])
    assert.deepEqual(fuzzyOptions(options, "#"), options)
    const selected: string[][] = []
    const ui = render(
        createElement(SearchPicker, {
            label: "Channel",
            options,
            value: [],
            onChange: (value) => selected.push(value),
        }),
    )
    const input = ui.getByRole("combobox", { name: "Channel" })
    fireEvent.change(input, { target: { value: "📢 ANN" } })
    assert.ok(ui.getByRole("option", { name: "📢 Announcements" }))
    fireEvent.keyDown(input, { key: "Enter" })
    assert.deepEqual(selected, [["12345"]])
})

test("Choices show an ID only to tell equal names apart or when someone looks for one", () => {
    const ui = render(
        createElement(SearchPicker, {
            label: "Choice",
            options: [
                { id: JSON.stringify({ kind: "template", name: "welcome", revision: 9 }), name: "welcome" },
                { id: "Europe/Berlin", name: "Europe/Berlin" },
                { id: "1001", name: "general" },
                { id: "1002", name: "news" },
                { id: "1003", name: "news" },
            ],
            value: [],
            onChange: () => {},
        }),
    )
    const input = ui.getByRole("combobox")
    const shown = () => ui.getAllByRole("option").map((option) => option.getAttribute("aria-label"))
    fireEvent.click(input)
    assert.deepEqual(shown(), ["welcome", "Europe/Berlin", "general", "news 1002", "news 1003"])
    fireEvent.change(input, { target: { value: "1001" } })
    assert.deepEqual(shown(), ["general 1001"])
})

test("Fuzzy server choices support keyboard selection and Escape without changing the selection", () => {
    const options = [
        { id: "2", name: "NeonFlux community" },
        { id: "3", name: "Testing server" },
    ]
    assert.deepEqual(fuzzyOptions(options, "nfx"), [options[0]])
    const selected: string[][] = []
    const ui = render(
        createElement(SearchPicker, {
            label: "Server",
            options,
            value: ["2"],
            onChange: (value) => selected.push(value),
        }),
    )
    const input = ui.getByRole("combobox", { name: "Server" })
    fireEvent.change(input, { target: { value: "tsrv" } })
    fireEvent.keyDown(input, { key: "Escape" })
    assert.deepEqual(selected, [])
    assert.equal(input.getAttribute("aria-expanded"), "false")
    fireEvent.keyDown(input, { key: "ArrowDown" })
    fireEvent.keyDown(input, { key: "Enter" })
    assert.deepEqual(selected, [["3"]])
})

test("JSON import preserves the complete content contract and rejects unsupported keys and limits", () => {
    const content = {
        content: "Hello",
        embed: {
            title: "News",
            description: "Details",
            url: "https://example.com",
            color: 42,
            timestamp: "2026-10-05T10:00:00Z",
            author: { name: "Team", url: "https://example.com", iconUrl: "https://example.com/icon.png" },
            footer: { text: "Footer", iconUrl: "https://example.com/footer.png" },
            image: { url: "https://example.com/image.png", description: "Image" },
            thumbnail: { url: "https://example.com/thumbnail.png", description: "Thumbnail" },
            fields: [{ name: "A", value: "B", inline: true }],
        },
    }
    assert.deepEqual(importMessage(JSON.stringify(content)), content)
    assert.throws(() => importMessage('{"content":"hello","embeds":[]}'), /cannot have/)
    assert.throws(() => validateMessage({ content: "a".repeat(2001) }), /2000/)
    assert.throws(
        () =>
            validateMessage({
                content: "",
                embed: { fields: Array.from({ length: 26 }, () => ({ name: "a", value: "b" })) },
            }),
        /25 fields/,
    )
    assert.throws(
        () =>
            validateMessage({
                content: "",
                embed: { title: "a".repeat(256), description: "b".repeat(4096), footer: { text: "c".repeat(2048) } },
            }),
        /6000/,
    )
    assert.throws(() => validateMessage({ content: "", embed: { image: { url: "javascript:alert(1)" } } }), /http/)
    assert.throws(() => validateMessage({ content: "", embed: { timestamp: "2026-02-30T10:00:00Z" } }), /date/)
})

test("Catalog options exclude everyone, voice channels, and categories from role and publication controls", () => {
    const source = {
        serverId: "2",
        roles: [
            { id: "2", name: "@everyone", position: 0 },
            { id: "3", name: "Member", position: 1 },
        ],
        channels: [
            { id: "10", name: "Text", type: 0 },
            { id: "11", name: "Announcements", type: 5 },
            { id: "12", name: "Voice", type: 2 },
            { id: "13", name: "Category", type: 4 },
        ],
    }
    assert.deepEqual(
        selectableRoles(source).map((role) => role.id),
        ["3"],
    )
    assert.deepEqual(
        publicationChannels(source).map((channel) => channel.id),
        ["10", "11"],
    )
})

test("Response composition preserves supported replies and rejects rich fields without dropping them", () => {
    const reply = { type: "embed" as const, embed: { title: "Hello {user.name}", description: "Welcome", color: 42 } }
    assert.deepEqual(responseMessage(JSON.stringify(responseReplyMessage(reply))), reply)
    assert.deepEqual(responseMessage('{"content":"Hello {user.name}"}'), { type: "text", text: "Hello {user.name}" })
    assert.throws(
        () => validateResponseMessage({ content: "Text", embed: { description: "Embed" } }),
        /a text or an embed/,
    )
    assert.throws(() => responseMessage('{"content":"","embed":{"title":"Only title"}}'), /embed text/)
    assert.throws(() => validateResponseMessage({ content: "", embed: { description: "x".repeat(4001) } }), /4000/)
    for (const unsupported of [
        { fields: [{ name: "A", value: "B" }] },
        { url: "https://example.com" },
        { author: { name: "A" } },
    ])
        assert.throws(
            () => validateResponseMessage({ content: "", embed: { description: "Hello", ...unsupported } }),
            /only a title, a text and a color/,
        )
})

test("Response builder exposes basic embed fields and rejects unsupported JSON while keeping the draft", () => {
    let latest = ""
    function Harness() {
        const [value, setValue] = useState(
            '{"content":"","embed":{"title":"Saved","description":"Keep me","color":42}}',
        )
        latest = value
        return createElement(MessageBuilder, { value, onChange: setValue, profile: "response" })
    }
    const ui = render(createElement(Harness))
    assert.ok(ui.queryByRole("button", { name: "Add field" }) === null)
    assert.ok(ui.queryByRole("button", { name: "Add title link" }) === null)
    assert.equal(ui.getByRole("textbox", { name: "Embed description" }).getAttribute("maxlength"), "4000")
    fireEvent.click(ui.getByRole("button", { name: "Import / export JSON" }))
    fireEvent.change(ui.getByRole("textbox", { name: "Message JSON" }), {
        target: { value: '{"content":"","embed":{"description":"New","fields":[{"name":"A","value":"B"}]}}' },
    })
    fireEvent.click(ui.getByRole("button", { name: "Import JSON" }))
    assert.match(ui.getByRole("alert").textContent ?? "", /only a title, a text and a color/)
    assert.equal(JSON.parse(latest).embed.description, "Keep me")
    fireEvent.change(ui.getByRole("textbox", { name: "Message JSON" }), {
        target: { value: '{"content":"","embed":{"description":"New","color":99}}' },
    })
    fireEvent.click(ui.getByRole("button", { name: "Import JSON" }))
    assert.deepEqual(JSON.parse((ui.getByRole("textbox", { name: "Message JSON" }) as HTMLTextAreaElement).value), {
        content: "",
        embed: { description: "New", color: 99 },
    })
})

test("Responses refuse placeholders the backend does not fill in, in the preview and on save", () => {
    assert.throws(() => responseMessage('{"content":"Hello {unknown}"}'), /these names: \{user\.name\}/)
    assert.throws(
        () => responseMessage('{"content":"","embed":{"title":"{server.name}","description":"Welcome"}}'),
        /these names/,
    )
    assert.deepEqual(responseMessage('{"content":"Hello {user.mention} in {channel.id}"}'), {
        type: "text",
        text: "Hello {user.mention} in {channel.id}",
    })
    const ui = render(
        createElement(MessageBuilder, { value: '{"content":"Hi {unknown}"}', onChange: () => {}, profile: "response" }),
    )
    assert.match(
        within(ui.getByRole("region", { name: "Message preview" })).getByRole("status").textContent ?? "",
        /these names/,
    )
})

function builder(start: string, more: Partial<Parameters<typeof MessageBuilder>[0]> = {}) {
    let latest = start
    function Harness() {
        const [value, setValue] = useState(start)
        latest = value
        return createElement(MessageBuilder, { ...more, value, onChange: setValue })
    }
    return { ui: render(createElement(Harness)), message: () => JSON.parse(latest) }
}
test("Builder imports and exports JSON, adds inline fields, removes fields, and previews the draft", () => {
    const { ui, message } = builder('{"content":""}')
    fireEvent.click(ui.getByRole("button", { name: "Import / export JSON" }))
    fireEvent.change(ui.getByRole("textbox", { name: "Message JSON" }), {
        target: { value: '{"content":"Welcome","embed":{"title":"News"}}' },
    })
    fireEvent.click(ui.getByRole("button", { name: "Import JSON" }))
    fireEvent.click(ui.getByRole("button", { name: "Color" }))
    assert.equal((ui.getByLabelText("Accent color") as HTMLInputElement).value, "#000000")
    assert.equal(message().embed.color, undefined)
    fireEvent.click(ui.getByRole("button", { name: "Add field" }))
    fireEvent.change(ui.getByRole("textbox", { name: "Field 1 name" }), { target: { value: "Topic" } })
    fireEvent.change(ui.getByRole("textbox", { name: "Field 1 value" }), { target: { value: "Updates" } })
    fireEvent.click(ui.getByRole("button", { name: "Field 1 side by side" }))
    assert.equal(message().embed.fields[0].inline, true)
    assert.ok(within(ui.getByRole("region", { name: "Message preview" })).getByText("Updates"))
    // The box followed the editor, so importing it again changes nothing
    assert.deepEqual(
        JSON.parse((ui.getByRole("textbox", { name: "Message JSON" }) as HTMLTextAreaElement).value),
        message(),
    )
    const box = ui.getByRole("textbox", { name: "Message JSON" }) as HTMLTextAreaElement
    assert.equal((ui.getByRole("button", { name: "Import JSON" }) as HTMLButtonElement).disabled, true)
    // What someone writes into the box stays until it is imported
    fireEvent.change(box, { target: { value: '{"content":"Mine"}' } })
    fireEvent.change(ui.getByRole("textbox", { name: "Message text" }), { target: { value: "Newer" } })
    assert.equal(box.value, '{"content":"Mine"}')
    fireEvent.click(ui.getByRole("button", { name: "Import / export JSON" }))
    fireEvent.click(ui.getByRole("button", { name: "Remove field 1" }))
    assert.equal(message().embed.fields, undefined)
    fireEvent.click(ui.getByRole("button", { name: "Remove embed" }))
    assert.equal(message().embed, undefined)
    fireEvent.click(ui.getByRole("button", { name: "Add embed" }))
    assert.equal(message().embed.color, 0x648ccc)
    fireEvent.click(ui.getByRole("button", { name: "Color" }))
    fireEvent.click(ui.getByRole("button", { name: "Violet" }))
    assert.equal((ui.getByLabelText("Accent color") as HTMLInputElement).value, "#be94ff")
})
test("A part of an embed opens where it is written, counts only once something is in it, and goes away whole", () => {
    const { ui, message } = builder('{"content":"","embed":{"title":"News"}}')
    fireEvent.click(ui.getByRole("button", { name: "Add author" }))
    assert.equal(document.activeElement, ui.getByRole("textbox", { name: "Author name" }))
    // An opened part nobody filled in never stops the message from being sent
    assert.deepEqual(validateMessage(message()), { content: "", embed: { title: "News" } })
    fireEvent.change(ui.getByRole("textbox", { name: "Author name" }), { target: { value: "Team" } })
    fireEvent.click(ui.getByRole("button", { name: "Add author link" }))
    fireEvent.change(ui.getByRole("textbox", { name: "Author link" }), { target: { value: "https://example.com" } })
    assert.deepEqual(message().embed.author, { name: "Team", url: "https://example.com" })
    fireEvent.click(ui.getByRole("button", { name: "Remove author" }))
    assert.equal(message().embed.author, undefined)
    assert.equal(document.activeElement, ui.getByRole("button", { name: "Add author" }))
    assert.equal(ui.queryByRole("textbox", { name: "Author link" }), null)
    fireEvent.click(ui.getByRole("button", { name: "Add date" }))
    fireEvent.change(ui.getByLabelText("Date in the footer"), { target: { value: "2026-10-05T10:30" } })
    assert.equal(message().embed.timestamp, new Date("2026-10-05T10:30").toISOString())
    assert.equal((ui.getByLabelText("Date in the footer") as HTMLInputElement).value, "2026-10-05T10:30")
})
test("Names and formatting go where the caret was last, and the preview shows what a name becomes", () => {
    const { ui, message } = builder('{"content":"Hello !"}', { profile: "response" })
    const text = ui.getByRole("textbox", { name: "Message text" }) as HTMLTextAreaElement
    fireEvent.focus(text)
    text.setSelectionRange(6, 6)
    fireEvent.click(ui.getByRole("button", { name: "Member name" }))
    assert.equal(message().content, "Hello {user.name}!")
    assert.match(ui.getByRole("region", { name: "Message preview" }).textContent ?? "", /Hello Alex!/)
    text.setSelectionRange(0, 5)
    fireEvent.click(ui.getByRole("button", { name: "Bold" }))
    assert.equal(message().content, "**Hello** {user.name}!")
    // The selection still holds the same word, so a second click takes the marks away
    fireEvent.click(ui.getByRole("button", { name: "Bold" }))
    assert.equal(message().content, "Hello {user.name}!")
    fireEvent.keyDown(text, { key: "i", ctrlKey: true })
    assert.equal(message().content, "*Hello* {user.name}!")
})
test("A click on a part of the preview goes to where it is written", () => {
    const { ui } = builder('{"content":"Hi","embed":{"title":"News","description":"Details"}}')
    const preview = within(ui.getByRole("region", { name: "Message preview" }))
    fireEvent.click(preview.getByText("Details"))
    assert.equal(document.activeElement, ui.getByRole("textbox", { name: "Embed description" }))
    fireEvent.click(preview.getByText("News"))
    assert.equal(document.activeElement, ui.getByRole("textbox", { name: "Embed title" }))
})

const leaveWarns = () => {
    const event = new window.Event("beforeunload", { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
}
test("Import and preview never send, and a failed queue retry reuses the request ID and keeps the draft", async () => {
    const requests: Array<Record<string, unknown>> = []
    const client = {
        action: async (_: unknown, args: Record<string, unknown>) => {
            requests.push(args)
            if (requests.length === 1) throw new Error("Synthetic transport failure")
            return { jobId: "job1" }
        },
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(Messages, {
            client,
            sessionToken: "synthetic-session",
            serverId: "2",
            connected: true,
            catalog,
            catalogLoading: false,
            catalogError: false,
            jobs: [],
        }),
    )
    const picker = ui.getByRole("combobox", { name: "Channel" })
    fireEvent.change(picker, { target: { value: "ann" } })
    fireEvent.keyDown(picker, { key: "Enter" })
    fireEvent.click(ui.getByRole("button", { name: "Import / export JSON" }))
    fireEvent.change(ui.getByRole("textbox", { name: "Message JSON" }), {
        target: { value: '{"content":"Hello","embed":{"title":"Notice"}}' },
    })
    fireEvent.click(ui.getByRole("button", { name: "Import JSON" }))
    assert.equal(requests.length, 0)
    const form = ui.getByRole("button", { name: "Send message" }).closest("form")!
    await act(async () => {
        fireEvent.submit(form)
    })
    assert.ok(ui.getByRole("alert"))
    assert.equal((ui.getByRole("textbox", { name: "Message text" }) as HTMLTextAreaElement).value, "Hello")
    assert.equal(leaveWarns(), true)
    await act(async () => {
        fireEvent.submit(form)
    })
    assert.equal(requests.length, 2)
    assert.equal(requests[0]?.requestId, requests[1]?.requestId)
    assert.deepEqual(requests[1]?.content, { content: "Hello", embed: { title: "Notice" } })
    assert.ok(ui.getByText("Sending message. Check the status below"))
    assert.equal(leaveWarns(), false)
    await act(async () => {
        fireEvent.submit(form)
    })
    assert.equal(requests.length, 2)
})

test("A send the backend refuses shows the backend's reason", async () => {
    const client = {
        action: async () => {
            throw new ConvexError({
                status: 403,
                error: "Sending messages is turned off or paused while DEFCON 1 is active",
            })
        },
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(Messages, {
            client,
            sessionToken: "synthetic-session",
            serverId: "2",
            connected: true,
            catalog,
            catalogLoading: false,
            catalogError: false,
            jobs: [],
        }),
    )
    await requestNotice(ui)
    assert.equal(ui.getByRole("alert").textContent, "Sending messages is turned off or paused while DEFCON 1 is active")
})

test("A request list that failed to load shows no loading message", () => {
    const client = {
        watchQuery: () => ({
            localQueryResult: () => {
                throw new Error("Synthetic expired sign-in")
            },
            onUpdate: () => () => {},
        }),
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(MessagesSection, {
            section: "messages",
            client,
            sessionToken: "synthetic-session",
            serverId: "2",
            userId: "20",
            connected: true,
            catalog,
            catalogLoading: false,
            catalogError: false,
            refreshCatalog: () => {},
            sectionHref: () => "/",
            openSection: () => {},
        }),
    )
    assert.ok(ui.getByRole("alert"))
    assert.ok(ui.queryByText("Loading recent messages…") === null)
})

// The composer in its dashboard section, with the jobs the bot reports, and a queue that records every request
function composer(jobs: DashboardMessageJob[] = []) {
    const requests: Array<Record<string, unknown>> = []
    const client = {
        action: async (_: unknown, args: Record<string, unknown>) => {
            requests.push(args)
            return { jobId: `job${requests.length}` }
        },
    } as unknown as ConvexReactClient
    const view = (current: DashboardMessageJob[]) =>
        createElement(
            DraftScopeProvider,
            { value: { userId: "1", serverId: "2", section: "messages" } },
            createElement(Messages, {
                client,
                sessionToken: "synthetic-session",
                serverId: "2",
                connected: true,
                catalog,
                catalogLoading: false,
                catalogError: false,
                jobs: current,
            }),
        )
    return { requests, view, ui: render(view(jobs)) }
}
const failedJob = (id: string): DashboardMessageJob => ({
    id,
    actorId: "1",
    channelId: "123",
    content: { content: "Synthetic notice" },
    state: "failed",
    error: "The bot was offline",
    createdAt: 1,
    expiresAt: 2,
})
async function requestNotice(ui: ReturnType<typeof render>) {
    const picker = ui.getByRole("combobox", { name: "Channel" })
    fireEvent.change(picker, { target: { value: "ann" } })
    fireEvent.keyDown(picker, { key: "Enter" })
    fireEvent.change(ui.getByRole("textbox", { name: "Message text" }), { target: { value: "Synthetic notice" } })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Send message" }))
    })
}

test("A message request that failed can be requested again unchanged, with a new request ID", async () => {
    const { requests, view, ui } = composer()
    await requestNotice(ui)
    assert.ok(ui.getByRole("button", { name: "Sending…" }))
    ui.rerender(view([failedJob("job1")]))
    // The reason stands at the form, not only in the list below it
    const form = within(ui.getByRole("region", { name: "Send a message" }))
    assert.match(form.getByRole("alert").textContent ?? "", /The bot was offline/)
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Send message" }))
    })
    assert.equal(requests.length, 2)
    assert.notEqual(requests[0]?.requestId, requests[1]?.requestId)
})

test("A message request that failed keeps its draft after leaving the section", async () => {
    const { view, ui } = composer()
    await requestNotice(ui)
    ui.rerender(view([failedJob("job1")]))
    ui.unmount()
    const again = render(view([failedJob("job1")]))
    assert.equal(
        (again.getByRole("textbox", { name: "Message text" }) as HTMLTextAreaElement).value,
        "Synthetic notice",
    )
})

const saved = (name: string, content: PublishingDraft["content"], revision = 1): PublishingDraft => ({
    kind: "draft",
    name,
    revision,
    content,
    canonicalContent: content,
    createdAt: 1,
    updatedAt: 2,
})
// A live client whose recent requests the test publishes. Every queued send is recorded and answered with a numbered job
function sendClient(reject?: () => Error | undefined) {
    let jobs: DashboardMessageJob[] = []
    const requests: Array<Record<string, unknown>> = [],
        listeners = new Set<() => void>()
    const client = {
        connectionState: () => ({ isWebSocketConnected: true }),
        subscribeToConnectionState: () => () => {},
        watchQuery: () => ({
            localQueryResult: () => ({ jobs }),
            onUpdate: (listener: () => void) => {
                listeners.add(listener)
                return () => listeners.delete(listener)
            },
        }),
        action: async (_: unknown, args: Record<string, unknown>) => {
            requests.push(args)
            const failure = reject?.()
            if (failure) throw failure
            return { jobId: `job${requests.length}` }
        },
    } as unknown as ConvexReactClient
    return {
        client,
        requests,
        publish: async (next: DashboardMessageJob[]) => {
            jobs = next
            await act(async () => {
                listeners.forEach((listener) => listener())
            })
        },
    }
}
const sender = (client: ConvexReactClient, draft: PublishingDraft, unsaved = false) =>
    createElement(SavedMessageSend, {
        client,
        sessionToken: "synthetic-session",
        serverId: "2",
        connected: true,
        catalog,
        catalogLoading: false,
        catalogError: false,
        draft,
        unsaved,
    })
const pickChannel = (ui: ReturnType<typeof render>) => {
    const picker = ui.getByRole("combobox", { name: "Send to channel" })
    fireEvent.change(picker, { target: { value: "ann" } })
    fireEvent.keyDown(picker, { key: "Enter" })
}

test("A saved message is queued exactly as saved with the chosen channel, and a second send needs a new click", async () => {
    const { client, requests, publish } = sendClient()
    const ui = render(sender(client, saved("news", { content: "Hello all", embed: { title: "News" } })))
    assert.equal((ui.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled, false)
    // No channel yet, so nothing is queued
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Send" }).closest("form")!)
    })
    assert.equal(requests.length, 0)
    assert.equal(ui.getByRole("alert").textContent, "Choose a channel")
    pickChannel(ui)
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Send" }).closest("form")!)
    })
    assert.equal(requests.length, 1)
    assert.equal(requests[0]?.channelId, "123")
    assert.deepEqual(requests[0]?.content, { content: "Hello all", embed: { title: "News" } })
    assert.equal(typeof requests[0]?.requestId, "string")
    // The bot's answer is shown, and the same message is not sent again by a second submit
    await publish([
        {
            id: "job1",
            actorId: "1",
            channelId: "123",
            content: { content: "Hello all" },
            state: "sent",
            createdAt: 1,
            expiresAt: 2,
        },
    ])
    assert.ok(ui.getByText("Sent"))
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Sent to bot" }).closest("form")!)
    })
    assert.equal(requests.length, 1)
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Send it again" }))
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Send" }))
    })
    assert.equal(requests.length, 2)
    assert.notEqual(requests[1]?.requestId, requests[0]?.requestId)
})

test("An empty or unsaved version cannot be sent, and one that changes live is sent as changed", async () => {
    const { client, requests } = sendClient()
    const ui = render(sender(client, saved("news", { content: "" })))
    pickChannel(ui)
    assert.ok(ui.getByText("This message is empty. Write something first"))
    const send = () => ui.getByRole("button", { name: "Send" }) as HTMLButtonElement
    const refused = async () => {
        assert.equal(send().disabled, true)
        await act(async () => {
            fireEvent.submit(send().closest("form")!)
        })
        assert.equal(requests.length, 0)
    }
    await refused()
    // Someone who still edits the text would not expect the older one to go out
    ui.rerender(sender(client, saved("news", { content: "First" }), true))
    assert.ok(ui.getByText("Save your changes first, then send"))
    await refused()
    ui.rerender(sender(client, saved("news", { content: "Second" }, 2)))
    await act(async () => {
        fireEvent.submit(send().closest("form")!)
    })
    assert.deepEqual(requests[0]?.content, { content: "Second" })
})

test("A failed or unconfirmed send keeps one request ID, a failed job allows a new one, and an unknown outcome is shown", async () => {
    let refuse = true
    const { client, requests, publish } = sendClient(() =>
        refuse ? new Error("Synthetic transport failure") : undefined,
    )
    const ui = render(sender(client, saved("news", { content: "Hello" })))
    pickChannel(ui)
    const form = () => ui.getByRole("button", { name: /^(Send|Request queued)$/ }).closest("form")!
    await act(async () => {
        fireEvent.submit(form())
    })
    assert.ok(ui.getByRole("alert"))
    refuse = false
    await act(async () => {
        fireEvent.submit(form())
    })
    assert.equal(requests.length, 2)
    assert.equal(requests[0]?.requestId, requests[1]?.requestId)
    const job = (state: DashboardMessageJob["state"], error?: string): DashboardMessageJob => ({
        id: "job2",
        actorId: "1",
        channelId: "123",
        content: { content: "Hello" },
        state,
        ...(error ? { error } : {}),
        createdAt: 1,
        expiresAt: 2,
    })
    await publish([job("uncertain")])
    assert.ok(ui.getByText("Outcome unknown"))
    assert.ok(ui.getByText(/never resends it on its own/))
    // A failed send shows its failure and the bot's reason, as the Messages section does, and Send works again
    await publish([job("failed", "NeonFlux lacks Send messages in that channel")])
    assert.ok(ui.getByText("Failed"))
    assert.ok(ui.getByText(/NeonFlux lacks Send messages in that channel/))
    assert.ok(ui.getByRole("button", { name: "Send" }))
    await act(async () => {
        fireEvent.submit(form())
    })
    assert.equal(requests.length, 3)
    assert.notEqual(requests[2]?.requestId, requests[1]?.requestId)
})

test("Message preview allows only HTTPS image, thumbnail and author icon URLs with no-referrer policy", () => {
    const valid = render(
        createElement(MessagePreview, {
            message: {
                content: "Preview",
                embed: {
                    author: { name: "Staff", iconUrl: "https://cdn.example.test/author.png" },
                    thumbnail: { url: "https://cdn.example.test/thumb.png", description: "Thumb" },
                    image: { url: "https://cdn.example.test/image.png", description: "Banner" },
                    footer: { text: "Foot", iconUrl: "https://cdn.example.test/foot.png" },
                },
            },
        }),
    )
    const imgs = [...valid.container.querySelectorAll("img")]
    assert.equal(imgs.length, 4)
    for (const img of imgs) {
        assert.equal(img.getAttribute("referrerpolicy"), "no-referrer")
        assert.ok(img.getAttribute("src")?.startsWith("https://cdn.example.test/"))
    }
    cleanup()
    for (const unsafeUrl of [
        "http://insecure.example.test/pic.png",
        "javascript:alert(1)",
        "data:image/svg+xml,<svg/>",
        "https://user:pass@cdn.example.test/pic.png",
    ]) {
        const unsafe = render(
            createElement(MessagePreview, {
                message: {
                    content: "Preview",
                    embed: {
                        author: { name: "Staff", iconUrl: unsafeUrl },
                        thumbnail: { url: unsafeUrl },
                        image: { url: unsafeUrl },
                        footer: { text: "Foot", iconUrl: unsafeUrl },
                    },
                },
            }),
        )
        assert.equal(unsafe.container.querySelectorAll("img").length, 0, `rejects ${unsafeUrl}`)
        cleanup()
    }
})

test("Fluxer preview renders chat header, bot badge, channel chrome and empty state", () => {
    assert.equal(safeHttpsUrl("https://neonflux.example/pic.png"), "https://neonflux.example/pic.png")
    assert.equal(safeHttpsUrl("http://neonflux.example/pic.png"), undefined)

    const empty = render(
        createElement(FluxerMessagePreview, {
            message: { content: "" },
            channelLabel: "#announcements",
            heading: "Saved message",
        }),
    )
    const emptyRegion = within(empty.getByRole("region", { name: "Message preview" }))
    assert.ok(emptyRegion.getByRole("heading", { name: "announcements" }))
    assert.ok(emptyRegion.getByText("Nothing written yet"))
    cleanup()

    const chat = render(
        createElement(FluxerMessagePreview, {
            message: { content: "Status nominal" },
            channelLabel: "alerts",
            authorName: "StatusBot",
            authorBadge: "APP",
            timestampLabel: "Today at 09:45",
            warning: "Custom warning",
        }),
    )
    const chatRegion = within(chat.getByRole("region", { name: "Message preview" }))
    assert.ok(chatRegion.getByRole("heading", { name: "alerts" }))
    assert.ok(chatRegion.getByText("StatusBot"))
    assert.ok(chatRegion.getByText("APP"))
    assert.ok(chatRegion.getByText("Today at 09:45"))
    assert.equal(chatRegion.getByRole("status").textContent, "Custom warning")
    assert.equal(chat.container.querySelectorAll("img").length, 0)
    cleanup()

    const noBadge = render(
        createElement(FluxerMessagePreview, {
            message: { content: "Human note" },
            authorName: "Moderator",
            authorBadge: null,
            showDisclaimer: false,
        }),
    )
    assert.equal(noBadge.container.querySelector(".fx-bot-badge"), null)
    assert.equal(noBadge.container.querySelector(".fx-preview-badge"), null)
    cleanup()
})

test("FluxerMarkdown renders formatting, code blocks, quotes, interactive spoilers, and safe links", () => {
    const text = [
        "**Bold**, *italic*, _em_, __under__, ~~strike~~, `inline **code**`, and my_var_name",
        "||top secret|| and [Docs](https://neonflux.example/docs) plus https://neonflux.example/help.",
        "> Quoted line one",
        "> Quoted **line two**",
        "```ts",
        "const ok = **not bold**",
        "```",
    ].join("\n")
    const ui = render(createElement(FluxerMarkdown, { text }))
    assert.equal(ui.container.querySelector("strong")?.textContent, "Bold")
    const italics = [...ui.container.querySelectorAll("em")].map((node) => node.textContent)
    assert.deepEqual(italics, ["italic", "em"])
    assert.equal(ui.container.querySelector("u")?.textContent, "under")
    assert.equal(ui.container.querySelector("s")?.textContent, "strike")
    assert.equal(ui.container.querySelector(".fx-inline-code")?.textContent, "inline **code**")
    assert.ok(ui.container.textContent?.includes("my_var_name"))

    const spoiler = ui.getByRole("button", { name: "Reveal spoiler" })
    assert.equal(spoiler.getAttribute("aria-pressed"), "false")
    fireEvent.click(spoiler)
    assert.equal(spoiler.getAttribute("aria-pressed"), "true")
    assert.ok(spoiler.classList.contains("is-revealed"))
    fireEvent.keyDown(spoiler, { key: "Enter" })
    assert.equal(spoiler.getAttribute("aria-pressed"), "false")

    const links = [...ui.container.querySelectorAll("a")]
    assert.deepEqual(
        links.map((link) => [
            link.textContent,
            link.getAttribute("href"),
            link.getAttribute("target"),
            link.getAttribute("rel"),
        ]),
        [
            ["Docs", "https://neonflux.example/docs", "_blank", "noopener noreferrer"],
            ["https://neonflux.example/help", "https://neonflux.example/help", "_blank", "noopener noreferrer"],
        ],
    )

    const quote = ui.container.querySelector("blockquote.fx-quote")
    assert.ok(quote)
    assert.equal(quote.querySelector("strong")?.textContent, "line two")

    const codeBlock = ui.container.querySelector("pre.fx-code-block code")
    assert.equal(codeBlock?.textContent, "const ok = **not bold**")
    assert.equal(ui.container.querySelector(".fx-code-lang")?.textContent, "ts")
    cleanup()

    // Markdown link whose label contains a bare URL must never create nested anchors
    const nested = render(createElement(FluxerMarkdown, { text: "[https://a.example](https://b.example)" }))
    const nestedLinks = nested.container.querySelectorAll("a")
    assert.equal(nestedLinks.length, 1)
    assert.equal(nestedLinks[0]?.getAttribute("href"), "https://b.example/")
})

test("FluxerMarkdown highlights Fluxer mention pills and NeonFlux placeholders cleanly", () => {
    const ui = render(
        createElement(FluxerMarkdown, {
            text: "Hi <@123456> in <#999888> with <@&777666>, @everyone, @here, {user}, {member}, {server}, {count}, {channel}, {user.mention}, and {unknown}",
        }),
    )
    const mentions = [...ui.container.querySelectorAll(".fx-mention")].map((node) => node.textContent)
    assert.deepEqual(mentions, ["@123456", "#999888", "@role 777666", "@everyone", "@here"])
    const placeholders = [...ui.container.querySelectorAll(".fx-placeholder")].map((node) => node.textContent)
    assert.deepEqual(placeholders, ["{user}", "{member}", "{server}", "{count}", "{channel}", "{user.mention}"])
    assert.ok(ui.container.textContent?.includes("{unknown}"))
})

/** Runs a check in one time zone, whatever the machine's own is */
function inZone(zone: string, check: () => void) {
    const { TZ } = process.env
    process.env.TZ = zone
    try {
        check()
    } finally {
        if (TZ === undefined) delete process.env.TZ
        else process.env.TZ = TZ
    }
}
test("Fluxer embed preview shows dates in the viewer's own time, links valid HTTPS URLs, and falls back on non-ISO strings", () => {
    inZone("America/New_York", () => {
        const ui = render(
            createElement(MessagePreview, {
                message: { content: "", embed: { title: "Party", timestamp: "2026-10-05T16:30:00+02:00" } },
            }),
        )
        assert.equal(ui.container.querySelector("time.fx-embed-timestamp")?.textContent, "Oct 5, 2026, 10:30")
        cleanup()
    })
    const valid = render(
        createElement(MessagePreview, {
            message: {
                content: "",
                embed: {
                    title: "Release notes",
                    url: "https://neonflux.example/releases",
                    description: "See **details** in <#123456>",
                    color: 0x5865f2,
                    timestamp: "2026-10-05T16:30:00+02:00",
                    author: { name: "Release Team", url: "https://neonflux.example/team" },
                    footer: { text: "NeonFlux" },
                    fields: [
                        { name: "Version", value: "`v2.0`", inline: true },
                        { name: "Status", value: "**Live**", inline: false },
                    ],
                },
            },
        }),
    )
    const time = valid.container.querySelector("time.fx-embed-timestamp")
    assert.equal(time?.getAttribute("datetime"), "2026-10-05T14:30:00.000Z")
    assert.ok(valid.container.querySelector(".fx-footer-sep"))

    const titleLink = valid.container.querySelector("a.fx-embed-title-link")
    assert.equal(titleLink?.getAttribute("href"), "https://neonflux.example/releases")
    assert.equal(titleLink?.getAttribute("rel"), "noopener noreferrer")
    const authorLink = valid.container.querySelector("a.fx-embed-author-link")
    assert.equal(authorLink?.getAttribute("href"), "https://neonflux.example/team")

    const fields = [...valid.container.querySelectorAll(".preview-field")]
    assert.equal(fields.length, 2)
    assert.equal(fields[0]?.classList.contains("inline"), true)
    assert.equal(fields[1]?.classList.contains("inline"), false)
    assert.equal(fields[0]?.querySelector(".fx-inline-code")?.textContent, "v2.0")
    cleanup()

    const fallback = render(
        createElement(MessagePreview, {
            message: {
                content: "",
                embed: {
                    title: "Invalid dates",
                    timestamp: "2026-02-30T10:00:00Z",
                },
            },
        }),
    )
    const rawTime = fallback.container.querySelector("time.fx-embed-timestamp")
    assert.equal(rawTime?.textContent, "2026-02-30T10:00:00Z")
    assert.equal(rawTime?.getAttribute("datetime"), null)
})

test("A picture that cannot be shown says so in its place", () => {
    const preview = (url: string) =>
        render(createElement(MessagePreview, { message: { content: "Look", embed: { image: { url } } } }))
    const broken = preview("https://example.test/typo.png")
    fireEvent.error(broken.container.querySelector("img")!)
    assert.ok(broken.getByText("This picture does not load"))
    cleanup()
    // Saving takes an http link, but the page shows no picture from one
    assert.ok(preview("http://example.test/cat.png").getByText(/http links are not shown/))
})

test("Bold and italic go together, and each comes off without the other", () => {
    const { ui, message } = builder('{"content":"make this shine"}')
    const text = ui.getByRole("textbox", { name: "Message text" }) as HTMLTextAreaElement
    const mark = (name: string, start: number, end: number) => {
        text.focus()
        fireEvent.focus(text)
        text.setSelectionRange(start, end)
        fireEvent.click(ui.getByRole("button", { name }))
        return message().content
    }
    assert.equal(mark("Bold", 5, 9), "make **this** shine")
    assert.equal(mark("Italic", 7, 11), "make ***this*** shine")
    assert.equal(mark("Bold", 8, 12), "make *this* shine")
    assert.equal(mark("Italic", 6, 10), "make this shine")
})

test("A field nobody wrote in is left out, and one with a text but no name is named", () => {
    const { ui, message } = builder('{"content":"","embed":{"title":"News"}}')
    fireEvent.click(ui.getByRole("button", { name: "Add field" }))
    assert.deepEqual(validateMessage(message()), { content: "", embed: { title: "News" } })
    assert.ok(!within(ui.getByRole("region", { name: "Message preview" })).queryByRole("status"))
    fireEvent.change(ui.getByRole("textbox", { name: "Field 1 value" }), { target: { value: "Friday" } })
    assert.throws(() => validateMessage(message()), /Field 1 needs a name/)
})

test("Writing a sent message again asks before it replaces a text that was not sent", async () => {
    const { ui } = composer([{ ...failedJob("job1"), state: "sent", content: { content: "Old news" } }])
    const text = () => (ui.getByRole("textbox", { name: "Message text" }) as HTMLTextAreaElement).value
    await act(async () => {
        const item = ui.container.querySelector<HTMLDetailsElement>("details.item")!
        item.open = true
        fireEvent(item, new window.Event("toggle"))
    })
    fireEvent.change(ui.getByRole("textbox", { name: "Message text" }), { target: { value: "Half a thought" } })
    fireEvent.click(ui.getByRole("button", { name: "Write it again" }))
    assert.equal(text(), "Half a thought")
    fireEvent.click(ui.getByRole("button", { name: "No" }))
    assert.equal(text(), "Half a thought")
    fireEvent.click(ui.getByRole("button", { name: "Write it again" }))
    fireEvent.click(ui.getByRole("button", { name: "Replace it" }))
    assert.equal(text(), "Old news")
})

test("Fluxer preview blocks XSS payloads and unsafe URL schemes in markdown and embed links", () => {
    const ui = render(
        createElement(MessagePreview, {
            message: {
                content:
                    "<script>alert(1)</script> <img src=x onerror=alert(1)> [bad1](javascript:alert(1)) [bad2](data:text/html,<svg>) [bad3](http://insecure.example) [bad4](https://user:pass@example.com)",
                embed: {
                    title: "Unsafe title",
                    url: "javascript:alert(1)",
                    description: "[click](javascript:void(0))",
                    author: { name: "Unsafe author", url: "data:text/html,<script>alert(1)</script>" },
                },
            },
        }),
    )
    assert.equal(ui.container.querySelectorAll("script").length, 0)
    assert.equal(ui.container.querySelectorAll("img").length, 0)
    assert.equal(ui.container.querySelectorAll("a").length, 0)
    assert.ok(ui.container.textContent?.includes("<script>alert(1)</script>"))
    assert.ok(ui.container.textContent?.includes("Unsafe title"))
    assert.ok(ui.container.textContent?.includes("Unsafe author"))
})

test("FluxerMarkdown parses bold-italic, balanced parentheses in link URLs, and clean blank lines around blocks", () => {
    const ui = render(
        createElement(FluxerMarkdown, {
            text: [
                "# Release notes",
                "",
                "***Bold italic*** and **bold *nested*** plus [Wiki](https://en.wikipedia.org/wiki/Flux_(software))",
                "",
                "> Quoted summary",
                "",
                "Trailing paragraph",
            ].join("\n"),
        }),
    )
    const boldItalic = ui.container.querySelector("strong > em")
    assert.equal(boldItalic?.textContent, "Bold italic")
    const strongNodes = [...ui.container.querySelectorAll("strong")]
    assert.equal(strongNodes[1]?.textContent, "bold nested")
    assert.equal(strongNodes[1]?.querySelector("em")?.textContent, "nested")

    const link = ui.container.querySelector("a.fx-link")
    assert.equal(link?.textContent, "Wiki")
    assert.equal(link?.getAttribute("href"), "https://en.wikipedia.org/wiki/Flux_(software)")
    assert.equal(ui.container.textContent?.includes("software))"), false)

    const paras = [...ui.container.querySelectorAll(".fx-md-para")].map((node) => node.textContent)
    assert.equal(paras.length, 2)
    assert.equal(paras[0]?.startsWith("\n"), false)
    assert.equal(paras[0]?.endsWith("\n"), false)
    assert.equal(paras[1], "Trailing paragraph")
})

test("Fluxer preview skips hollow empty embeds, empty author anchors, and renders embed fields full-width in grid", () => {
    assert.equal(hasVisibleEmbed(undefined), false)
    assert.equal(hasVisibleEmbed({ color: 0x648ccc }), false)
    assert.equal(hasVisibleEmbed({ author: { name: "", url: "https://neonflux.example" } }), false)
    assert.equal(hasVisibleEmbed({ image: { url: "javascript:alert(1)" } }), false)
    assert.equal(hasVisibleEmbed({ title: "Ready" }), true)
    assert.equal(hasVisibleEmbed({ fields: [{ name: "Environment", value: "Prod", inline: true }] }), true)

    const hollow = render(
        createElement(FluxerMessagePreview, {
            message: { content: "", embed: { color: 0x648ccc } },
        }),
    )
    assert.equal(hollow.container.querySelector(".fx-embed"), null)
    assert.ok(hollow.getByText("Nothing written yet"))
    cleanup()

    const rich = render(
        createElement(FluxerMessagePreview, {
            message: {
                content: "",
                embed: {
                    title: "Deploy",
                    author: {
                        name: "",
                        iconUrl: "https://cdn.example.test/icon.png",
                        url: "https://neonflux.example/team",
                    },
                    thumbnail: { url: "https://cdn.example.test/thumb.png" },
                    fields: [
                        { name: "Environment", value: "Production", inline: true },
                        { name: "Region", value: "eu-central", inline: true },
                        { name: "Shard", value: "0", inline: true },
                    ],
                },
            },
        }),
    )
    assert.equal(rich.container.querySelector("a.fx-embed-author-link"), null)
    assert.ok(rich.container.querySelector("img.preview-author-icon"))
    const fields = rich.container.querySelector(".preview-fields")
    assert.ok(fields)
    assert.equal(fields.parentElement?.classList.contains("fx-embed-grid"), true)
    assert.equal(rich.container.querySelector(".fx-embed-main .preview-fields"), null)
    cleanup()

    const embedded = render(
        createElement(FluxerMessagePreview, {
            message: { content: "Embedded chat" },
            channelLabel: "#general",
            hideChrome: true,
        }),
    )
    const sectionEl = embedded.getByRole("region", { name: "Message preview" })
    assert.equal(sectionEl.classList.contains("is-embedded"), true)
    assert.equal(sectionEl.querySelector(".fx-preview-chrome"), null)
    cleanup()

    const dm = render(
        createElement(FluxerMessagePreview, {
            message: { content: "" },
            channelLabel: "Direct message",
            channelPrefix: "",
        }),
    )
    assert.equal(dm.container.querySelector(".fx-channel-hash"), null)
    assert.equal(dm.container.querySelector(".fx-preview-channel")?.textContent, "Direct message")
    assert.doesNotMatch(dm.container.textContent ?? "", /#/)
})

test("FluxerMarkdown renders Fluxer timestamps, custom emoji, angle links, and formatted masked links via parseFluxerMarkdown", () => {
    const ui = render(
        createElement(FluxerMarkdown, {
            text: "Launch <t:1700000000:f> <:party:123456> <a:wave:654321> <https://neonflux.example/info> [**Bold Docs**](https://neonflux.example/docs) **[Wrap](https://neonflux.example/wrap)**",
        }),
    )
    const time = ui.container.querySelector("time.fx-timestamp")
    assert.equal(time?.getAttribute("datetime"), "2023-11-14T22:13:20.000Z")
    inZone("Europe/Berlin", () => {
        const soon = Math.floor(Date.now() / 1000) + 2 * 3600 + 60
        const times = render(createElement(FluxerMarkdown, { text: `<t:1700000000:f> <t:${soon}:R>` }))
        assert.deepEqual(
            [...times.container.querySelectorAll("time.fx-timestamp")].map((node) => node.textContent),
            ["Nov 14, 2023, 23:13", "in 2 hours"],
        )
        times.unmount()
    })
    const emojis = [...ui.container.querySelectorAll(".fx-custom-emoji")]
    assert.deepEqual(
        emojis.map((node) => [
            node.textContent,
            node.getAttribute("data-emoji-id"),
            node.getAttribute("data-animated"),
        ]),
        [
            [":party:", "123456", null],
            [":wave:", "654321", "true"],
        ],
    )
    const links = [...ui.container.querySelectorAll("a.fx-link")]
    assert.deepEqual(
        links.map((node) => [node.textContent, node.getAttribute("href")]),
        [
            ["https://neonflux.example/info", "https://neonflux.example/info"],
            ["Bold Docs", "https://neonflux.example/docs"],
            ["Wrap", "https://neonflux.example/wrap"],
        ],
    )
    assert.equal(links[1]?.querySelector("strong")?.textContent, "Bold Docs")
    assert.equal(links[2]?.parentElement?.tagName, "STRONG")

    assert.equal(
        mentionText("Check <#10>, <@&20>, <@30>, and literal `<#10>`", {
            channels: [{ id: "10", name: "alerts" }],
            roles: [{ id: "20", name: "@Mods" }],
        }),
        "Check #alerts, @Mods, @30, and literal `<#10>`",
    )
})
