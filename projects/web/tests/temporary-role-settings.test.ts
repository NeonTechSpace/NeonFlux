import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import type {
    DashboardConfigurationDataMap,
    DashboardConfigurationOperationMap,
} from "@neonflux/backend/dashboard-contracts"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import { TemporaryRoleSettings } from "../src/temporary-role-settings.tsx"
import { localTime } from "../src/time.ts"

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
    channels: [],
    roles: [
        { id: "2", name: "@everyone", position: 0 },
        { id: "41", name: "Event winner", position: 2 },
        { id: "42", name: "Helper", position: 3 },
    ],
}
const grant = {
    grantId: "g1",
    userId: "70",
    roleId: "41",
    joinedAt: "2026-01-01T00:00:00.000Z",
    endsAt: Date.parse("2026-02-01T12:30:00Z"),
    grantedBy: "71",
    createdAt: 1,
    updatedAt: 1,
    sourceId: "temp_g1_1",
}
function setup(data: DashboardConfigurationDataMap["temproles"]) {
    const calls: Array<{ operation: DashboardConfigurationOperationMap["temproles"]; revision: number }> = []
    const props = {
        remote: { family: "temproles", serverId: "2", configRevision: 4, jobs: [], data },
        connected: true,
        catalog,
        queue: async (operation: DashboardConfigurationOperationMap["temproles"], revision: number) => {
            calls.push({ operation, revision })
            return { queued: true, conflict: false, revision, jobId: "job1" }
        },
    } as unknown as ConfigSectionProps<"temproles">
    return { ui: render(createElement(TemporaryRoleSettings, props)), calls }
}
const section = (ui: ReturnType<typeof render>, name: string) => within(ui.getByRole("region", { name, hidden: true }))
const summaries = (ui: ReturnType<typeof render>, name: string) =>
    Array.from(ui.getByRole("region", { name, hidden: true }).querySelectorAll("details > summary")).map(
        (item) => item.textContent,
    )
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

test("Active grants show their role, end time and any problem that keeps a role in place", (test) => {
    test.mock.timers.enable({ apis: ["Date"], now: grant.endsAt + 60000 })
    const { ui } = setup({
        settings: { roles: [] },
        grants: [
            { ...grant, endsAt: grant.endsAt + 3600000 },
            { ...grant, grantId: "g2", roleId: "42", problem: "permission" },
        ],
        more: true,
    })
    const list = section(ui, "Active temporary roles")
    const end = localTime(grant.endsAt)
    assert.deepEqual(summaries(ui, "Active temporary roles"), [
        `Member 70: Event winner, ends ${localTime(grant.endsAt + 3600000)}`,
        `Member 70: Helper, ended ${end} and not removed yet. NeonFlux lacks Manage roles. Grant it to the NeonFlux role`,
    ])
    assert.ok(list.getByText(/Showing the 100 that end first/))
})

test("A problem recorded before the end time is not shown as an ended grant", (test) => {
    test.mock.timers.enable({ apis: ["Date"], now: grant.endsAt - 60000 })
    const { ui } = setup({
        settings: { roles: [] },
        grants: [{ ...grant, problem: "refused" }],
        more: false,
    })
    assert.deepEqual(summaries(ui, "Active temporary roles"), [
        `Member 70: Event winner, ends ${localTime(grant.endsAt)} and needs attention. Fluxer refused the role change`,
    ])
})

test("A grant that waits for its member says why and that NeonFlux tries again", (test) => {
    test.mock.timers.enable({ apis: ["Date"], now: grant.endsAt - 60000 })
    const { ui } = setup({
        settings: { roles: [] },
        grants: [{ ...grant, problem: "waiting" }],
        more: false,
    })
    assert.deepEqual(summaries(ui, "Active temporary roles"), [
        `Member 70: Event winner, ends ${localTime(grant.endsAt)}. Waits for the member, who needs to accept the rules, or a timeout, quarantine or the DEFCON level blocks the role. NeonFlux tries again within 10 minutes`,
    ])
})

