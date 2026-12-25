import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import type { Board, BoardView } from "@neonflux/contracts/boards"
import type { DashboardConfigurationOperationMap } from "@neonflux/backend/dashboard-contracts"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import { BoardSettings } from "../src/board-settings.tsx"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
const { render, fireEvent, cleanup, act, within } = await import("@testing-library/react")
afterEach(cleanup)
const at = Date.parse("2026-10-01T12:30:00Z")
const catalog = {
    serverId: "2",
    roles: [],
    channels: [
        { id: "123", name: "starboard", type: 0 },
        { id: "124", name: "general", type: 0 },
        { id: "125", name: "uploads", type: 15 },
        { id: "126", name: "archive", type: 4 },
    ],
}
const saved: Board = {
    name: "stars",
    emoji: "⭐",
    channelId: "123",
    threshold: 3,
    selfReactions: false,
    bots: false,
    ignoredChannelIds: [],
    posted: 2,
    createdAt: at,
}
function setup(first: BoardView) {
    const calls: Array<DashboardConfigurationOperationMap["boards"]> = []
    let data = first,
        revision = 4,
        jobs: Array<{ id: string; state: string }> = []
    const element = () =>
        createElement(BoardSettings, {
            remote: { family: "boards", serverId: "2", configRevision: revision, jobs, data },
            connected: true,
            catalog,
            queue: async (operation: DashboardConfigurationOperationMap["boards"], expected: number) => {
                calls.push(operation)
                const jobId = `job${calls.length}`
                jobs = [{ id: jobId, state: "queued" }, ...jobs]
                return { queued: true, conflict: false, revision: expected, jobId }
            },
        } as unknown as ConfigSectionProps<"boards">)
    const ui = render(element())
    /** The bot applies every change so far, and the page shows the boards that follow from it */
    const settle = (next: BoardView) =>
        act(async () => {
            data = next
            revision++
            jobs = jobs.map((job) => ({ ...job, state: "applied" }))
            ui.rerender(element())
        })
    return { ui, calls, settle }
}
const section = (ui: ReturnType<typeof render>, name: string) => within(ui.getByRole("region", { name, hidden: true }))
const submit = (form: ReturnType<typeof within>, name: string) =>
    act(async () => {
        fireEvent.click(form.getByRole("button", { name, hidden: true }))
    })
const pick = (form: ReturnType<typeof within>, label: string, value: string) => {
    const picker = form.getByRole("combobox", { name: label, hidden: true })
    fireEvent.change(picker, { target: { value } })
    fireEvent.keyDown(picker, { key: "Enter" })
}
const radio = (form: ReturnType<typeof within>, group: string, name: string) =>
    fireEvent.click(
        within(form.getByRole("group", { name: group, hidden: true })).getByRole("radio", { name, hidden: true }),
    )
const emoji = (form: ReturnType<typeof within>, value: string) => {
    radio(form, "Emoji", "Other")
    fireEvent.change(form.getByLabelText(/^Any other emoji/), { target: { value } })
}
const threshold = (form: ReturnType<typeof within>, value: string) => {
    radio(form, "Reactions a message needs", "Other")
    fireEvent.change(form.getByLabelText("Number of reactions"), { target: { value } })
}
/** An item mounts what it holds once it is opened */
const openAll = async (ui: ReturnType<typeof render>) => {
    for (const details of ui.container.querySelectorAll("details.item"))
        await act(async () => {
            ;(details as HTMLDetailsElement).open = true
            fireEvent(details, new window.Event("toggle"))
        })
}

test("A new board needs an emoji, a number and a channel, takes its name from the emoji, and a forum cannot hold one", async () => {
    const { ui, calls } = setup({ enabled: true, boards: [] })
    const form = section(ui, "Add a board")
    radio(form, "Reactions a message needs", "5")
    await submit(form, "Create board")
    assert.match(form.getByRole("alert").textContent ?? "", /Choose a channel/)
    const picker = form.getByRole("combobox", { name: "Channel for the posts", hidden: true })
    fireEvent.focus(picker)
    fireEvent.change(picker, { target: { value: "uploads" } })
    assert.equal(form.queryByRole("option", { name: /uploads/, hidden: true }) === null, true)
    pick(form, "Channel for the posts", "starboard")
    emoji(form, ":star:")
    await submit(form, "Create board")
    assert.match(form.getByRole("alert").textContent ?? "", /Enter one emoji/)
    radio(form, "Emoji", "⭐")
    threshold(form, "")
    await submit(form, "Create board")
    assert.match(form.getByRole("alert").textContent ?? "", /reactions from 1/)
    fireEvent.change(form.getByLabelText("Name"), { target: { value: "no spaces" } })
    radio(form, "Reactions a message needs", "5")
    await submit(form, "Create board")
    assert.match(form.getByRole("alert").textContent ?? "", /Name the board/)
    assert.deepEqual(calls, [])
    fireEvent.change(form.getByLabelText("Name"), { target: { value: "" } })
    const preview = form.getByRole("region", { name: "Message preview", hidden: true })
    assert.match(preview.textContent ?? "", /starboard.*⭐ 5/)
    await submit(form, "Create board")
    assert.deepEqual(calls, [{ type: "add", name: "stars", emoji: "⭐", channelId: "123", threshold: 5 }])
})

