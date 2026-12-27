import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import type { TwitchSubscription, TwitchView } from "@neonflux/contracts/twitch"
import type { DashboardConfigurationOperationMap } from "@neonflux/backend/dashboard-contracts"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import { TwitchSettings } from "../src/twitch-settings.tsx"
import { shortTime } from "../src/form-parts.tsx"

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
const LOGIN = "synthetic",
    OTHER = "another",
    at = Date.parse("2026-10-01T12:30:00Z")
const catalog = {
    serverId: "2",
    roles: [{ id: "70", name: "Stream fans" }],
    channels: [
        { id: "123", name: "general", type: 0 },
        { id: "124", name: "news", type: 5 },
        { id: "125", name: "uploads", type: 15 },
        { id: "126", name: "Lounge", type: 2 },
    ],
}
const followed: TwitchSubscription = {
    twitchChannelId: LOGIN,
    channelId: "123",
    enabled: false,
    problem: "permission",
    createdAt: at,
    status: {
        title: "Synthetic Channel",
        connected: true,
        lastNotificationAt: at,
        latestStream: { streamId: "10001", title: "Synthetic stream", publishedAt: at },
    },
}
function setup(data: TwitchView) {
    const calls: Array<DashboardConfigurationOperationMap["twitch"]> = []
    const props = {
        remote: { family: "twitch", serverId: "2", configRevision: 4, jobs: [], data },
        connected: true,
        catalog,
        queue: async (operation: DashboardConfigurationOperationMap["twitch"], revision: number) => {
            calls.push(operation)
            return { queued: true, conflict: false, revision, jobId: "job1" }
        },
    } as unknown as ConfigSectionProps<"twitch">
    const ui = render(createElement(TwitchSettings, props))
    // Shows a newer snapshot, as when someone else changed the section
    const update = (next: typeof data) =>
        ui.rerender(
            createElement(TwitchSettings, { ...props, remote: { ...props.remote, configRevision: 5, data: next } }),
        )
    return { ui, calls, update }
}
const section = (ui: ReturnType<typeof render>, name: string) => within(ui.getByRole("region", { name, hidden: true }))
/** Items and folds mount what they hold once they open */
async function openAll(ui: ReturnType<typeof render>) {
    for (let round = 0; round < 3; round++)
        for (const details of ui.container.querySelectorAll<HTMLDetailsElement>("details:not([open])"))
            await act(async () => {
                details.open = true
                fireEvent(details, new window.Event("toggle"))
            })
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
// Clicks a form's button once and checks the form asks for no confirmation tick first
async function clickOnce(form: ReturnType<typeof within>, name: string) {
    assert.equal(form.queryAllByRole("checkbox", { hidden: true }).length, 0)
    const button = form.getByRole("button", { name, hidden: true }) as HTMLButtonElement
    assert.equal(button.disabled, false)
    await act(async () => {
        fireEvent.click(button)
    })
}
function pick(form: ReturnType<typeof within>, channel: string, name = "Post in") {
    const picker = form.getByRole("combobox", { name, hidden: true })
    fireEvent.change(picker, { target: { value: channel } })
    fireEvent.keyDown(picker, { key: "Enter" })
}

test("Following accepts a Twitch login or link and only channels that hold alerts", async () => {
    const { ui, calls } = setup({ configured: true, subscriptions: [] })
    assert.equal(
        ui.getByRole("link", { name: "Twitch's Terms of Service" }).getAttribute("href"),
        "https://www.twitch.tv/p/en/legal/terms-of-service/",
    )
    assert.equal(
        ui.getByRole("link", { name: "Twitch's Privacy Notice" }).getAttribute("href"),
        "https://www.twitch.tv/p/en/legal/privacy-notice/",
    )
    const form = section(ui, "Follow a Twitch channel")
    const picker = form.getByRole("combobox", { name: "Post in", hidden: true })
    fireEvent.focus(picker)
    fireEvent.change(picker, { target: { value: "Lounge" } })
    assert.equal(form.queryByRole("option", { name: /Lounge/, hidden: true }) === null, true)
    pick(form, "uploads")
    for (const invalid of [
        "https://example.test/user",
        `https://twitch.tv/${LOGIN}/videos/123456`,
        "https://twitch.tv/videos/123456",
        `https://twitch.tv/${LOGIN}/clip/ExampleClip`,
        "<@12345>",
    ]) {
        fireEvent.change(form.getByLabelText("Twitch name or link"), { target: { value: invalid } })
        await submit(form)
    }
    assert.equal(calls.length, 0)
    for (const [input, expected] of [
        [`https://WWW.Twitch.tv/${LOGIN}`, LOGIN],
        [`https://m.twitch.tv/${LOGIN}`, LOGIN],
        [`https://twitch.tv/${LOGIN}/about`, LOGIN],
        [`https://m.twitch.tv/${LOGIN}/Videos/`, LOGIN],
        [`@${LOGIN}`, LOGIN],
        ["@12345", "pending:12345"],
    ] as const) {
        cleanup()
        const next = setup({ configured: true, subscriptions: [] })
        const add = section(next.ui, "Follow a Twitch channel")
        fireEvent.change(add.getByLabelText("Twitch name or link"), { target: { value: input } })
        pick(add, "uploads")
        await submit(add)
        assert.deepEqual(next.calls, [{ type: "add", twitchChannelId: expected, channelId: "125" }], input)
    }
})

test("Saving the same alert channel turns a stopped subscription back on, while a running one has nothing to save", async () => {
    const { ui, calls } = setup({ configured: true, subscriptions: [followed] })
    await openAll(ui)
    const form = section(ui, "Alert channel for Synthetic Channel")
    assert.equal((form.getByRole("button", { name: "Start again", hidden: true }) as HTMLButtonElement).disabled, false)
    await submit(form)
    assert.deepEqual(calls, [{ type: "add", twitchChannelId: LOGIN, channelId: "123" }])
    cleanup()
    const running = setup({ configured: true, subscriptions: [{ ...followed, enabled: true }] })
    await openAll(running.ui)
    const again = section(running.ui, "Alert channel for Synthetic Channel")
    assert.equal(
        (again.getByRole("button", { name: "Save channel", hidden: true }) as HTMLButtonElement).disabled,
        true,
    )
    await submit(again)
    assert.equal(running.calls.length, 0)
})

test("Collapsed summaries surface connection errors and stopped sources allow retrying without deleting", async () => {
    const healthy: TwitchSubscription = {
        twitchChannelId: "healthy",
        channelId: "123",
        enabled: true,
        createdAt: at,
        status: { title: "Healthy Channel", connected: true, retrying: true },
    }
    const retryingError: TwitchSubscription = {
        twitchChannelId: LOGIN,
        channelId: "123",
        enabled: true,
        createdAt: at,
        status: {
            title: "Synthetic Channel",
            connected: false,
            retrying: true,
            hubError: "Twitch's notification service had an error",
        },
    }
    const stoppedSource: TwitchSubscription = {
        twitchChannelId: OTHER,
        channelId: "123",
        enabled: true,
        createdAt: at,
        status: {
            title: "Stopped Channel",
            connected: false,
            retrying: false,
            hubError: "Twitch returned no user for that login",
        },
    }
    const disabled: TwitchSubscription = {
        ...followed,
        twitchChannelId: "paused",
        enabled: false,
        status: { title: "Disabled Channel", connected: false },
    }
    const { ui, calls } = setup({ configured: true, subscriptions: [healthy, retryingError, stoppedSource, disabled] })
    const entry = (name: string) => ui.getByText(name).closest("summary")!.textContent ?? ""
    assert.match(entry("Healthy Channel"), /On$/)
    assert.match(entry("Synthetic Channel"), /Not reached$/)
    assert.match(entry("Stopped Channel"), /Twitch stopped.*Needs setup$/)
    assert.match(entry("Disabled Channel"), /Needs setup$/)
    await openAll(ui)
    assert.ok(ui.getByText(/had an error\. NeonFlux tries again by itself/))
    assert.ok(ui.getByText("Twitch returned no user for that login"))
    const retryingForm = section(ui, "Alert channel for Synthetic Channel")
    assert.equal(
        (retryingForm.getByRole("button", { name: "Save channel", hidden: true }) as HTMLButtonElement).disabled,
        true,
    )
    const stoppedForm = section(ui, "Alert channel for Stopped Channel")
    assert.equal(
        (stoppedForm.getByRole("button", { name: "Start again", hidden: true }) as HTMLButtonElement).disabled,
        false,
    )
    await submit(stoppedForm)
    assert.deepEqual(calls, [{ type: "add", twitchChannelId: OTHER, channelId: "123" }])
})

test("A followed channel shows its status and problem, moves its alerts and is removed on the first click", async () => {
    const { ui, calls } = setup({ configured: true, subscriptions: [followed] })
    assert.match(ui.container.querySelector("summary")?.textContent ?? "", /in #general.*may not post/)
    await openAll(ui)
    assert.ok(ui.getByText(/NeonFlux may not post in this channel/))
    assert.deepEqual(
        [...ui.container.querySelectorAll(".feed-facts dd")].map((value) => value.textContent),
        ["Yes", shortTime(at), `Synthetic stream, ${shortTime(at)}`, LOGIN],
    )
    // The preview and the facts both lead to it
    assert.deepEqual(
        ui.getAllByRole("link", { name: "Synthetic stream", hidden: true }).map((link) => link.getAttribute("href")),
        ["https://www.twitch.tv/synthetic", "https://www.twitch.tv/synthetic"],
    )
    const move = section(ui, "Alert channel for Synthetic Channel")
    pick(move, "news")
    await submit(move)
    const remove = section(ui, "Stop alerts for Synthetic Channel")
    await clickOnce(remove, "Remove channel")
    assert.deepEqual(calls, [
        { type: "add", twitchChannelId: LOGIN, channelId: "124" },
        { type: "remove", twitchChannelId: LOGIN },
    ])
    // Following the same channel again is caught before queueing
    const add = section(ui, "Follow a Twitch channel")
    fireEvent.change(add.getByLabelText("Twitch name or link"), { target: { value: LOGIN } })
    pick(add, "general")
    await submit(add)
    assert.equal(calls.length, 2)
    assert.match(add.getByRole("alert").textContent ?? "", /already follows that Twitch channel/)
})

test("Alerts mention the chosen role, which is shown before saving and can be taken away again", async () => {
    const { ui, calls } = setup({ configured: true, subscriptions: [{ ...followed, enabled: true }] })
    await openAll(ui)
    const form = section(ui, "Alert channel for Synthetic Channel")
    pick(form, "stream", "Role to mention")
    assert.match(ui.container.textContent ?? "", /@Stream fans/)
    await submit(form)
    assert.deepEqual(calls, [{ type: "add", twitchChannelId: LOGIN, channelId: "123", roleId: "70" }])
    cleanup()
    const named = setup({ configured: true, subscriptions: [{ ...followed, enabled: true, roleId: "70" }] })
    await openAll(named.ui)
    const held = section(named.ui, "Alert channel for Synthetic Channel")
    await act(async () => {
        fireEvent.click(held.getByRole("button", { name: /Stream fans/, hidden: true }))
    })
    await submit(held)
    assert.deepEqual(named.calls, [{ type: "add", twitchChannelId: LOGIN, channelId: "123", roleId: null }])
})

test("A removal after a change elsewhere removes the current subscription without a review", async () => {
    const { ui, calls, update } = setup({ configured: true, subscriptions: [followed] })
    await openAll(ui)
    update({ configured: true, subscriptions: [{ ...followed, channelId: "124", enabled: true }] })
    const remove = section(ui, "Stop alerts for Synthetic Channel")
    assert.equal(remove.queryByText("Changed elsewhere") === null, true)
    await clickOnce(remove, "Remove channel")
    assert.deepEqual(calls, [{ type: "remove", twitchChannelId: LOGIN }])
})

test("A full server or a deployment without Twitch alerts offers no add form", () => {
    const full = setup({
        configured: true,
        subscriptions: Array.from({ length: 10 }, (_, index) => ({
            ...followed,
            twitchChannelId: `streamer${index}`,
        })),
    })
    assert.ok(full.ui.getByText(/follows the maximum of 10 Twitch channels/))
    cleanup()
    const off = setup({ configured: false, subscriptions: [{ ...followed, twitchChannelId: OTHER }] })
    // What to do about it stands there, with a link to the steps
    assert.ok(off.ui.getByText("Connect Twitch first"))
    assert.match(off.ui.getByRole("link", { name: "Show me how" }).getAttribute("href")!, /#twitch-alerts$/)
    assert.ok(off.ui.queryByRole("region", { name: "Follow a Twitch channel", hidden: true }) === null)
})
