import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import type { Giveaway, GiveawayView } from "@neonflux/contracts/giveaways"
import type { DashboardConfigurationOperationMap } from "@neonflux/backend/dashboard-contracts"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import { GiveawaySettingsSection } from "../src/giveaway-settings.tsx"
import { shortTime } from "../src/form-parts.tsx"
import { ReminderSettingsSection } from "../src/reminder-settings.tsx"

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
    roles: [{ id: "77", name: "Winners", position: 1 }],
    channels: [
        { id: "124", name: "general", type: 0 },
        { id: "125", name: "uploads", type: 15 },
    ],
}
const giveaway = (fields: Partial<Giveaway> = {}): Giveaway => ({
    giveawayNo: 3,
    hostId: "9",
    channelId: "124",
    prize: "Game key",
    winnerCount: 2,
    endsAt: at + 3600000,
    createdAt: at,
    state: "running",
    phase: "wait",
    messageId: "700",
    winners: [],
    ...fields,
})
function setup(data: GiveawayView) {
    const calls: Array<DashboardConfigurationOperationMap["giveaways"]> = [],
        bases: unknown[] = []
    const props = {
        remote: { family: "giveaways", serverId: "2", configRevision: 4, jobs: [], data },
        connected: true,
        catalog,
        queue: async (
            operation: DashboardConfigurationOperationMap["giveaways"],
            revision: number,
            _id: string,
            base?: unknown,
        ) => {
            calls.push(operation)
            bases.push(base)
            return { queued: true, conflict: false, revision, jobId: "job1" }
        },
    } as unknown as ConfigSectionProps<"giveaways">
    return { ui: render(createElement(GiveawaySettingsSection, props)), calls, bases }
}
const section = (ui: ReturnType<typeof render>, name: string) => within(ui.getByRole("region", { name, hidden: true }))
const submit = (form: ReturnType<typeof within>, name: string) =>
    act(async () => {
        fireEvent.click(form.getByRole("button", { name, hidden: true }))
    })
const settings = { enabled: true, requiredRoleId: null }
const choose = (form: ReturnType<typeof within>, group: string, name: string) =>
    fireEvent.click(
        within(form.getByRole("group", { name: group, hidden: true })).getByRole("radio", { name, hidden: true }),
    )
/** Any length that is not one of the named ones */
const setLength = (form: ReturnType<typeof within>, value: string) => {
    choose(form, "How long", "Other")
    fireEvent.change(form.getByLabelText(/^Length/), { target: { value } })
}
/** An item mounts what it holds once it is opened */
const openAll = async (ui: ReturnType<typeof render>) => {
    for (const details of ui.container.querySelectorAll("details.item"))
        await act(async () => {
            ;(details as HTMLDetailsElement).open = true
            fireEvent(details, new window.Event("toggle"))
        })
}

test("The preview is the post members get, with the saved role, the prize, the winners and the end", (context) => {
    context.mock.method(Date, "now", () => at)
    const { ui, calls } = setup({ settings: { ...settings, requiredRoleId: "77" }, giveaways: [] })
    const form = section(ui, "Start a giveaway")
    fireEvent.change(form.getByLabelText("Prize"), { target: { value: "Sticker pack" } })
    setLength(form, "1d12h")
    choose(form, "Winners", "3")
    const preview = within(form.getByRole("region", { name: "Message preview" }))
    assert.ok(preview.getByText(/Sticker pack/))
    const text = form.getByRole("region", { name: "Message preview" }).textContent ?? ""
    assert.ok(text.includes(shortTime(at + 36 * 3600000)))
    assert.match(text, /Winners3/)
    assert.match(text, /Members with @Winners/)
    assert.deepEqual(calls, [])
})

test("The switch and the role needed to win are saved apart, each with what it was before", async () => {
    const { ui, calls, bases } = setup({ settings, giveaways: [] })
    const power = section(ui, "Giveaways")
    fireEvent.click(power.getByRole("checkbox", { name: "Giveaways", hidden: true }))
    await submit(power, "Save changes")
    const role = section(ui, "Who can win"),
        picker = role.getByRole("combobox", { name: "Role needed to win", hidden: true })
    fireEvent.change(picker, { target: { value: "Winners" } })
    fireEvent.keyDown(picker, { key: "Enter" })
    await submit(role, "Save changes")
    assert.deepEqual(calls, [
        { type: "settings", patch: { enabled: false } },
        { type: "settings", patch: { requiredRoleId: "77" } },
    ])
    assert.deepEqual(bases, [{ enabled: true }, { requiredRoleId: null }])
})

