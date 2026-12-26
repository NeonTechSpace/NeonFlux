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
/** What each temporary role in the list says before it is opened */
const grants = (ui: ReturnType<typeof render>) =>
    Array.from(
        ui.getByRole("group", { name: "Temporary roles right now" }).querySelectorAll(":scope > details > summary"),
    ).map((item) => item.textContent)
/** Opens the entry of a role, which mounts its forms */
async function open(ui: ReturnType<typeof render>, list: string, name: string) {
    const item = [
        ...ui.getByRole("group", { name: list, hidden: true }).querySelectorAll<HTMLDetailsElement>("details.item"),
    ].find((details) => details.querySelector("summary")?.textContent?.includes(name))!
    await act(async () => {
        item.open = true
        fireEvent(item, new window.Event("toggle"))
    })
    return item
}
const choose = (form: ReturnType<typeof within>, name: string) => {
    const role = form.getByRole("combobox", { name: "Role", hidden: true })
    fireEvent.change(role, { target: { value: name } })
    fireEvent.keyDown(role, { key: "Enter" })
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
    assert.deepEqual(grants(ui), [
        "Event winner70ends in 59 minutes",
        "Helper70ended 1 minute agoThe role is not removed yet. NeonFlux lacks Manage roles. Give it to the NeonFlux role",
    ])
    assert.ok(ui.getByText(/100 that end first/))
})

test("A problem recorded before the end time is not shown as an ended grant", (test) => {
    test.mock.timers.enable({ apis: ["Date"], now: grant.endsAt - 60000 })
    const { ui } = setup({
        settings: { roles: [] },
        grants: [{ ...grant, problem: "refused" }],
        more: false,
    })
    assert.deepEqual(grants(ui), ["Event winner70ends in 1 minuteFluxer refused the role change"])
})

test("A grant that waits for its member says why and that NeonFlux tries again", (test) => {
    test.mock.timers.enable({ apis: ["Date"], now: grant.endsAt - 60000 })
    const { ui } = setup({
        settings: { roles: [] },
        grants: [{ ...grant, problem: "waiting" }],
        more: false,
    })
    assert.match(grants(ui)[0]!, /ends in 1 minuteWaits for the member.*tries again within 10 minutes$/)
})

test("Editing the longest duration keeps a default that is not a whole number of minutes", async () => {
    const { ui, calls } = setup({
        settings: { roles: [{ roleId: "41", defaultSeconds: 90, maxSeconds: 3600 }] },
        grants: [],
        more: false,
    })
    assert.ok(ui.getByText("90s"))
    assert.ok(ui.getByText("at most 1h"))
    await open(ui, "Roles with a usual length", "Event winner")
    const existing = section(ui, "Lengths of Event winner")
    fireEvent.change(existing.getByLabelText("Lasts at most"), { target: { value: "2h" } })
    await submit(existing)
    assert.deepEqual(calls[0]?.operation, { type: "role", roleId: "41", defaultSeconds: 90, maxSeconds: 7200 })
})

test("Role defaults queue both durations with the shared configuration revision, and invalid durations never reach the queue", async () => {
    const { ui, calls } = setup({
        settings: { roles: [{ roleId: "41", defaultSeconds: 604800 }] },
        grants: [],
        more: false,
    })
    assert.ok(ui.getByText("1w"))
    const form = section(ui, "Usual length of a role")
    choose(form, "Helper")
    fireEvent.change(form.getByLabelText("Usually lasts"), { target: { value: "forever" } })
    await submit(form)
    assert.ok(form.getByRole("alert").textContent?.includes("s, m, h, d or w"))
    fireEvent.change(form.getByLabelText("Usually lasts"), { target: { value: "40d" } })
    fireEvent.change(form.getByLabelText("Lasts at most"), { target: { value: "30d" } })
    await submit(form)
    assert.ok(form.getByRole("alert").textContent?.includes("longer than the longest one"))
    assert.equal(calls.length, 0)
    // Compound durations follow chat, which takes units in w, d, h, m, s order and each once
    fireEvent.change(form.getByLabelText("Usually lasts"), { target: { value: "12h1d" } })
    await submit(form)
    assert.ok(form.getByRole("alert").textContent?.includes("s, m, h, d or w"))
    assert.equal(calls.length, 0)
    fireEvent.change(form.getByLabelText("Usually lasts"), { target: { value: "1d12h" } })
    await submit(form)
    assert.deepEqual(calls, [
        { operation: { type: "role", roleId: "42", defaultSeconds: 129600, maxSeconds: 2592000 }, revision: 4 },
    ])
    // Clearing both durations of a role with defaults removes them
    await open(ui, "Roles with a usual length", "Event winner")
    const existing = section(ui, "Lengths of Event winner")
    fireEvent.change(existing.getByLabelText("Usually lasts"), { target: { value: "" } })
    await submit(existing)
    assert.deepEqual(calls[1]?.operation, { type: "role", roleId: "41", defaultSeconds: null, maxSeconds: null })
    // One button does the same
    await submit(section(ui, "Remove lengths of Event winner"))
    assert.deepEqual(calls[2]?.operation, { type: "role", roleId: "41", defaultSeconds: null, maxSeconds: null })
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
    choose(addForm, "Event winner")
    // Without a length of its own, the role's usual one counts and says when it ends
    assert.ok(addForm.getByText(/The usual 1h/).textContent?.includes(localTime(now + 3600000)))
    await submit(addForm)
    assert.deepEqual(calls[0]?.operation, { type: "add", userId: "88", roleId: "41" })

    await open(ui, "Temporary roles right now", "Event winner")
    const setForm = section(ui, `Ends ${localTime(grant.endsAt)}`)
    fireEvent.change(setForm.getByLabelText("From now on"), { target: { value: "2d" } })
    assert.ok(setForm.getByText(/^Until/).textContent?.includes(localTime(now + 172800000)))
    await submit(setForm)
    assert.deepEqual(calls[1]?.operation, { type: "set", userId: "70", roleId: "41", durationSeconds: 172800 })

    const removeForm = section(ui, "Take it back now")
    await submit(removeForm)
    assert.deepEqual(calls[2]?.operation, { type: "remove", userId: "70", roleId: "41" })
})