test("Editing the longest duration keeps a default that is not a whole number of minutes", async () => {
    const { ui, calls } = setup({
        settings: { roles: [{ roleId: "41", defaultSeconds: 90, maxSeconds: 3600 }] },
        grants: [],
        more: false,
    })
    assert.ok(ui.getByText("Event winner: Default 90s, longest 1h"))
    const existing = section(ui, "Defaults for Event winner")
    fireEvent.change(existing.getByLabelText("Longest duration"), { target: { value: "2h" } })
    await submit(existing)
    assert.deepEqual(calls[0]?.operation, { type: "role", roleId: "41", defaultSeconds: 90, maxSeconds: 7200 })
})

test("Role defaults queue both durations with the shared configuration revision, and invalid durations never reach the queue", async () => {
    const { ui, calls } = setup({
        settings: { roles: [{ roleId: "41", defaultSeconds: 604800 }] },
        grants: [],
        more: false,
    })
    assert.ok(ui.getByText("Event winner: Default 1w, longest none"))
    const form = section(ui, "Add role defaults")
    const picker = form.getByRole("combobox", { name: "Role", hidden: true })
    fireEvent.change(picker, { target: { value: "help" } })
    fireEvent.keyDown(picker, { key: "Enter" })
    fireEvent.change(form.getByLabelText("Default duration"), { target: { value: "forever" } })
    await submit(form)
    assert.ok(form.getByRole("alert").textContent?.includes("s, m, h, d or w"))
    fireEvent.change(form.getByLabelText("Default duration"), { target: { value: "40d" } })
    fireEvent.change(form.getByLabelText("Longest duration"), { target: { value: "30d" } })
    await submit(form)
    assert.ok(form.getByRole("alert").textContent?.includes("longer than the longest"))
    assert.equal(calls.length, 0)
    // Compound durations follow chat, which takes units in w, d, h, m, s order and each once
    fireEvent.change(form.getByLabelText("Default duration"), { target: { value: "12h1d" } })
    await submit(form)
    assert.ok(form.getByRole("alert").textContent?.includes("s, m, h, d or w"))
    assert.equal(calls.length, 0)
    fireEvent.change(form.getByLabelText("Default duration"), { target: { value: "1d12h" } })
    await submit(form)
    assert.deepEqual(calls, [
        { operation: { type: "role", roleId: "42", defaultSeconds: 129600, maxSeconds: 2592000 }, revision: 4 },
    ])
    // Clearing both durations of a role with defaults removes them
    const existing = section(ui, "Defaults for Event winner")
    fireEvent.change(existing.getByLabelText("Default duration"), { target: { value: "" } })
    await submit(existing)
    assert.deepEqual(calls[1]?.operation, { type: "role", roleId: "41", defaultSeconds: null, maxSeconds: null })
})

test("Temporary role member grants queue add, set and remove operations", async (test) => {
    const now = grant.endsAt - 60000
    test.mock.timers.enable({ apis: ["Date"], now })
    const { ui, calls } = setup({
        settings: { roles: [{ roleId: "41", defaultSeconds: 3600 }] },
        grants: [grant],
        more: false,
    })
    const addForm = section(ui, "Grant temporary role")
    fireEvent.change(addForm.getByLabelText("Member ID"), { target: { value: "88" } })
    const picker = addForm.getByRole("combobox", { name: "Grant role", hidden: true })
    fireEvent.change(picker, { target: { value: "Event" } })
    fireEvent.keyDown(picker, { key: "Enter" })
    assert.ok(addForm.getByText(/Role default/).textContent?.includes(localTime(now + 3600000)))
    await submit(addForm)
    assert.deepEqual(calls[0]?.operation, { type: "add", userId: "88", roleId: "41" })

    const setForm = section(ui, "Change duration for member 70")
    fireEvent.change(setForm.getByLabelText(/New duration/), { target: { value: "2d" } })
    assert.ok(setForm.getByText(/Replaces remaining time/).textContent?.includes(localTime(now + 172800000)))
    await submit(setForm)
    assert.deepEqual(calls[1]?.operation, { type: "set", userId: "70", roleId: "41", durationSeconds: 172800 })

    const removeForm = section(ui, "Remove Event winner from member 70")
    await submit(removeForm)
    assert.deepEqual(calls[2]?.operation, { type: "remove", userId: "70", roleId: "41" })
})