test("Starting needs a channel and a prize, and queues the same start as the command", async () => {
    const { ui, calls } = setup({ settings, giveaways: [] })
    const form = section(ui, "Start a giveaway")
    fireEvent.change(form.getByLabelText("Prize"), { target: { value: " " } })
    await submit(form, "Start giveaway")
    assert.match(form.getByRole("alert").textContent ?? "", /Choose a channel/)
    // A forum cannot hold a card
    const picker = form.getByRole("combobox", { name: "Channel", hidden: true })
    fireEvent.focus(picker)
    fireEvent.change(picker, { target: { value: "uploads" } })
    assert.equal(form.queryByRole("option", { name: /uploads/, hidden: true }) === null, true)
    fireEvent.change(picker, { target: { value: "general" } })
    fireEvent.keyDown(picker, { key: "Enter" })
    await submit(form, "Start giveaway")
    assert.match(form.getByRole("alert").textContent ?? "", /Write the prize/)
    assert.equal(calls.length, 0)
    fireEvent.change(form.getByLabelText("Prize"), { target: { value: "  Game key " } })
    await submit(form, "Start giveaway")
    assert.deepEqual(calls, [{ type: "start", channelId: "124", prize: "Game key", winners: 1, lengthSeconds: 86400 }])
})

test("Giveaway duration accepts seconds through 60 days and rejects out-of-range durations", async () => {
    const { ui, calls } = setup({ settings, giveaways: [] })
    const form = section(ui, "Start a giveaway")
    const picker = form.getByRole("combobox", { name: "Channel", hidden: true })
    fireEvent.focus(picker)
    fireEvent.change(picker, { target: { value: "general" } })
    fireEvent.keyDown(picker, { key: "Enter" })
    fireEvent.change(form.getByLabelText("Prize"), { target: { value: "Sticker pack" } })
    for (const bad of ["59s", "61d", "forever", ""]) {
        setLength(form, bad)
        await submit(form, "Start giveaway")
        assert.match(form.getByRole("alert").textContent ?? "", /from 60s to 60d/)
    }
    assert.equal(calls.length, 0)
    ui.unmount()
    for (const [text, expected] of [
        ["60s", 60],
        ["90s", 90],
        ["1d12h", 129600],
        ["60d", 5184000],
    ] as const) {
        const fresh = setup({ settings, giveaways: [] })
        const freshForm = section(fresh.ui, "Start a giveaway")
        const freshPicker = freshForm.getByRole("combobox", { name: "Channel", hidden: true })
        fireEvent.focus(freshPicker)
        fireEvent.change(freshPicker, { target: { value: "general" } })
        fireEvent.keyDown(freshPicker, { key: "Enter" })
        fireEvent.change(freshForm.getByLabelText("Prize"), { target: { value: "Sticker pack" } })
        setLength(freshForm, text)
        await submit(freshForm, "Start giveaway")
        const last = fresh.calls.at(-1)
        assert(last?.type === "start")
        assert.equal(last.lengthSeconds, expected)
        fresh.ui.unmount()
    }
})

test("A running giveaway can be ended or cancelled, an ended one rerolled, and each shows what staff should know", async () => {
    const { ui, calls } = setup({
        settings,
        giveaways: [
            giveaway(),
            giveaway({
                giveawayNo: 2,
                prize: "Other prize",
                state: "ended",
                phase: "done",
                entrants: 5000,
                capped: true,
                problem: "result-uncertain",
                winners: [
                    { userId: "71", drawNo: 1, dm: "failed" },
                    { userId: "72", drawNo: 1, dm: "sent" },
                ],
            }),
        ],
    })
    await openAll(ui)
    // Each of them cannot be undone, so none is sent before the box beside it is ticked
    for (const [name, button] of [
        ["End now", "Draw winners now"],
        ["Cancel", "Cancel giveaway"],
        ["Draw again", "Draw new winners"],
    ] as const) {
        const form = section(ui, name),
            before = calls.length
        await submit(form, button)
        assert.equal(calls.length, before, name)
        fireEvent.click(form.getByRole("checkbox", { hidden: true }))
        await submit(form, button)
    }
    assert.deepEqual(calls, [
        { type: "end", giveawayNo: 3 },
        { type: "cancel", giveawayNo: 3 },
        { type: "reroll", giveawayNo: 2, count: 2 },
    ])
    const status = section(ui, "Status of giveaway 2")
    const missed = status.getByText("Not reached by DM").parentElement?.textContent ?? ""
    assert.match(missed, /Member 71/)
    assert.doesNotMatch(missed, /Member 72/)
    assert.ok(status.getByText(/Only the first 5,000 entries/))
    assert.ok(status.getByText(/never updates it twice/))
})

