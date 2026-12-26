import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import type { DashboardConfigurationOperationMap } from "@neonflux/backend/dashboard-contracts"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import { AlertsSettings } from "../src/alerts-settings.tsx"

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
const catalog = { serverId: "2", roles: [], channels: [{ id: "123", name: "general", type: 0 }] }
const settings = {
    invites: false,
    bots: true,
    webhooks: false,
    privileges: false,
    impersonation: false,
    kickBots: false,
    deleteWebhooks: true,
    removePermissions: false,
    expectedBotIds: ["77"],
    expectedWebhookIds: [],
}
const invite = {
    ref: "0123456789abcdef",
    code: "AbC123",
    channelId: "123",
    inviterId: "55",
    uses: 2,
    maxUses: 0,
    expiresAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    temporary: false,
}
function setup(data: unknown, userId = "55") {
    const calls: Array<DashboardConfigurationOperationMap["alerts"]> = []
    const props = {
        remote: { family: "alerts", serverId: "2", configRevision: 4, jobs: [], data },
        connected: true,
        catalog: { ...catalog, ownerId: "9" },
        userId,
        queue: async (operation: DashboardConfigurationOperationMap["alerts"], revision: number) => {
            calls.push(operation)
            return { queued: true, conflict: false, revision, jobId: "job1" }
        },
    } as unknown as ConfigSectionProps<"alerts">
    return { ui: render(createElement(AlertsSettings, props)), calls, props }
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
// Clicks a form's button once and checks the form asks for no confirmation tick first
async function clickOnce(form: ReturnType<typeof within>, name: string) {
    assert.equal(form.queryAllByRole("checkbox", { hidden: true }).length, 0)
    const button = form.getByRole("button", { name, hidden: true }) as HTMLButtonElement
    assert.equal(button.disabled, false)
    await act(async () => {
        fireEvent.click(button)
    })
}

test("Each alert has its own switch, and known bots and webhooks are pasted many at once or cleared in one save", async () => {
    const { ui, calls } = setup({ settings, invites: null })
    const privileges = section(ui, "Someone gains dangerous permissions")
    fireEvent.click(privileges.getByRole("checkbox", { hidden: true }))
    await submit(privileges)
    const box = (name: string) => section(ui, name).getByRole("textbox", { hidden: true }) as HTMLTextAreaElement
    const hooks = Array.from({ length: 60 }, (_, index) => String(9000 + index))
    const pasted = `${hooks.slice(0, 30).join(", ")}\n${hooks.slice(30).join(" ")}`
    fireEvent.change(box("Known webhooks"), { target: { value: `${pasted} not-an-id` } })
    assert.equal(box("Known webhooks").validity.valid, false)
    await submit(section(ui, "Known webhooks"))
    assert.equal(calls.length, 1)
    fireEvent.change(box("Known webhooks"), { target: { value: pasted } })
    await submit(section(ui, "Known webhooks"))
    assert.equal(box("Known bots").value, "77")
    fireEvent.change(box("Known bots"), { target: { value: "" } })
    await submit(section(ui, "Known bots"))
    assert.deepEqual(calls, [
        { type: "set", alert: "privileges", enabled: true },
        { type: "expected-set", kind: "webhook", ids: hooks },
        { type: "expected-set", kind: "bot", ids: [] },
    ])
})

test("The invite list is read on request, flags invites without limits and revokes one only after confirmation", async () => {
    const empty = setup({ settings, invites: null })
    await clickOnce(section(empty.ui, "Invite list"), "Show the invites")
    assert.deepEqual(empty.calls, [{ type: "invites-refresh" }])
    cleanup()
    const { ui, calls } = setup({ settings, invites: { readAt: 1, invites: [invite], more: false } })
    assert.ok(ui.getByText("Never expires"))
    const row = openInvite(ui)
    assert.match(
        ui.getByText(/Made by/).textContent!,
        /Made by member 55 .*Used 2 times.*Never expires.*No limit of uses/,
    )
    await submit(row)
    assert.equal(calls.length, 0)
    fireEvent.click(row.getByRole("checkbox"))
    await submit(row)
    assert.deepEqual(calls, [{ type: "invite-revoke", ref: "0123456789abcdef" }])
})

function openInvite(ui: ReturnType<typeof render>) {
    fireEvent.click(ui.getByRole("button", { name: /^Invite AbC123/ }))
    return section(ui, "Invite AbC123 to #general")
}
test("Older invites load a page at a time, and a revocation keeps the page it was on", async () => {
    const first = setup({ settings, invites: { readAt: 1, invites: [invite], more: true } })
    assert.equal(first.ui.queryByRole("region", { name: "Newer invites", hidden: true }) === null, true)
    await clickOnce(section(first.ui, "Older invites"), "Show older invites")
    assert.deepEqual(first.calls, [{ type: "invites-refresh", offset: 100 }])
    cleanup()
    const { ui, calls } = setup({ settings, invites: { readAt: 1, invites: [invite], offset: 100, more: false } })
    assert.ok(ui.getByText(/1 invite, from number 101/))
    assert.equal(ui.queryByRole("region", { name: "Older invites", hidden: true }) === null, true)
    await clickOnce(section(ui, "Newer invites"), "Show newer invites")
    const row = openInvite(ui)
    fireEvent.click(row.getByRole("checkbox"))
    await submit(row)
    assert.deepEqual(calls, [
        { type: "invites-refresh" },
        { type: "invite-revoke", ref: "0123456789abcdef", offset: 100 },
    ])
})

test("Each acting alert has its own action switch, and managers who are not the owner see who may turn it on", async () => {
    const { ui, calls } = setup({ settings, invites: null })
    const act = (name: string) => section(ui, name).getByRole("checkbox", { hidden: true }) as HTMLInputElement
    const kick = section(ui, "Kick it right away")
    assert.ok(kick.getByText(/Only the owner or an Administrator can turn this on/))
    fireEvent.click(act("Kick it right away"))
    await submit(kick)
    // An action whose alert is off waits for it
    const webhooks = section(ui, "Delete new ones right away")
    assert.ok(webhooks.getByText(/Waits until the alert itself is on/))
    assert.equal(act("Delete new ones right away").checked, true)
    fireEvent.click(act("Delete new ones right away"))
    await submit(webhooks)
    assert.ok(section(ui, "Take them back from the role"))
    assert.deepEqual(calls, [
        { type: "action", action: "kickBots", enabled: true },
        { type: "action", action: "deleteWebhooks", enabled: false },
    ])
    cleanup()
    const owner = setup({ settings, invites: null }, "9")
    assert.equal(owner.ui.queryByText(/Only the owner or an Administrator/) === null, true)
})

test("A ready-made set flips each changed alert and action, and leaves the known lists and the saving to the forms", () => {
    const { ui, calls } = setup({ settings, invites: null })
    const active = ui.getByRole("button", { name: /^Active defense/ })
    assert.equal(active.getAttribute("aria-pressed"), "false")
    fireEvent.click(active)
    assert.equal(active.getAttribute("aria-pressed"), "true")
    for (const name of [
        "Invites are made, deleted and used",
        "An unknown webhook appears or changes",
        "Someone copies a staff name",
        "Kick it right away",
        "Take them back from the role",
    ])
        assert.equal(
            (section(ui, name).getByRole("checkbox", { hidden: true }) as HTMLInputElement).checked,
            true,
            name,
        )
    const known = section(ui, "Known bots").getByRole("textbox", { hidden: true }) as HTMLTextAreaElement
    assert.equal(known.value, "77")
    assert.deepEqual(calls, [])
})
test("The page names the channels the alerts go to, and says when nobody is told", () => {
    const told = setup({ settings, invites: null, channelIds: ["123"] })
    assert.ok(told.ui.getByText(/^In #/))
    cleanup()
    const silent = setup({ settings, invites: null, channelIds: [] })
    assert.ok(silent.ui.getByText(/nobody is told/))
    cleanup()
    // A backend from before this knows no channels, and then the page claims nothing
    assert.equal(setup({ settings, invites: null }).ui.queryByText(/nobody is told/), null)
})

test("Alerts link to the log that carries them", () => {
    const opened: string[] = []
    const { ui, props } = setup({ settings, invites: null })
    ui.rerender(createElement(AlertsSettings, { ...props, openSection: (id) => opened.push(id) }))
    fireEvent.click(ui.getByRole("button", { name: "Choose their channel" }))
    assert.deepEqual(opened, ["logs"])
})