test("A second board with the same emoji gets a name of its own, and a typed name is saved in lower case", async () => {
    for (const [typed, name] of [
        ["", "stars-2"],
        ["Best", "best"],
    ] as const) {
        const { ui, calls } = setup({ enabled: true, boards: [saved] })
        const form = section(ui, "Add a board")
        pick(form, "Channel for the posts", "general")
        fireEvent.change(form.getByLabelText("Name"), { target: { value: typed } })
        await submit(form, "Create board")
        assert.equal((calls[0] as { name: string }).name, name)
        cleanup()
    }
})

test("One save changes a board and then the channels it leaves out, each after the one before it", async () => {
    const { ui, calls, settle } = setup({ enabled: true, boards: [{ ...saved, ignoredChannelIds: ["124"] }] })
    await openAll(ui)
    const settings = section(ui, "Settings of stars")
    emoji(settings, "🤡")
    threshold(settings, "4")
    fireEvent.click(settings.getByLabelText("An author's own reaction counts"))
    fireEvent.click(settings.getByLabelText("Messages of bots and webhooks can make it too"))
    // A category holds no message, so leaving one out would match nothing
    const ignoring = settings.getByRole("combobox", { name: "Channels to leave out", hidden: true })
    fireEvent.focus(ignoring)
    fireEvent.change(ignoring, { target: { value: "archive" } })
    assert.equal(settings.queryByRole("option", { name: /archive/, hidden: true }) === null, true)
    fireEvent.change(ignoring, { target: { value: "" } })
    fireEvent.click(settings.getByRole("button", { name: "Remove general", hidden: true }))
    pick(settings, "Channels to leave out", "uploads")
    await submit(settings, "Save changes")
    const changed = { ...saved, emoji: "🤡", threshold: 4, selfReactions: true, bots: true }
    assert.deepEqual(calls, [
        { type: "set", name: "stars", emoji: "🤡", threshold: 4, selfReactions: true, bots: true },
    ])
    await settle({ enabled: true, boards: [{ ...changed, ignoredChannelIds: ["124"] }] })
    assert.deepEqual(calls.at(-1), { type: "ignore", name: "stars", channelId: "124", ignored: false })
    await settle({ enabled: true, boards: [{ ...changed, ignoredChannelIds: [] }] })
    assert.deepEqual(calls.at(-1), { type: "ignore", name: "stars", channelId: "125", ignored: true })
    await settle({ enabled: true, boards: [{ ...changed, ignoredChannelIds: ["125"] }] })
    assert.equal(calls.length, 3)
    await submit(section(ui, "Remove stars"), "Remove board")
    assert.deepEqual(calls.at(-1), { type: "remove", name: "stars" })
})

test("A stopped board names its fix and saves without an edit, the switch changes the module, and a full server adds no more", async () => {
    const full: Board[] = ["a", "b", "c", "d"].map((name) => ({ ...saved, name }))
    const { ui, calls, settle } = setup({
        enabled: true,
        boards: [...full, { ...saved, problem: "permission" }],
    })
    await openAll(ui)
    assert.ok(ui.getByText(/NeonFlux cannot post in its channel/))
    await submit(section(ui, "Settings of stars"), "Save and turn on")
    assert.deepEqual(calls, [{ type: "set", name: "stars", channelId: "123" }])
    await settle({ enabled: true, boards: [...full, saved] })
    const main = section(ui, "Boards")
    fireEvent.click(main.getByRole("checkbox", { name: "Boards", hidden: true }))
    await submit(main, "Save changes")
    assert.deepEqual(calls.at(-1), { type: "module", enabled: false })
    assert.ok(ui.getByText(/can have 5 boards/))
})