test("A finished draw without a winner shows the empty result", async () => {
    const { ui } = setup({
        settings,
        giveaways: [
            giveaway(),
            giveaway({ giveawayNo: 2, state: "ended", phase: "done", entrants: 4 }),
            giveaway({ giveawayNo: 1, state: "cancelled", phase: "done" }),
        ],
    })
    await openAll(ui)
    assert.ok(section(ui, "Status of giveaway 3").getByText(/2 to draw/))
    assert.ok(section(ui, "Status of giveaway 2").getByText(/None, no valid entries/))
    assert.equal(section(ui, "Status of giveaway 1").queryByText(/to draw/) === null, true)
})

test("At the running limit the start form says so", () => {
    const { ui } = setup({
        settings,
        giveaways: Array.from({ length: 25 }, (_, index) => giveaway({ giveawayNo: index + 1 })),
    })
    assert.ok(ui.getByText(/runs the maximum of 25 giveaways/))
})

test("Giveaway running count reflects server-wide total across pages and exposes pagination", async () => {
    const pages: Array<{ collection: string; cursor?: string | undefined }> = []
    const props = {
        remote: {
            family: "giveaways",
            serverId: "2",
            configRevision: 4,
            jobs: [],
            nextCursors: { giveaways: "cursor-page-2" },
            data: {
                settings,
                running: 25,
                giveaways: [giveaway({ giveawayNo: 30 }), giveaway({ giveawayNo: 29, state: "ended", phase: "done" })],
            },
        },
        connected: true,
        catalog,
        loadPage: (collection: string, cursor?: string) => pages.push({ collection, cursor }),
        queue: async (_operation: DashboardConfigurationOperationMap["giveaways"], revision: number) => ({
            queued: true,
            conflict: false,
            revision,
            jobId: "job1",
        }),
    } as unknown as ConfigSectionProps<"giveaways">
    const ui = render(createElement(GiveawaySettingsSection, props))
    assert.ok(ui.getByText(/runs the maximum of 25 giveaways/))
    assert.equal(ui.queryByRole("region", { name: "Start a giveaway", hidden: true }), null)
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Load more giveaways", hidden: true }))
    })
    assert.deepEqual(pages, [{ collection: "giveaways", cursor: "cursor-page-2" }])
})

test("The reminder section shows only the switch and the limit", async () => {
    const calls: Array<DashboardConfigurationOperationMap["reminders"]> = []
    const props = {
        remote: {
            family: "reminders",
            serverId: "2",
            configRevision: 1,
            jobs: [],
            data: { settings: { enabled: true, memberLimit: 25 } },
        },
        connected: true,
        catalog,
        queue: async (operation: DashboardConfigurationOperationMap["reminders"], revision: number) => {
            calls.push(operation)
            return { queued: true, conflict: false, revision, jobId: "job1" }
        },
    } as unknown as ConfigSectionProps<"reminders">
    const ui = render(createElement(ReminderSettingsSection, props))
    const form = section(ui, "Reminders")
    choose(form, "Reminders each member keeps", "5")
    await submit(form, "Save changes")
    const power = section(ui, "Personal reminders")
    fireEvent.click(power.getByRole("checkbox", { name: "Personal reminders", hidden: true }))
    await submit(power, "Save changes")
    assert.deepEqual(calls, [
        { type: "settings", patch: { memberLimit: 5 } },
        { type: "settings", patch: { enabled: false } },
    ])
})

test("Starting a giveaway is disabled with a clear note while giveaways are turned off", () => {
    const { ui } = setup({ settings: { enabled: false, requiredRoleId: null }, giveaways: [] })
    const form = section(ui, "Start a giveaway")
    assert.ok(form.getByText("Giveaways are off"))
    fireEvent.change(form.getByLabelText("Prize"), { target: { value: "Sticker pack" } })
    assert.equal(
        (form.getByRole("button", { name: "Start giveaway", hidden: true }) as HTMLButtonElement).disabled,
        true,
    )
})
