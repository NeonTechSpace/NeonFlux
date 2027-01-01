import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import type { DashboardMetadataOperation, DashboardMetadataSnapshot } from "@neonflux/backend/dashboard-contracts"
import { metadataEventSelectors, metadataGroupCategories } from "@neonflux/contracts/metadata-logs"
import { LogSettings } from "../src/log-settings.tsx"
import type { LogSettingsProps } from "../src/log-settings.tsx"
// Tests edit copies of contract values, whose shared types are read-only
type DeepMutable<T> = { -readonly [K in keyof T]: DeepMutable<T[K]> }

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
function snapshot(): DeepMutable<DashboardMetadataSnapshot> {
    return {
        serverId: "2",
        jobs: [],
        settings: {
            enabled: true,
            revision: 3,
            configRevision: 8,
            routes: metadataGroupCategories.map((category) => ({
                category,
                revision: 2,
                enabled: category === "membership",
                ...(category === "membership" ? { channelId: "123", ownerId: "789" } : {}),
            })),
            eventRoutes: [],
            allChannels: false,
            webhookPosts: false,
            messageChannelIds: [],
            excludedChannelIds: [],
            retained: 0,
            capacity: 10000,
            retentionMs: 2592000000,
            suppressed: 0,
        },
    }
}
function setup(remote = snapshot()) {
    const calls: Array<{ operation: DashboardMetadataOperation; revision: number; requestId: string }> = []
    const props: LogSettingsProps = {
        remote,
        connected: true,
        catalog: {
            serverId: "2",
            roles: [],
            channels: [
                { id: "123", name: "🌿 Staff Log", type: 0 },
                { id: "456", name: "⭐ Event Log", type: 0 },
                { id: "321", name: "Help Forum", type: 15 },
            ],
        },
        queue: async (operation, revision, requestId) => {
            calls.push({ operation, revision, requestId })
            return { queued: true, conflict: false, revision, jobId: "job1" }
        },
    }
    const ui = render(createElement(LogSettings, props))
    return { ui, calls, props }
}
function section(ui: ReturnType<typeof render>, name: string) {
    return within(ui.getByRole("region", { name, hidden: true }))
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
function selectChannel(form: ReturnType<typeof within>, name: string, query: string) {
    const input = form.getByRole("combobox", { name, hidden: true })
    fireEvent.change(input, { target: { value: query } })
    fireEvent.keyDown(input, { key: "Enter" })
}
const choose = (form: ReturnType<typeof within>, name: string) => fireEvent.click(form.getByRole("radio", { name }))
/** A saved event of its own, opened in its row */
function openEvent(ui: ReturnType<typeof render>, name: string) {
    fireEvent.click(ui.getByRole("button", { name: new RegExp(`^${name}`), hidden: true }))
    return section(ui, name)
}
/** The form that gives one event a place of its own */
function newEvent(ui: ReturnType<typeof render>, query: string) {
    const form = section(ui, "One event of its own")
    selectChannel(form, "Event", query)
    return form
}
const own = (name: string) => ({ name, hidden: true })
const chooseHidden = (form: ReturnType<typeof within>, name: string) =>
    fireEvent.click(form.getByRole("radio", own(name)))
const joined = { eventType: "member-add" as const, revision: 1, enabled: true, channelId: "456", ownerId: "999" }

test("The webhook posts switch queues its own change", async () => {
    const { calls, ui } = setup()
    const form = section(ui, "Webhook posts")
    const box = form.getByRole("checkbox") as HTMLInputElement
    assert.equal(box.checked, false)
    fireEvent.click(box)
    await submit(form)
    assert.deepEqual(
        calls.map((call) => call.operation),
        [{ type: "webhook-posts", expectedRevision: 3, enabled: true }],
    )
})
test("Who hears of a new member is its own change, and says so while joins are not logged", async () => {
    const remote = snapshot()
    remote.settings.joinPings = { userIds: ["789"], roleIds: ["55"] }
    const { calls, ui } = setup(remote)
    fireEvent.click(ui.getByRole("button", { name: /^Notify when someone joins/, hidden: true }))
    const form = section(ui, "Notify when someone joins")
    assert.equal(form.queryByText(/Joins are not logged yet/), null)
    fireEvent.change(form.getByLabelText("Members"), { target: { value: "789\n<@790>" } })
    await submit(form)
    assert.deepEqual(
        calls.map((call) => call.operation),
        [{ type: "join-pings", expectedRevision: 3, userIds: ["789", "790"], roleIds: ["55"] }],
    )
    cleanup()
    const quiet = snapshot()
    quiet.settings.enabled = false
    const off = setup(quiet)
    fireEvent.click(off.ui.getByRole("button", { name: /^Notify when someone joins/, hidden: true }))
    assert.ok(section(off.ui, "Notify when someone joins").getByText(/Joins are not logged yet/))
})
test("One event gets a channel of its own with the shared configuration CAS and an optional admin", async () => {
    const { ui, calls } = setup()
    const form = newEvent(ui, "Member joined")
    chooseHidden(form, "Its own channel")
    selectChannel(form, "Channel", "⭐ evnt")
    fireEvent.change(form.getByLabelText(/^Responsible admin/), { target: { value: "999" } })
    await submit(form)
    assert.deepEqual(calls[0]?.operation, {
        type: "event-route",
        eventType: "member-add",
        expectedRevision: 8,
        enabled: true,
        channelId: "456",
        ownerId: "999",
    })
    assert.equal(calls[0]?.revision, 8)
    assert.match(calls[0]!.requestId, /^[0-9a-f-]{36}$/)
    assert.ok(form.getByText("Waiting for the bot to apply this change"))
    assert.ok(form.queryByText("Change applied") === null)
})
test("An event can stop being logged without a channel, and follow its topic again", async () => {
    const { ui, calls } = setup()
    // Without an event nothing is sent
    const empty = section(ui, "One event of its own")
    chooseHidden(empty, "Its own channel")
    chooseHidden(empty, "Not logged")
    await submit(empty)
    assert.equal(calls.length, 0)
    await submit(newEvent(ui, "Member joined"))
    assert.deepEqual(calls[0]?.operation, {
        type: "event-route",
        eventType: "member-add",
        expectedRevision: 8,
        enabled: false,
    })
    cleanup()
    const remote = snapshot()
    remote.settings.eventRoutes = [{ ...joined, revision: 55 }]
    const next = setup(remote)
    const saved = openEvent(next.ui, "Member joined")
    assert.ok(saved.getByText("Like Members: #🌿 Staff Log"))
    chooseHidden(saved, "Like its topic")
    await submit(saved)
    assert.deepEqual(next.calls[0]?.operation, { type: "event-clear", eventType: "member-add", expectedRevision: 8 })
})
test("Where logs go saves all eight topics at once, for one channel or a channel per topic", async () => {
    const { ui, calls } = setup()
    const topics = section(ui, "Log channels")
    // One topic with a channel means each has its own, and clearing it queues one change for all
    fireEvent.click(topics.getByRole("button", { name: "Remove 🌿 Staff Log" }))
    selectChannel(topics, "Voice channels", "⭐ evnt")
    await submit(topics)
    const first = calls[0]!.operation as Extract<DashboardMetadataOperation, { type: "routes-batch" }>
    assert.deepEqual([first.preset, first.routes.length, calls[0]!.revision], ["custom", 8, 8])
    assert.deepEqual(
        first.routes.filter((route) => route.enabled).map((route) => [route.category, route.channelId]),
        [["voice", "456"]],
    )
    cleanup()
    // One channel takes the seven usual topics, and voice only when asked for
    const single = setup()
    const form = section(single.ui, "Log channels")
    choose(form, "One channel for everything")
    selectChannel(form, "Channel", "⭐ evnt")
    await submit(form)
    const second = single.calls[0]!.operation as typeof first
    assert.equal(second.preset, "single")
    assert.equal(second.syncModerationLogChannel, true)
    assert.deepEqual(
        second.routes.map((route) => [route.category, route.enabled, route.channelId ?? null]),
        [
            ["settings", true, "456"],
            ["moderation", true, "456"],
            ["security", true, "456"],
            ["operations", true, "456"],
            ["messages", true, "456"],
            ["membership", true, "456"],
            ["resources", true, "456"],
            ["voice", false, null],
        ],
    )
})
test("Going from one channel to a channel per topic starts every usual topic there", async () => {
    const remote = snapshot()
    remote.settings.routes = metadataGroupCategories.map((category) => ({ category, revision: 1, enabled: false }))
    const { ui, calls } = setup(remote)
    const form = section(ui, "Log channels")
    selectChannel(form, "Channel", "⭐ evnt")
    choose(form, "A channel for each topic")
    selectChannel(form, "Alerts and invite codes, for staff only", "🌿 stf")
    await submit(form)
    const { routes } = calls[0]!.operation as Extract<DashboardMetadataOperation, { type: "routes-batch" }>
    const place = Object.fromEntries(routes.map((route) => [route.category, route.channelId]))
    assert.deepEqual([place.messages, place.security, place.voice], ["456", "123", undefined])
})
test("A saved log channel that is gone says so beside its topic", () => {
    const remote = snapshot()
    remote.settings.routes[0] = { category: "settings", revision: 2, enabled: true, channelId: "777", ownerId: "789" }
    const { ui } = setup(remote)
    assert.equal(section(ui, "Log channels").getAllByText("This channel is gone or cannot take logs").length, 1)
})
const messages = (ui: ReturnType<typeof render>) => section(ui, "Channels whose messages are logged")
test("Channel allowlist and exclusions queue structured IDs while preserving displayed channel names", async () => {
    const { ui, calls } = setup()
    const filters = messages(ui)
    selectChannel(filters, "Only from these channels", "🌿 stf")
    selectChannel(filters, "Never from these channels", "⭐ evt")
    await submit(filters)
    assert.deepEqual(calls[0]?.operation, {
        type: "channels",
        expectedRevision: 3,
        allChannels: false,
        messageChannelIds: ["123"],
        excludedChannelIds: ["456"],
    })
})
test("Every channel mode hides the channel list and queues only the exclusions", async () => {
    const remote = snapshot()
    remote.settings.allChannels = true
    const { ui, calls } = setup(remote)
    const filters = messages(ui)
    assert.equal((filters.getByRole("radio", own("Every channel")) as HTMLInputElement).checked, true)
    assert.equal(filters.queryByLabelText("Only from these channels") === null, true)
    selectChannel(filters, "Never from these channels", "⭐ evt")
    await submit(filters)
    assert.deepEqual(calls[0]?.operation, {
        type: "channels",
        expectedRevision: 3,
        allChannels: true,
        messageChannelIds: [],
        excludedChannelIds: ["456"],
    })
    cleanup()
    const again = messages(setup(remote).ui)
    chooseHidden(again, "Only some channels")
    assert.ok(again.getByLabelText("Only from these channels"))
})
test("Message filters offer forums, whose posts count as the forum", async () => {
    const { ui, calls } = setup()
    const filters = messages(ui)
    selectChannel(filters, "Only from these channels", "help forum")
    await submit(filters)
    assert.deepEqual(calls[0]?.operation, {
        type: "channels",
        expectedRevision: 3,
        allChannels: false,
        messageChannelIds: ["321"],
        excludedChannelIds: [],
    })
})
test("Existing 500-channel filters stay editable, and a 501st selection is rejected before queueing", async () => {
    const remote = snapshot()
    const configured = Array.from({ length: 500 }, (_, index) => String(1000 + index))
    remote.settings.messageChannelIds = configured
    remote.settings.excludedChannelIds = configured
    const first = setup(remote),
        filters = messages(first.ui)
    selectChannel(filters, "Only from these channels", "evt")
    await submit(filters)
    assert.ok(filters.getByRole("alert", { hidden: true }).textContent?.includes("Choose up to 500 distinct channels"))
    assert.equal(first.calls.length, 0)
    fireEvent.click(filters.getByRole("button", own("Remove ⭐ Event Log")))
    fireEvent.click(filters.getAllByRole("button", own("Remove 1000"))[0]!)
    selectChannel(filters, "Only from these channels", "evt")
    await submit(filters)
    assert.deepEqual(first.calls[0]?.operation, {
        type: "channels",
        expectedRevision: 3,
        allChannels: false,
        messageChannelIds: [...configured.slice(1), "456"],
        excludedChannelIds: configured,
    })
})
test("Every topic has a channel, and every event type and audit action can go its own way under the name chat takes", () => {
    const { ui } = setup()
    const form = section(ui, "Log channels")
    assert.equal(form.getAllByRole("combobox").length, metadataGroupCategories.length)
    const picker = section(ui, "One event of its own")
    fireEvent.focus(picker.getByRole("combobox", own("Event")))
    const options = picker.getAllByRole("option", { hidden: true }).map((option) => option.textContent!)
    assert.equal(options.length, metadataEventSelectors.length)
    for (const option of ["Message edited", "Voice channel joined", "Audit: Member kicked"])
        assert.ok(options.includes(option), option)
})
test("An event that already goes its own way is a row of its own and not offered again", () => {
    const remote = snapshot()
    remote.settings.eventRoutes = [joined, { eventType: "audit-entry:22", revision: 8, enabled: false }]
    const { ui } = setup(remote)
    assert.ok(ui.getByRole("button", { name: /^Member joined.*⭐ Event Log/, hidden: true }))
    assert.ok(ui.getByRole("button", { name: /^Audit: Member banned.*Not logged/, hidden: true }))
    const picker = section(ui, "One event of its own")
    fireEvent.focus(picker.getByRole("combobox", own("Event")))
    assert.equal(picker.getAllByRole("option", { hidden: true }).length, metadataEventSelectors.length - 2)
})
test("An audit action follows the audit log's own place before its topic", () => {
    const remote = snapshot()
    remote.settings.routes = remote.settings.routes.map((route) =>
        route.category === "moderation" ? { ...route, enabled: true, channelId: "123", ownerId: "789" } : route,
    )
    remote.settings.eventRoutes = [
        { eventType: "audit-entry", revision: 4, enabled: true, channelId: "456", ownerId: "789" },
        { eventType: "audit-entry:22", revision: 8, enabled: false },
    ]
    const banned = openEvent(setup(remote).ui, "Audit: Member banned")
    assert.ok(banned.getByText("Like Audit log entry: #⭐ Event Log"))
    assert.equal((banned.getByRole("radio", own("Not logged")) as HTMLInputElement).checked, true)
})
test("Live route changes preserve a dirty draft and require review before queuing the current revision", async () => {
    const remote = snapshot()
    remote.settings.eventRoutes = [joined]
    const { ui, calls, props } = setup(remote)
    const event = openEvent(ui, "Member joined")
    chooseHidden(event, "Like its topic")
    const changed = structuredClone(props.remote) as DeepMutable<typeof props.remote>
    changed.settings.configRevision = 9
    changed.settings.eventRoutes = [{ eventType: "member-add", revision: 2, enabled: false }]
    ui.rerender(createElement(LogSettings, { ...props, remote: changed }))
    assert.equal((event.getByRole("radio", own("Like its topic")) as HTMLInputElement).checked, true)
    assert.ok(event.getByText("Changed elsewhere"))
    await submit(event)
    assert.equal(calls.length, 0)
    fireEvent.click(event.getByRole("button", own("Keep my draft after review")))
    await submit(event)
    assert.equal(calls[0]?.revision, 9)
    assert.equal(calls[0]?.operation.expectedRevision, 9)
})
test("Uncertain enqueue responses reuse the same request ID for an identical retry", async () => {
    const remote = snapshot(),
        calls: string[] = []
    const props: LogSettingsProps = {
        remote,
        connected: true,
        queue: async (_, revision, requestId) => {
            calls.push(requestId)
            if (calls.length === 1) throw new Error("Synthetic interrupted response")
            return { queued: true, conflict: false, revision, jobId: "job1" }
        },
    }
    const ui = render(createElement(LogSettings, props)),
        module = section(ui, "Logs")
    fireEvent.click(module.getByRole("checkbox"))
    await submit(module)
    assert.ok(module.getByRole("alert"))
    await submit(module)
    assert.equal(calls.length, 2)
    assert.equal(calls[0], calls[1])
})
test("Applied bot receipts update route settings and end the pending save, whose fields stay open meanwhile", async () => {
    const remote = snapshot()
    remote.settings.eventRoutes = [joined]
    const { ui, calls, props } = setup(remote)
    const event = openEvent(ui, "Member joined")
    chooseHidden(event, "Not logged")
    await submit(event)
    assert.equal((event.getByRole("radio", own("Not logged")) as HTMLInputElement).disabled, false)
    assert.ok(event.getByRole("button", own("Waiting for bot…")))
    const done = structuredClone(props.remote) as DeepMutable<typeof props.remote>
    done.settings.configRevision = 9
    done.settings.eventRoutes = [{ eventType: "member-add", revision: 9, enabled: false }]
    done.jobs = [
        {
            id: "job1",
            actorId: "999",
            expectedConfigRevision: 8,
            operation: calls[0]!.operation,
            state: "applied",
            createdAt: 0,
            expiresAt: 120000,
        },
    ]
    ui.rerender(createElement(LogSettings, { ...props, remote: done }))
    assert.ok(event.getByText("Change applied"))
    assert.equal(event.queryByRole("button", own("Waiting for bot…")), null)
})
test("An event route with no explicit admin takes the server owner, also when the owner is known only later", async () => {
    const { ui, calls, props } = setup()
    const form = newEvent(ui, "Stage instance created")
    chooseHidden(form, "Its own channel")
    selectChannel(form, "Channel", "evt")
    // The server's channels and owner arrive at the same revision, which is no conflict
    ui.rerender(
        createElement(LogSettings, {
            ...props,
            defaultOwnerId: "777",
            catalog: { ...props.catalog!, ownerId: "777" },
        }),
    )
    assert.equal(form.queryByText("Changed elsewhere"), null)
    await submit(form)
    assert.deepEqual(
        calls.map((call) => call.operation),
        [
            {
                type: "event-route",
                eventType: "stage-create",
                expectedRevision: 8,
                enabled: true,
                channelId: "456",
                ownerId: "777",
            },
        ],
    )
})
test("A new event states that it followed its topic, so a change made elsewhere meanwhile is noticed", async () => {
    const bases: Array<Record<string, unknown> | undefined> = []
    const { props } = setup()
    cleanup()
    const ui = render(
        createElement(LogSettings, {
            ...props,
            queue: async (_operation, revision, _requestId, expectedBase) => {
                bases.push(expectedBase)
                return { queued: true, conflict: false, revision, jobId: "job1" }
            },
        }),
    )
    await submit(newEvent(ui, "Member joined"))
    assert.deepEqual(bases, [{ mode: "inherit", channelId: null, ownerId: null }])
})
test("Fresh logs offer one channel, which starts them, and state that they were off", async () => {
    const remote = snapshot()
    remote.settings.enabled = false
    remote.settings.routes = metadataGroupCategories.map((category) => ({ category, revision: 1, enabled: false }))
    const sent: Array<[DashboardMetadataOperation, Record<string, unknown> | undefined]> = []
    const { props } = setup(remote)
    cleanup()
    const ui = render(
        createElement(LogSettings, {
            ...props,
            queue: async (operation, revision, _requestId, expectedBase) => {
                sent.push([operation, expectedBase])
                return { queued: true, conflict: false, revision, jobId: "job1" }
            },
        }),
    )
    const form = section(ui, "Log channels")
    assert.equal((form.getByRole("radio", { name: "One channel for everything" }) as HTMLInputElement).checked, true)
    selectChannel(form, "Channel", "⭐ evnt")
    await submit(form)
    assert.equal((sent[0]![0] as { enabled?: boolean }).enabled, true)
    assert.equal(sent[0]![1]?.enabled, false)
})

test("Logs that were off start with the first channel of a topic too", async () => {
    const remote = snapshot()
    remote.settings.enabled = false
    remote.settings.routes = metadataGroupCategories.map((category) => ({ category, revision: 1, enabled: false }))
    const { ui, calls } = setup(remote)
    const form = section(ui, "Log channels")
    choose(form, "A channel for each topic")
    selectChannel(form, "Alerts and invite codes, for staff only", "🌿 stf")
    await submit(form)
    assert.equal((calls[0]!.operation as { enabled?: boolean }).enabled, true)
})
