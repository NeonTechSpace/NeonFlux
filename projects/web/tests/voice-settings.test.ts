import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import type {
    DashboardConfigurationDataMap,
    DashboardConfigurationOperationMap,
} from "@neonflux/backend/dashboard-contracts"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import { VoiceSettings } from "../src/voice-settings.tsx"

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
const catalog = {
    serverId: "2",
    roles: [],
    channels: [
        { id: "501", name: "Join to create", type: 2 },
        { id: "789", name: "Voice rooms", type: 4 },
        { id: "123", name: "General", type: 0 },
    ],
}
const generator = {
    channelId: "501",
    categoryId: "789",
    template: "{owner}'s room",
    userLimit: null,
    region: null,
    revision: 3,
    createdAt: 1,
    updatedAt: 2,
}
function setup(data: DashboardConfigurationDataMap["voice"], voiceRegions?: Array<{ id: string; name: string }>) {
    const calls: Array<{ operation: DashboardConfigurationOperationMap["voice"]; revision: number }> = []
    const props = {
        remote: { family: "voice", serverId: "2", configRevision: 7, jobs: [], data },
        connected: true,
        catalog: { ...catalog, ...(voiceRegions ? { voiceRegions } : {}) },
        queue: async (operation: DashboardConfigurationOperationMap["voice"], revision: number) => {
            calls.push({ operation, revision })
            return { queued: true, conflict: false, revision, jobId: "job1" }
        },
    } as unknown as ConfigSectionProps<"voice">
    return { ui: render(createElement(VoiceSettings, props)), calls }
}
const section = (ui: ReturnType<typeof render>, name: string) => within(ui.getByRole("region", { name, hidden: true }))
async function submit(form: ReturnType<typeof within>) {
    await act(async () => {
        fireEvent.submit(
            form
                .getAllByRole("button", { hidden: true })
                .find((button: HTMLElement) => button.getAttribute("type") === "submit")!
                .closest("form")!,
        )
    })
}
const choose = (form: ReturnType<typeof within>, group: string, name: string) =>
    fireEvent.click(
        within(form.getByRole("group", { name: group, hidden: true })).getByRole("radio", { name, hidden: true }),
    )
/** A number that is not one of the named ones */
const setSize = (form: ReturnType<typeof within>, value: string) => {
    choose(form, "Room for", "Other")
    fireEvent.change(form.getByLabelText("Number of people"), { target: { value } })
}
/** An item mounts what it holds once it is opened */
const openAll = async (ui: ReturnType<typeof render>) => {
    for (const details of ui.container.querySelectorAll("details.item"))
        await act(async () => {
            ;(details as HTMLDetailsElement).open = true
            fireEvent(details, new window.Event("toggle"))
        })
}
// Clicks a form's button once and checks the form asks for no confirmation tick first
async function clickOnce(form: ReturnType<typeof within>, name: string) {
    assert.equal(form.queryAllByRole("checkbox", { hidden: true }).length, 0)
    const button = form.getByRole("button", { name, hidden: true }) as HTMLButtonElement
    assert.equal(button.disabled, false)
    await act(async () => {
        fireEvent.click(button)
    })
}

test("Adding a generator queues every room setting with the shared configuration revision", async () => {
    const { ui, calls } = setup({ generators: [], rooms: 0 })
    const form = section(ui, "Add voice rooms")
    fireEvent.change(form.getByLabelText("Its name"), { target: { value: "Lobby" } })
    const picker = form.getByRole("combobox", { name: "Category for the rooms", hidden: true })
    fireEvent.change(picker, { target: { value: "voice" } })
    fireEvent.keyDown(picker, { key: "Enter" })
    fireEvent.change(form.getByLabelText(/^Rooms are called/), { target: { value: "{owner} hangout" } })
    setSize(form, "6")
    fireEvent.change(form.getByLabelText(/^Voice region/), { target: { value: "eu-west" } })
    await submit(form)
    assert.deepEqual(calls, [
        {
            operation: {
                type: "generator-add",
                channelName: "Lobby",
                categoryId: "789",
                template: "{owner} hangout",
                userLimit: 6,
                region: "eu-west",
                panel: true,
            },
            revision: 7,
        },
    ])
})

