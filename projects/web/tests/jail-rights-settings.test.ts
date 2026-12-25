import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import { defaultJailSettings, type JailView } from "@neonflux/contracts/jail"
import { defaultRightsSettings, type RightsView } from "@neonflux/contracts/rights"
import type { DashboardConfigurationOperationMap } from "@neonflux/backend/dashboard-contracts"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import { JailSettings } from "../src/jail-settings.tsx"
import { RightsSettings } from "../src/rights-settings.tsx"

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
    roles: [
        { id: "2", name: "everyone", position: 0 },
        { id: "60", name: "Jailed", position: 1 },
        { id: "50", name: "Staff", position: 2 },
    ],
    channels: [
        { id: "123", name: "general", type: 0 },
        { id: "124", name: "Info", type: 4 },
    ],
}
function setup<F extends "jail" | "rights">(family: F, data: unknown) {
    const calls: Array<DashboardConfigurationOperationMap[F]> = []
    const props = {
        remote: { family, serverId: "2", configRevision: 4, jobs: [], data },
        connected: true,
        catalog,
        queue: async (operation: DashboardConfigurationOperationMap[F], revision: number) => {
            calls.push(operation)
            return { queued: true, conflict: false, revision, jobId: "job1" }
        },
    }
    const element =
        family === "jail"
            ? createElement(JailSettings, props as unknown as ConfigSectionProps<"jail">)
            : createElement(RightsSettings, props as unknown as ConfigSectionProps<"rights">)
    return { ui: render(element), calls }
}
const save = async (ui: ReturnType<typeof render>, label: string) => {
    const button = ui.getAllByRole("button", { name: label, hidden: true })[0] as HTMLButtonElement
    await act(async () => {
        fireEvent.submit(button.closest("form")!)
    })
}
const section = (ui: ReturnType<typeof render>, name: string) => within(ui.getByRole("region", { name, hidden: true }))
const send = (form: ReturnType<typeof within>) =>
    act(async () => {
        fireEvent.submit(
            form
                .getAllByRole("button", { hidden: true })
                .find((item: HTMLElement) => item.closest("form"))!
                .closest("form")!,
        )
    })
const jailView = (fields: Partial<JailView> = {}): JailView => ({
    settings: defaultJailSettings(),
    setup: null,
    count: 0,
    ...fields,
})
const rightsView = (fields: Partial<RightsView> = {}): RightsView => ({
    settings: defaultRightsSettings(),
    suspendedCount: 0,
    ...fields,
})

test("The jail page counts who is in jail, shows the channels it could not close and closes them again, with no way to jail from here", async () => {
    const { ui, calls } = setup(
        "jail",
        jailView({
            settings: { enabled: true, roleId: "60", channelId: "123" },
            setup: {
                state: "done",
                total: 4,
                done: 3,
                problems: [{ channelId: "123", state: "failed" }],
                moreProblems: 0,
                updatedAt: at,
            },
            count: 1,
        }),
    )
    assert.ok(ui.getByRole("heading", { name: "1 member in jail" }))
    assert.ok(ui.getByText("Jailed", { selector: ".guard-value" }))
    assert.ok(ui.getByText("1 still open"))
    assert.ok(ui.getByText("#general: Failed"))
    assert.equal(ui.queryByText(/Member 30/) === null, true)
    await save(ui, "Close the channels again")
    assert.deepEqual(calls, [{ type: "setup" }])
    assert.equal(ui.queryByRole("button", { name: /^Jail member/, hidden: true }) === null, true)
})

test("Without a jail there is one thing to do, and turning it off keeps members inside", async () => {
    const { ui, calls } = setup("jail", jailView())
    assert.equal(ui.queryByRole("region", { name: "Jail role", hidden: true }) === null, true)
    await save(ui, "Set up jail")
    assert.deepEqual(calls, [{ type: "setup" }])
    cleanup()
    const off = setup("jail", jailView({ settings: { enabled: false, roleId: "60", channelId: "123" }, count: 2 }))
    assert.ok(off.ui.getByRole("heading", { name: "2 members in jail, also while this is off" }))
    const power = section(off.ui, "Jail")
    fireEvent.click(power.getByRole("checkbox"))
    await send(power)
    assert.deepEqual(off.calls, [{ type: "module", enabled: true }])
})

