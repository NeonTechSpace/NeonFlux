import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import type { YoutubeSubscription, YoutubeView } from "@neonflux/contracts/youtube"
import type { DashboardConfigurationOperationMap } from "@neonflux/backend/dashboard-contracts"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import { YoutubeSettings } from "../src/youtube-settings.tsx"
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
const UC = `UC${"a".repeat(22)}`,
    OTHER = `UC${"b".repeat(22)}`,
    at = Date.parse("2026-10-01T12:30:00Z")
const catalog = {
    serverId: "2",
    roles: [],
    channels: [
        { id: "123", name: "general", type: 0 },
        { id: "124", name: "news", type: 5 },
        { id: "125", name: "uploads", type: 15 },
        { id: "126", name: "Lounge", type: 2 },
    ],
}
const followed: YoutubeSubscription = {
    youtubeChannelId: UC,
    channelId: "123",
    enabled: false,
    problem: "permission",
    createdAt: at,
    status: {
        title: "Synthetic Channel",
        subscribedUntil: at + 86400000,
        lastNotificationAt: at,
        latestVideo: { videoId: "synthVideo1", title: "Synthetic upload", publishedAt: at },
    },
}
function setup(data: YoutubeView) {
    const calls: Array<DashboardConfigurationOperationMap["youtube"]> = []
    const props = {
        remote: { family: "youtube", serverId: "2", configRevision: 4, jobs: [], data },
        connected: true,
        catalog,
        queue: async (operation: DashboardConfigurationOperationMap["youtube"], revision: number) => {
            calls.push(operation)
            return { queued: true, conflict: false, revision, jobId: "job1" }
        },
    } as unknown as ConfigSectionProps<"youtube">
    const ui = render(createElement(YoutubeSettings, props))
    // Shows a newer snapshot, as when someone else changed the section
    const update = (next: typeof data) =>
        ui.rerender(
            createElement(YoutubeSettings, { ...props, remote: { ...props.remote, configRevision: 5, data: next } }),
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
function pick(form: ReturnType<typeof within>, channel: string) {
    const picker = form.getByRole("combobox", { name: "Post in", hidden: true })
    fireEvent.change(picker, { target: { value: channel } })
    fireEvent.keyDown(picker, { key: "Enter" })
}

test("Following a channel takes its ID or /channel/ link, refuses handles and offers only channels that can hold alerts", async () => {
    const { ui, calls } = setup({ configured: true, subscriptions: [] })
    assert.equal(
        ui.getByRole("link", { name: "YouTube's Terms of Service" }).getAttribute("href"),
        "https://www.youtube.com/t/terms",
    )
    assert.equal(
        ui.getByRole("link", { name: "Google's Privacy Policy" }).getAttribute("href"),
        "https://policies.google.com/privacy",
    )
    const form = section(ui, "Follow a YouTube channel")
    // A voice channel cannot hold alerts
    const picker = form.getByRole("combobox", { name: "Post in", hidden: true })
    fireEvent.focus(picker)
    fireEvent.change(picker, { target: { value: "Lounge" } })
    assert.ok(form.queryByRole("option", { name: /Lounge/, hidden: true }) === null)
    fireEvent.change(picker, { target: { value: "news" } })
    assert.ok(form.getByRole("option", { name: "news", hidden: true }))
    fireEvent.change(form.getByLabelText("YouTube channel ID"), { target: { value: "@SyntheticCreator" } })
    pick(form, "uploads")
    await submit(form)
    assert.equal(calls.length, 0)
    assert.match(form.getByRole("alert").textContent ?? "", /Copy channel ID\. An @handle does not work/)
    // Channel IDs are case-sensitive, so a link with a lowercase uc is refused as bot and backend refuse it, while the host may have any case
    fireEvent.change(form.getByLabelText("YouTube channel ID"), {
        target: { value: `https://www.youtube.com/channel/uc${"a".repeat(22)}` },
    })
    await submit(form)
    assert.equal(calls.length, 0)
    fireEvent.change(form.getByLabelText("YouTube channel ID"), {
        target: { value: `https://WWW.YouTube.com/channel/${UC}/videos` },
    })
    await submit(form)
    assert.deepEqual(calls, [{ type: "add", youtubeChannelId: UC, channelId: "125" }])
})

test("Saving the same alert channel turns a stopped subscription back on, while a running one has nothing to save", async () => {
    const { ui, calls } = setup({ configured: true, subscriptions: [followed] })
    await openAll(ui)
    const form = section(ui, "Alert channel for Synthetic Channel")
    assert.equal((form.getByRole("button", { name: "Start again", hidden: true }) as HTMLButtonElement).disabled, false)
    await submit(form)
    assert.deepEqual(calls, [{ type: "add", youtubeChannelId: UC, channelId: "123" }])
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

test("A followed channel shows its status and problem, moves its alerts and is removed on the first click", async () => {
    const { ui, calls } = setup({ configured: true, subscriptions: [followed] })
    // The closed entry already says that something is wrong and where
    assert.match(
        ui.container.querySelector("summary")?.textContent ?? "",
        /Synthetic Channel in #general.*may not post/,
    )
    await openAll(ui)
    assert.ok(ui.getByText(/NeonFlux may not post in this channel/))
    const facts = [...ui.container.querySelectorAll(".feed-facts > div")].map((row) =>
        [...row.children].map((cell) => cell.textContent),
    )
    assert.deepEqual(
        facts.map(([, value]) => value),
        [`Yes, renewed before ${shortTime(at + 86400000)}`, shortTime(at), "Synthetic upload", UC],
    )
    // The preview and the facts both lead to it
    assert.deepEqual(
        ui.getAllByRole("link", { name: "Synthetic upload", hidden: true }).map((link) => link.getAttribute("href")),
        ["https://www.youtube.com/watch?v=synthVideo1", "https://www.youtube.com/watch?v=synthVideo1"],
    )
    const move = section(ui, "Alert channel for Synthetic Channel")
    pick(move, "news")
    await submit(move)
    const remove = section(ui, "Stop alerts for Synthetic Channel")
    await clickOnce(remove, "Remove channel")
    assert.deepEqual(calls, [
        { type: "add", youtubeChannelId: UC, channelId: "124" },
        { type: "remove", youtubeChannelId: UC },
    ])
    // Following the same channel again is caught before queueing
    const add = section(ui, "Follow a YouTube channel")
    fireEvent.change(add.getByLabelText("YouTube channel ID"), { target: { value: UC } })
    pick(add, "general")
    await submit(add)
    assert.equal(calls.length, 2)
    assert.match(add.getByRole("alert").textContent ?? "", /already follows that YouTube channel/)
})

test("A removal after a change elsewhere removes the current subscription without a review", async () => {
    const { ui, calls, update } = setup({ configured: true, subscriptions: [followed] })
    await openAll(ui)
    update({ configured: true, subscriptions: [{ ...followed, channelId: "124", enabled: true }] })
    const remove = section(ui, "Stop alerts for Synthetic Channel")
    assert.equal(remove.queryByText("Changed elsewhere") === null, true)
    await clickOnce(remove, "Remove channel")
    assert.deepEqual(calls, [{ type: "remove", youtubeChannelId: UC }])
})

test("A full server or a deployment without YouTube alerts offers no add form", () => {
    const full = setup({
        configured: true,
        subscriptions: Array.from({ length: 10 }, (_, index) => ({
            ...followed,
            youtubeChannelId: `UC${String(index).padStart(22, "c")}`,
        })),
    })
    assert.ok(full.ui.getByText(/follows the maximum of 10 YouTube channels/))
    cleanup()
    const off = setup({ configured: false, subscriptions: [{ ...followed, youtubeChannelId: OTHER }] })
    // What to do about it stands there, with a link to the steps
    assert.ok(off.ui.getByText("Connect YouTube first"))
    assert.match(off.ui.getByRole("link", { name: "Show me how" }).getAttribute("href")!, /#youtube-alerts$/)
    assert.ok(off.ui.queryByRole("region", { name: "Follow a YouTube channel", hidden: true }) === null)
})