test("A voice region is chosen by name from the ones Fluxer offers", async () => {
    const { ui, calls } = setup({ generators: [], rooms: 0 }, [
        { id: "eu-west", name: "Western Europe" },
        { id: "us-east", name: "Eastern US" },
    ])
    const form = section(ui, "Add voice rooms")
    const region = form.getByRole("combobox", { name: /^Voice region/, hidden: true })
    fireEvent.change(region, { target: { value: "western" } })
    fireEvent.keyDown(region, { key: "Enter" })
    await submit(form)
    assert.equal((calls[0]?.operation as { region?: string }).region, "eu-west")
})

test("Adding a generator with the shown defaults queues it without any edit", async () => {
    const { ui, calls } = setup({ generators: [], rooms: 0 })
    const form = section(ui, "Add voice rooms")
    assert.equal((form.getByRole("button", { name: "Create", hidden: true }) as HTMLButtonElement).disabled, false)
    await submit(form)
    assert.deepEqual(calls, [
        {
            operation: {
                type: "generator-add",
                channelName: "Join to create",
                categoryId: null,
                template: "{owner}'s room",
                userLimit: null,
                region: null,
                panel: true,
            },
            revision: 7,
        },
    ])
})

test("A server with ten channels that open rooms offers no more, and tells how many rooms are open", () => {
    const { ui } = setup({
        generators: Array.from({ length: 10 }, (_, index) => ({ ...generator, channelId: String(600 + index) })),
        rooms: 3,
    })
    assert.equal(ui.queryByRole("region", { name: "Add voice rooms", hidden: true }), null)
    assert.ok(ui.getByText(/can have 10 channels that open rooms/))
    assert.ok(ui.getByText(/3 rooms open right now/))
})

test("Generator settings keep the exact revision and only rename when the name changes", async () => {
    const { ui, calls } = setup({ generators: [generator], rooms: 2 })
    await openAll(ui)
    const form = section(ui, "Rooms of Join to create")
    fireEvent.change(form.getByLabelText(/^Rooms are called/), { target: { value: "Room of {owner}" } })
    await submit(form)
    assert.deepEqual(calls[0]?.operation, {
        type: "generator-set",
        channelId: "501",
        expectedRevision: 3,
        patch: { categoryId: "789", template: "Room of {owner}", userLimit: null, region: null, panel: true },
    })
    cleanup()
    const renamed = setup({ generators: [generator], rooms: 2 })
    await openAll(renamed.ui)
    const again = section(renamed.ui, "Rooms of Join to create")
    fireEvent.change(again.getByLabelText("Channel people join"), { target: { value: "Gaming" } })
    setSize(again, "12")
    await submit(again)
    assert.deepEqual(renamed.calls[0]?.operation, {
        type: "generator-set",
        channelId: "501",
        expectedRevision: 3,
        patch: {
            channelName: "Gaming",
            categoryId: "789",
            template: "{owner}'s room",
            userLimit: 12,
            region: null,
            panel: true,
        },
    })
    cleanup()
    // The controls card can be turned off on existing generators and on initial add
    const panel = setup({ generators: [{ ...generator, panel: false }], rooms: 0 })
    await openAll(panel.ui)
    const card = section(panel.ui, "Rooms of Join to create")
    const box = card.getByLabelText(/^Post a card in each room/) as HTMLInputElement
    assert.equal(box.checked, false)
    const addForm = section(panel.ui, "Add voice rooms")
    const addBox = addForm.getByLabelText(/^Post a card in each room/) as HTMLInputElement
    assert.equal(addBox.checked, true)
    fireEvent.click(addBox)
    await submit(addForm)
    assert.equal((panel.calls[0]?.operation as { panel?: boolean }).panel, false)
    fireEvent.click(box)
    await submit(card)
    assert.deepEqual((panel.calls[1]?.operation as { patch: { panel: boolean } }).patch.panel, true)
})

