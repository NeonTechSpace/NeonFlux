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
const { render, fireEvent, cleanup, act } = await import("@testing-library/react")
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

test("The jail section states its limits, shows setup problems and runs setup, with no way to jail a member from here", async () => {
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
    assert.ok(ui.getByText(/swap a member's roles for the jail role/))
    assert.ok(ui.getByText("Role: Jailed"))
    assert.ok(ui.getByText("Setup: 3 of 4 channels"))
    assert.ok(ui.getByText("general: Failed"))
    assert.ok(ui.getByText(/Jailed: 1\./))
    assert.equal(ui.queryByText(/Member 30/) === null, true)
    await save(ui, "Run setup")
    assert.deepEqual(calls, [{ type: "setup" }])
    assert.equal(ui.queryByRole("button", { name: /^Jail member/, hidden: true }) === null, true)
})

test("With no jail the section reads off and asks for nothing", () => {
    const { ui } = setup("jail", jailView())
    assert.ok(ui.getByText("Off. Members already jailed stay jailed"))
    assert.ok(ui.getByText("Role: None"))
})

test("Jail channel pickers offer only text and announcement channels", () => {
    const props = {
        remote: { family: "jail" as const, serverId: "2", configRevision: 4, jobs: [], data: jailView() },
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
    }
    const ui = render(createElement(JailSettings, props as unknown as ConfigSectionProps<"jail">))
    for (const label of ["Jail channel (optional)", "Jail channel"]) {
        fireEvent.focus(ui.getByRole("combobox", { name: label }))
        const listbox = ui.getByRole("listbox", { name: label })
        const names = Array.from(listbox.querySelectorAll('[role="option"]')).map((node) => node.textContent ?? "")
        assert.deepEqual(names, ["jail-chat101", "jail-news102"])
    }
})

test("The rights section states what it cannot limit and sends each change as one operation", async () => {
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
    assert.ok(ui.getByText(/without giving them real Fluxer permissions/))
    assert.ok(ui.getByText(/Only the server owner can turn this on/))
    assert.ok(ui.getByText("Staff: Kick, Ban and unban"))
    // Any manager reads this section, so it counts who is suspended and names nobody
    assert.ok(ui.getByText("2"))
    assert.equal(ui.queryByText(/Member \d+/) === null, true)
    await save(ui, "Revoke")
    assert.deepEqual(calls, [{ type: "revoke", roleId: "50" }])
})

test("Revoking rights lets staff uncheck rights to keep or keep all checked to revoke every right", async () => {
    const { ui, calls } = setup(
        "rights",
        rightsView({
            settings: {
                ...defaultRightsSettings(),
                enabled: true,
                grants: [{ roleId: "50", rights: ["kick", "ban", "timeout"] }],
            },
        }),
    )
    const form = ui.getByRole("region", { name: "Revoke from Staff", hidden: true })
    const boxes = Array.from(form.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[]
    assert.equal(boxes.length, 3)
    assert.ok(boxes.every((box) => box.checked))
    // Unchecking every right refuses to queue
    fireEvent.click(boxes[0]!)
    fireEvent.click(boxes[1]!)
    fireEvent.click(boxes[2]!)
    await save(ui, "Revoke")
    assert.equal(calls.length, 0)
    assert.match(form.textContent ?? "", /Choose at least one right to revoke/)
    // Checking two rights revokes only those rights
    fireEvent.click(boxes[0]!)
    fireEvent.click(boxes[2]!)
    await save(ui, "Revoke")
    assert.deepEqual(calls, [{ type: "revoke", roleId: "50", rights: ["kick", "timeout"] }])
})

test("A member is cleared by ID, and a bad ID is not sent", async () => {
    const { ui, calls } = setup("rights", rightsView())
    await save(ui, "Clear member")
    assert.deepEqual(calls, [])
    fireEvent.change(ui.getByLabelText("Member ID"), { target: { value: "12345" } })
    await save(ui, "Clear member")
    assert.deepEqual(calls, [{ type: "clear", userId: "12345" }])
})

test("A grant needs a role and a right, and a limit outside its range is not sent", async () => {
    const { ui, calls } = setup("rights", rightsView())
    assert.ok(ui.getByText("Off. Staff roles need the real Fluxer permission"))
    assert.ok(ui.getByText("No role holds a right"))
    await save(ui, "Grant")
    assert.deepEqual(calls, [])
    const count = ui.getAllByLabelText("Count")[0] as HTMLInputElement
    fireEvent.change(count, { target: { value: "51" } })
    await save(ui, "Save limit")
    assert.deepEqual(calls, [])
    fireEvent.change(count, { target: { value: "2" } })
    await save(ui, "Save limit")
    assert.deepEqual(calls, [{ type: "limit", right: "kick", count: 2, minutes: 10 }])
    assert.ok(ui.getByRole("heading", { level: 2, name: "Suspended members" }))
})

test("Rights grant validation reports FormInputError directly and jail role/channel forms reject cleared IDs", async () => {
    const rights = setup("rights", rightsView())
    const grantForm = rights.ui.getByRole("region", { name: "Grant rights to a role", hidden: true })
    fireEvent.click(grantForm.querySelector('input[type="checkbox"]')!)
    await save(rights.ui, "Grant")
    assert.equal(rights.calls.length, 0)
    assert.equal(grantForm.querySelector('[role="alert"]')?.textContent, "Choose a role and at least one right")
    cleanup()

    const jail = setup("jail", jailView({ settings: { enabled: true, roleId: "60", channelId: "123" } }))
    const roleForm = jail.ui.getByRole("region", { name: "Jail role", hidden: true })
    fireEvent.click(roleForm.querySelector('button[aria-label="Remove Jailed"]')!)
    await save(jail.ui, "Save role")
    assert.equal(jail.calls.length, 0)
    assert.match(roleForm.querySelector('[role="alert"]')?.textContent ?? "", /Enter a valid jail role/)
})
