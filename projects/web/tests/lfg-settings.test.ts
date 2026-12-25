import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import type { DashboardConfigurationOperationMap } from "@neonflux/backend/dashboard-contracts"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import { VoiceSettings } from "../src/voice-settings.tsx"
import { DraftScopeProvider } from "../src/drafts.ts"
import { LfgSettings } from "../src/lfg-settings.tsx"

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
        { id: "123", name: "general", type: 0 },
        { id: "124", name: "groups", type: 0 },
        { id: "500", name: "Join to create", type: 2 },
        { id: "501", name: "Lounge", type: 2 },
    ],
}
const settings = {
    enabled: false,
    channelId: null,
    generatorChannelId: null,
    expiryMinutes: 60,
    maxSize: 10,
    memberGroups: 1,
    serverGroups: 20,
}
function setup() {
    const calls: Array<{ operation: DashboardConfigurationOperationMap["lfg"]; revision: number; base: unknown }> = []
    const props = {
        remote: {
            family: "lfg",
            serverId: "2",
            configRevision: 3,
            jobs: [],
            data: { settings, generators: ["500"], open: 2 },
        },
        connected: true,
        catalog,
        queue: async (
            operation: DashboardConfigurationOperationMap["lfg"],
            revision: number,
            _id: string,
            base?: unknown,
        ) => {
            calls.push({ operation, revision, base })
            return { queued: true, conflict: false, revision, jobId: "job1" }
        },
    } as unknown as ConfigSectionProps<"lfg">
    return { ui: render(createElement(LfgSettings, props)), calls }
}
const choose = (form: ReturnType<typeof within>, label: string, text: string) => {
    const picker = form.getByRole("combobox", { name: label, hidden: true })
    fireEvent.change(picker, { target: { value: text } })
    fireEvent.keyDown(picker, { key: "Enter" })
}
/** A number that is not one of the named ones */
const setSize = (form: ReturnType<typeof within>, value: string) => {
    if (!form.queryByLabelText("Number of people"))
        fireEvent.click(
            within(form.getByRole("group", { name: "Most people in a group", hidden: true })).getByRole("radio", {
                name: "Other",
                hidden: true,
            }),
        )
    fireEvent.change(form.getByLabelText("Number of people"), { target: { value } })
}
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

test("Voice setup returns the selected generator to the unsaved group form without applying either form", async () => {
    const opened: string[] = []
    const saved: DashboardConfigurationOperationMap["lfg"][] = []
    const common = { catalog, connected: true, userId: "9", openSection: (section: string) => opened.push(section) }
    const remote = { serverId: "2", configRevision: 1, jobs: [] }
    const groups = (generators: string[]) =>
        createElement(
            DraftScopeProvider,
            { value: { userId: "9", serverId: "2", section: "lfg" } },
            createElement(LfgSettings, {
                ...common,
                remote: { ...remote, family: "lfg", data: { settings, generators, open: 0 } },
                queue: async (op) => {
                    saved.push(op)
                    return { queued: true, conflict: false, revision: 1, jobId: "one" }
                },
            }),
        )
    const ui = render(groups([]))
    setSize(within(ui.getByRole("region", { name: "Groups" })), "6")
    fireEvent.click(ui.getByRole("button", { name: "Set up voice rooms" }))
    ui.rerender(
        createElement(VoiceSettings, {
            ...common,
            remote: {
                ...remote,
                family: "voice",
                data: {
                    generators: ["500", "501"].map((channelId) => ({
                        channelId,
                        categoryId: null,
                        template: "{owner}",
                        userLimit: null,
                        region: null,
                        revision: 1,
                        createdAt: 1,
                        updatedAt: 2,
                    })),
                    rooms: 0,
                },
            },
            queue: async () => {
                throw new Error("Unexpected save")
            },
        }),
    )
    fireEvent.click(ui.getByRole("button", { name: "Use Lounge for groups" }))
    assert.deepEqual(opened, ["voice", "lfg"])
    ui.rerender(groups(["500", "501"]))
    assert.equal(saved.length, 0)
    await submit(within(ui.getByRole("region", { name: "Groups" })))
    assert.equal(saved[0]?.patch.maxSize, 6)
    assert.equal(saved[0]?.patch.generatorChannelId, "501")
})

test("Saving sends the changed group settings, offers only channels that open rooms and checks the bounds first", async () => {
    const { ui, calls } = setup()
    const form = within(ui.getByRole("region", { name: "Groups", hidden: true }))
    assert.ok(ui.getByText(/2 groups open right now/))
    choose(form, "Channel", "groups")
    // Only generators are offered, not the ordinary voice channel
    const generator = form.getByRole("combobox", { name: "Full groups get a room from", hidden: true })
    fireEvent.change(generator, { target: { value: "Lounge" } })
    assert.ok(within(document.body).queryByRole("option", { name: /Lounge/, hidden: true }) === null)
    choose(form, "Full groups get a room from", "Join to create")
    setSize(form, "30")
    await submit(form)
    assert.equal(calls.length, 0)
    assert.ok(form.getByRole("alert").textContent?.includes("between 2 and 25"))
    setSize(form, "5")
    await submit(form)
    assert.deepEqual(calls, [
        {
            operation: {
                type: "settings",
                patch: { channelId: "124", generatorChannelId: "500", maxSize: 5 },
            },
            revision: 3,
            base: { channelId: null, generatorChannelId: null, maxSize: 10 },
        },
    ])
})

test("The switch leaves the group settings alone", async () => {
    const { ui, calls } = setup()
    const form = within(ui.getByRole("region", { name: "Looking for group", hidden: true }))
    fireEvent.click(form.getByRole("checkbox", { name: "Looking for group", hidden: true }))
    await submit(form)
    assert.deepEqual(calls, [
        { operation: { type: "settings", patch: { enabled: true } }, revision: 3, base: { enabled: false } },
    ])
})