test("Invalid templates never reach the queue, and a generator is removed on the first click", async () => {
    const { ui, calls } = setup({ generators: [generator], rooms: 0 })
    await openAll(ui)
    const settings = section(ui, "Rooms of Join to create")
    fireEvent.change(settings.getByLabelText(/^Rooms are called/), { target: { value: "{user} room" } })
    await submit(settings)
    assert.ok(settings.getByRole("alert").textContent?.includes("{owner} is the only word in braces"))
    assert.equal(calls.length, 0)
    await clickOnce(section(ui, "Stop opening rooms from Join to create"), "Stop opening rooms")
    assert.deepEqual(calls[0]?.operation, { type: "generator-remove", channelId: "501", expectedRevision: 3 })
})

test("A generator missing from the loaded channel list reloads it once, then shows its name or an unavailable label", () => {
    let refreshes = 0
    const fresh = { ...generator, channelId: "777" }
    const props = (data: DashboardConfigurationDataMap["voice"], channels = catalog.channels) =>
        ({
            remote: { family: "voice", serverId: "2", configRevision: 7, jobs: [], data },
            connected: true,
            catalog: { ...catalog, channels },
            catalogLoading: false,
            refreshCatalog: () => {
                refreshes++
            },
            queue: async () => ({ queued: true, conflict: false, revision: 7, jobId: "job1" }),
        }) as unknown as ConfigSectionProps<"voice"> & { refreshCatalog: () => void }
    const ui = render(createElement(VoiceSettings, props({ generators: [fresh], rooms: 0 })))
    assert.equal(refreshes, 1)
    assert.ok(ui.getByText("Loading channel name"))
    ui.rerender(
        createElement(
            VoiceSettings,
            props({ generators: [fresh], rooms: 0 }, [...catalog.channels, { id: "777", name: "New lobby", type: 2 }]),
        ),
    )
    assert.ok(ui.getByText("New lobby"))
    assert.equal(refreshes, 1)
    ui.rerender(createElement(VoiceSettings, props({ generators: [fresh], rooms: 0 })))
    assert.ok(ui.getByText("Unavailable channel 777"))
    assert.equal(refreshes, 1)
    ui.rerender(
        createElement(
            VoiceSettings,
            props({ generators: [{ ...fresh, revision: 4 }], rooms: 0 }, [
                ...catalog.channels,
                { id: "777", name: "New lobby", type: 2 },
            ]),
        ),
    )
    assert.equal(refreshes, 2, "a renamed generator reloads the channel list once more")
})

test("Attaching an existing voice channel offers only non-generator voice channels and queues existingChannelId", async () => {
    const { ui, calls } = setup({ generators: [generator], rooms: 0 })
    const attach = section(ui, "Add voice rooms")
    choose(attach, "People join", "One that exists")
    const picker = attach.getByRole("combobox", { name: "Voice channel", hidden: true })
    // 501 is already a generator and 123 is text, so neither is offered
    fireEvent.change(picker, { target: { value: "Join" } })
    assert.ok(attach.queryByRole("option", { name: /Join to create/, hidden: true }) === null)
    fireEvent.change(picker, { target: { value: "General" } })
    assert.ok(attach.queryByRole("option", { name: /General/, hidden: true }) === null)
    cleanup()
    const fresh = setup({ generators: [], rooms: 0 }),
        form = section(fresh.ui, "Add voice rooms")
    fireEvent.change(form.getByLabelText(/^Rooms are called/), { target: { value: "{owner} study" } })
    choose(form, "People join", "One that exists")
    assert.ok(form.getByText(/Rin study/))
    assert.equal(form.queryByLabelText("Its name"), null)
    const voicePicker = form.getByRole("combobox", { name: "Voice channel", hidden: true })
    fireEvent.change(voicePicker, { target: { value: "Join" } })
    fireEvent.keyDown(voicePicker, { key: "Enter" })
    const catPicker = form.getByRole("combobox", { name: "Category for the rooms", hidden: true })
    fireEvent.change(catPicker, { target: { value: "Voice" } })
    fireEvent.keyDown(catPicker, { key: "Enter" })
    await submit(form)
    assert.deepEqual(fresh.calls, [
        {
            operation: {
                type: "generator-add",
                existingChannelId: "501",
                channelName: "Join to create",
                categoryId: "789",
                template: "{owner} study",
                userLimit: null,
                region: null,
                panel: true,
            },
            revision: 7,
        },
    ])
    assert.equal(calls.length, 0)
})