test("Jail channel pickers offer only text and announcement channels", () => {
    const props = (data: JailView) => ({
        remote: { family: "jail" as const, serverId: "2", configRevision: 4, jobs: [], data },
        connected: true,
        catalog: {
            serverId: "2",
            roles: catalog.roles,
            channels: [
                { id: "101", name: "jail-chat", type: 0 },
                { id: "102", name: "jail-news", type: 5 },
                { id: "103", name: "Voice", type: 2 },
                { id: "104", name: "Category", type: 4 },
                { id: "105", name: "Stage", type: 13 },
                { id: "106", name: "Forum", type: 15 },
                { id: "107", name: "Media", type: 16 },
                { id: "108", name: "Link", type: 998 },
            ],
        },
        queue: async () => ({ queued: true, conflict: false, revision: 4, jobId: "job1" }),
    })
    const ready = { enabled: true, roleId: "60", channelId: "999" }
    for (const [label, data] of [
        ["Jail channel (optional)", jailView()],
        ["Jail channel", jailView({ settings: ready })],
    ] as const) {
        const ui = render(createElement(JailSettings, props(data) as unknown as ConfigSectionProps<"jail">))
        fireEvent.focus(ui.getByRole("combobox", { name: label, hidden: true }))
        const listbox = ui.getByRole("listbox", { name: label, hidden: true })
        const names = Array.from(listbox.querySelectorAll('[role="option"]')).map((node) => node.textContent ?? "")
        assert.deepEqual(names, ["jail-chat", "jail-news"])
        cleanup()
    }
})

test("The rights page names each role's rights, counts who is suspended without naming anyone and takes everything back", async () => {
    const { ui, calls } = setup(
        "rights",
        rightsView({
            settings: {
                ...defaultRightsSettings(),
                enabled: true,
                grants: [{ roleId: "50", rights: ["kick", "ban"] }],
            },
            suspendedCount: 2,
        }),
    )
    assert.ok(ui.getByText(/Only the server owner can change this/))
    assert.ok(ui.getByText("Kick and 1 more"))
    // Any manager reads this page, so it counts who is suspended and names nobody
    assert.ok(ui.getByText("2", { selector: ".guard-value" }))
    assert.equal(ui.queryByText(/Member \d+/) === null, true)
    await save(ui, "Revoke everything")
    assert.deepEqual(calls, [{ type: "revoke", roleId: "50" }])
})

test("A role's right is one switch, which grants or revokes that right alone", async () => {
    const { ui, calls } = setup(
        "rights",
        rightsView({
            settings: {
                ...defaultRightsSettings(),
                enabled: true,
                grants: [{ roleId: "50", rights: ["kick", "ban"] }],
            },
        }),
    )
    const held = (name: string) => section(ui, name).getByRole("checkbox", { hidden: true }) as HTMLInputElement
    assert.deepEqual([held("Staff: Kick").checked, held("Staff: Time out").checked], [true, false])
    for (const name of ["Staff: Kick", "Staff: Time out"]) {
        fireEvent.click(held(name))
        await send(section(ui, name))
    }
    assert.deepEqual(calls, [
        { type: "revoke", roleId: "50", rights: ["kick"] },
        { type: "grant", roleId: "50", rights: ["timeout"] },
    ])
})

test("A member is cleared by ID, and a bad ID is not sent", async () => {
    const { ui, calls } = setup("rights", rightsView())
    await save(ui, "Give rights back")
    assert.deepEqual(calls, [])
    fireEvent.change(ui.getByLabelText("Member ID"), { target: { value: "12345" } })
    await save(ui, "Give rights back")
    assert.deepEqual(calls, [{ type: "clear", userId: "12345" }])
})

test("A limit outside its range is not sent, and one inside is", async () => {
    const { ui, calls } = setup("rights", rightsView())
    const limit = section(ui, "Limit: Kick")
    fireEvent.change(limit.getByLabelText("Kick"), { target: { value: "51" } })
    await send(limit)
    assert.deepEqual(calls, [])
    fireEvent.change(limit.getByLabelText("Kick"), { target: { value: "2" } })
    await send(limit)
    assert.deepEqual(calls, [{ type: "limit", right: "kick", count: 2, minutes: 10 }])
})

test("Rights grant validation reports FormInputError directly and jail role/channel forms reject cleared IDs", async () => {
    const rights = setup("rights", rightsView())
    const grantForm = rights.ui.getByRole("region", { name: "Grant rights to a role", hidden: true })
    fireEvent.click(grantForm.querySelector('input[type="checkbox"]')!)
    await save(rights.ui, "Grant rights")
    assert.equal(rights.calls.length, 0)
    assert.equal(grantForm.querySelector('[role="alert"]')?.textContent, "Choose a role and at least one right")
    cleanup()

    const jail = setup("jail", jailView({ settings: { enabled: true, roleId: "60", channelId: "123" } }))
    const roleForm = jail.ui.getByRole("region", { name: "Jail role", hidden: true })
    fireEvent.click(roleForm.querySelector('button[aria-label="Remove Jailed"]')!)
    await send(section(jail.ui, "Jail role"))
    assert.equal(jail.calls.length, 0)
    assert.match(roleForm.querySelector('[role="alert"]')?.textContent ?? "", /Enter a valid jail role/)
})
