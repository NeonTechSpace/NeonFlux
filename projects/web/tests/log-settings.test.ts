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
        fireEvent.submit(form.getByRole("button", { name: /^(Request |Save )/, hidden: true }).closest("form")!)
    })
}
function selectChannel(form: ReturnType<typeof within>, name: string, query: string) {
    const input = form.getByRole("combobox", { name, hidden: true })
    fireEvent.change(input, { target: { value: query } })
    fireEvent.keyDown(input, { key: "Enter" })
}
test("The webhook posts switch queues its own change, and the audit log's event list names the new events", async () => {
    const { calls, ui } = setup()
    const form = section(ui, "Webhook posts")
    assert.ok(form.getByText(/at most 30 at once and then one a minute/))
    const box = form.getByLabelText("Log what webhooks post") as HTMLInputElement
    assert.equal(box.checked, false)
    fireEvent.click(box)
    await act(async () => {
        fireEvent.click(form.getByRole("button", { name: "Request webhook posts change" }))
    })
    assert.deepEqual(
        calls.map((call) => call.operation),
        [{ type: "webhook-posts", expectedRevision: 3, enabled: true }],
    )
    for (const name of ["Webhook message posted", "Webhook message edited", "Webhook message deleted"])
        assert.ok(section(ui, name))
})

test("Event routes override group destinations using shared configuration CAS and optional owner IDs", async () => {
    const { ui, calls } = setup()
    const event = section(ui, "Member joined")
    assert.ok(event.getByText("Current destination: Members group: 🌿 Staff Log"))
    fireEvent.change(event.getByLabelText("Member joined routing"), { target: { value: "channel" } })
    selectChannel(event, "Member joined destination", "⭐ evnt")
    assert.ok(event.getByRole("button", { name: "Remove ⭐ Event Log", hidden: true }))
    fireEvent.change(event.getByLabelText("Member joined owner ID (optional)"), { target: { value: "999" } })
    await submit(event)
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
    assert.ok(event.getByText("Waiting for the bot to apply this change"))
    assert.ok(event.queryByText("Change applied") === null)
})
test("An event can disable delivery without a destination and clear its override to inherit again", async () => {
    const { ui, calls } = setup()
    const event = section(ui, "Member joined")
    fireEvent.change(event.getByLabelText("Member joined routing"), { target: { value: "disabled" } })
    await submit(event)
    assert.deepEqual(calls[0]?.operation, {
        type: "event-route",
        eventType: "member-add",
        expectedRevision: 8,
        enabled: false,
    })
    cleanup()
    const remote = snapshot()
    remote.settings.eventRoutes = [
        { eventType: "member-add", revision: 55, enabled: true, channelId: "456", ownerId: "999" },
    ]
    const next = setup(remote),
        inherited = section(next.ui, "Member joined")
    assert.ok(inherited.getByText("Current destination: Event override: ⭐ Event Log"))
    fireEvent.change(inherited.getByLabelText("Member joined routing"), { target: { value: "inherit" } })
    await submit(inherited)
    assert.deepEqual(next.calls[0]?.operation, { type: "event-clear", eventType: "member-add", expectedRevision: 8 })
})
test("Log routing saves all eight groups atomically with presets or custom destinations", async () => {
    const { ui, calls } = setup()
    const routing = section(ui, "Log routing")
    // Custom mode starts active when only one group is routed; clearing Members queues an atomic routes-batch
    fireEvent.click(routing.getByRole("button", { name: "Remove 🌿 Staff Log", hidden: true }))
    await submit(routing)
    assert.equal(calls[0]?.operation.type, "routes-batch")
    assert.equal(calls[0]?.revision, 8)
    if (calls[0]?.operation.type === "routes-batch") {
        assert.equal(calls[0].operation.preset, "custom")
        assert.equal(calls[0].operation.routes.length, 8)
        assert.equal(calls[0].operation.routes.find((r) => r.category === "membership")?.enabled, false)
    }
    // 1-Channel preset routes all 7 standard groups in one click without Voice unless opted in
    cleanup()
    const presetRun = setup()
    const form = section(presetRun.ui, "Log routing")
    fireEvent.change(form.getByLabelText("Routing preset"), { target: { value: "single" } })
    selectChannel(form, "All logs channel", "⭐ evnt")
    await submit(form)
    assert.equal(presetRun.calls[0]?.operation.type, "routes-batch")
    if (presetRun.calls[0]?.operation.type === "routes-batch") {
        assert.equal(presetRun.calls[0].operation.preset, "single")
        assert.equal(presetRun.calls[0].operation.syncModerationLogChannel, true)
        assert.deepEqual(
            presetRun.calls[0].operation.routes.map((r) => [r.category, r.enabled, r.channelId ?? null]),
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
    }
})
test("Channel allowlist and exclusions queue structured IDs while preserving displayed channel names", async () => {
    const { ui, calls } = setup()
    const filters = section(ui, "Logging channel filters")
    selectChannel(filters, "Only log messages from these channels", "🌿 stf")
    selectChannel(filters, "Never log messages from these channels", "⭐ evt")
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
    const filters = section(ui, "Logging channel filters")
    assert.equal((filters.getByLabelText("Log messages from") as HTMLSelectElement).value, "all")
    assert.equal(filters.queryByLabelText("Only log messages from these channels") === null, true)
    selectChannel(filters, "Never log messages from these channels", "⭐ evt")
    await submit(filters)
    assert.deepEqual(calls[0]?.operation, {
        type: "channels",
        expectedRevision: 3,
        allChannels: true,
        messageChannelIds: [],
        excludedChannelIds: ["456"],
    })
    // Switching to listed mode shows the list again
    fireEvent.change(filters.getByLabelText("Log messages from"), { target: { value: "listed" } })
    assert.ok(filters.getByLabelText("Only log messages from these channels"))
})
test("Message filters offer forums, whose posts count as the forum", async () => {
    const { ui, calls } = setup()
    const filters = section(ui, "Logging channel filters")
    selectChannel(filters, "Only log messages from these channels", "help forum")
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
        filters = section(first.ui, "Logging channel filters")
    selectChannel(filters, "Only log messages from these channels", "evt")
    await submit(filters)
    assert.ok(filters.getByRole("alert").textContent?.includes("Choose up to 500 distinct channels"))
    assert.equal(first.calls.length, 0)
    fireEvent.click(filters.getByRole("button", { name: "Remove ⭐ Event Log", hidden: true }))
    fireEvent.click(filters.getAllByRole("button", { name: "Remove 1000", hidden: true })[0]!)
    selectChannel(filters, "Only log messages from these channels", "evt")
    await submit(filters)
    assert.deepEqual(first.calls[0]?.operation, {
        type: "channels",
        expectedRevision: 3,
        allChannels: false,
        messageChannelIds: [...configured.slice(1), "456"],
        excludedChannelIds: configured,
    })
})
test("All eight group palettes in two tiers and every event type and audit action remain available without custom color settings", () => {
    const { ui } = setup()
    assert.ok(ui.getByText("Bot & Staff"))
    assert.ok(ui.getByText("Server Activity (Fluxer only)"))
    assert.equal(within(ui.getByRole("list", { name: "Log color legend" })).getAllByRole("listitem").length, 4)
    for (const name of ["Bot Config", "Moderation", "Security", "Bot Health", "Messages", "Members", "Server", "Voice"])
        assert.ok(ui.getByRole("combobox", { name: `${name} destination`, hidden: true }))
    assert.equal(ui.getAllByRole("combobox", { name: / routing$/, hidden: true }).length, metadataEventSelectors.length)
    assert.ok(ui.container.querySelector("input[type=color]") === null)
    assert.ok(ui.getByText(/Messages logs include edited and deleted message text/))
    assert.ok(ui.queryByText(/without message text/) === null)
    assert.ok(ui.getByText(/Who made a change is shown only/))
})
test("Events use the names chat commands take and show their code", () => {
    const { ui } = setup()
    for (const name of [
        "Message edited",
        "Audit log entry",
        "Log processing failed",
        "Connection to Fluxer interrupted",
        "Moderation case",
        "Voice channel joined",
        "Audit: Member unbanned",
        "Audit: Channel permission added",
        "Stage instance created",
        "Stage instance changed",
        "Stage instance deleted",
        "Audit: Stage instance created",
        "Audit: Stage instance changed",
        "Audit: Stage instance deleted",
    ])
        assert.ok(ui.getByRole("region", { name, hidden: true }))
    assert.ok(
        section(ui, "Stage instance created").getByText(
            "An override here wins over the Server group. Chat commands take this name or the code stage-create",
        ),
    )
    assert.ok(
        section(ui, "Stage instance changed").getByText(
            "An override here wins over the Server group. Chat commands take this name or the code stage-update",
        ),
    )
    assert.ok(
        section(ui, "Stage instance deleted").getByText(
            "An override here wins over the Server group. Chat commands take this name or the code stage-delete",
        ),
    )
    assert.ok(
        section(ui, "Audit: Member kicked").getByText(
            "An override here wins over Audit log entry and the Moderation group. Chat commands take this name or the code audit-entry:20",
        ),
    )
    assert.ok(
        section(ui, "Audit: Stage instance created").getByText(
            "An override here wins over Audit log entry and the Server group. Chat commands take this name or the code audit-entry:83",
        ),
    )
})
test("Individual audit actions inherit Audit log entry and queue exact kick or ban selectors", async () => {
    const remote = snapshot()
    remote.settings.eventRoutes = [
        { eventType: "audit-entry", revision: 4, enabled: true, channelId: "123", ownerId: "789" },
    ]
    const { ui, calls } = setup(remote)
    const kicked = section(ui, "Audit: Member kicked")
    assert.ok(kicked.getByText("Current destination: Audit log entry: 🌿 Staff Log"))
    fireEvent.change(kicked.getByLabelText("Audit: Member kicked routing"), { target: { value: "channel" } })
    selectChannel(kicked, "Audit: Member kicked destination", "evt")
    fireEvent.change(kicked.getByLabelText("Audit: Member kicked owner ID (optional)"), { target: { value: "999" } })
    await submit(kicked)
    assert.deepEqual(calls[0]?.operation, {
        type: "event-route",
        eventType: "audit-entry:20",
        expectedRevision: 8,
        enabled: true,
        channelId: "456",
        ownerId: "999",
    })
    assert.ok(section(ui, "Audit: Member banned").getByText("Current destination: Audit log entry: 🌿 Staff Log"))
})
test("An explicit disabled audit action wins an enabled catchall and enabled Moderation group", () => {
    const remote = snapshot()
    remote.settings.routes = remote.settings.routes.map((route) =>
        route.category === "moderation" ? { ...route, enabled: true, channelId: "123", ownerId: "789" } : route,
    )
    remote.settings.eventRoutes = [
        { eventType: "audit-entry", revision: 4, enabled: true, channelId: "456", ownerId: "789" },
        { eventType: "audit-entry:22", revision: 8, enabled: false },
    ]
    const { ui } = setup(remote)
    const banned = section(ui, "Audit: Member banned")
    assert.ok(banned.getByText("Current destination: Event override: Disabled"))
    assert.equal((banned.getByLabelText("Audit: Member banned routing") as HTMLSelectElement).value, "disabled")
})
test("Live route changes preserve a dirty draft and require review before queuing the current revision", async () => {
    const { ui, calls, props } = setup()
    const event = section(ui, "Member joined")
    fireEvent.change(event.getByLabelText("Member joined routing"), { target: { value: "channel" } })
    selectChannel(event, "Member joined destination", "evt")
    fireEvent.change(event.getByLabelText("Member joined owner ID (optional)"), { target: { value: "999" } })
    const remote = structuredClone(props.remote) as DeepMutable<typeof props.remote>
    remote.settings.configRevision = 9
    remote.settings.eventRoutes = [{ eventType: "member-add", revision: 1, enabled: false }]
    ui.rerender(createElement(LogSettings, { ...props, remote }))
    const current = section(ui, "Member joined")
    assert.equal((current.getByLabelText("Member joined routing") as HTMLSelectElement).value, "channel")
    assert.ok(current.getByText("Changed elsewhere"))
    assert.equal(
        (current.getByRole("button", { name: "Request member joined change", hidden: true }) as HTMLButtonElement)
            .disabled,
        true,
    )
    fireEvent.click(current.getByRole("button", { name: "Keep my draft after review", hidden: true }))
    await submit(current)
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
        module = section(ui, "Channel logs")
    fireEvent.click(module.getByLabelText("Logging enabled"))
    await submit(module)
    assert.ok(module.getByRole("alert"))
    await submit(module)
    assert.equal(calls.length, 2)
    assert.equal(calls[0], calls[1])
})
test("Applied bot receipts update route settings and release the pending form", async () => {
    const { ui, calls, props } = setup()
    const event = section(ui, "Member joined")
    fireEvent.change(event.getByLabelText("Member joined routing"), { target: { value: "disabled" } })
    await submit(event)
    assert.equal((event.getByLabelText("Member joined routing") as HTMLSelectElement).disabled, true)
    const remote = structuredClone(props.remote) as DeepMutable<typeof props.remote>
    remote.settings.configRevision = 9
    remote.settings.eventRoutes = [{ eventType: "member-add", revision: 9, enabled: false }]
    remote.jobs = [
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
    ui.rerender(createElement(LogSettings, { ...props, remote }))
    const applied = section(ui, "Member joined")
    assert.ok(applied.getByText("Change applied"))
    assert.ok(applied.getByText("Current destination: Event override: Disabled"))
    assert.equal((applied.getByLabelText("Member joined routing") as HTMLSelectElement).disabled, false)
})
test("An event route with no explicit owner ID queues cleanly so the bot defaults ownership to the server owner", async () => {
    const { ui, calls } = setup()
    const event = section(ui, "Member joined")
    fireEvent.change(event.getByLabelText("Member joined routing"), { target: { value: "channel" } })
    selectChannel(event, "Member joined destination", "evt")
    await submit(event)
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0]?.operation, {
        type: "event-route",
        eventType: "member-add",
        expectedRevision: 8,
        enabled: true,
        channelId: "456",
    })
})
test("Bug 6: async catalog ownerId arriving while a route form is dirty never triggers a false same-revision conflict", async () => {
    const { ui, calls, props } = setup()
    const form = section(ui, "Member joined")
    fireEvent.change(form.getByLabelText("Member joined routing"), { target: { value: "channel" } })
    selectChannel(form, "Member joined destination", "evt")
    // Catalog resolves asynchronously with defaultOwnerId at the exact same configRevision
    ui.rerender(
        createElement(LogSettings, {
            ...props,
            defaultOwnerId: "777",
            catalog: { ...props.catalog!, ownerId: "777" },
        }),
    )
    assert.equal(form.queryByText("Changed elsewhere"), null)
    await submit(form)
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0]?.operation, {
        type: "event-route",
        eventType: "member-add",
        expectedRevision: 8,
        enabled: true,
        channelId: "456",
        ownerId: "777",
    })
})

test("Stage instance event overrides queue exact stage-create selectors under Server", async () => {
    const { ui, calls } = setup()
    const stage = section(ui, "Stage instance created")
    fireEvent.change(stage.getByLabelText("Stage instance created routing"), { target: { value: "channel" } })
    selectChannel(stage, "Stage instance created destination", "evt")
    fireEvent.change(stage.getByLabelText("Stage instance created owner ID (optional)"), { target: { value: "999" } })
    await submit(stage)
    assert.deepEqual(calls[0]?.operation, {
        type: "event-route",
        eventType: "stage-create",
        expectedRevision: 8,
        enabled: true,
        channelId: "456",
        ownerId: "999",
    })
})

test("Fresh unconfigured logs default to the 1-Channel preset and send enabled in expectedBase", async () => {
    const remote = snapshot()
    remote.settings.enabled = false
    remote.settings.routes = metadataGroupCategories.map((category) => ({ category, revision: 1, enabled: false }))
    const bases: Array<Record<string, unknown> | undefined> = []
    const ui = render(
        createElement(LogSettings, {
            remote,
            connected: true,
            catalog: {
                serverId: "2",
                roles: [],
                channels: [{ id: "456", name: "⭐ Event Log", type: 0 }],
            },
            queue: async (_operation, revision, _requestId, expectedBase) => {
                bases.push(expectedBase)
                return { queued: true, conflict: false, revision, jobId: "job1" }
            },
        }),
    )
    const routing = section(ui, "Log routing")
    assert.equal((routing.getByLabelText("Routing preset") as HTMLSelectElement).value, "single")
    selectChannel(routing, "All logs channel", "⭐ evnt")
    await submit(routing)
    assert.equal(bases[0]?.enabled, false)
})

test("Saved route links focus the category destination without changing the preset", () => {
    const { ui, calls } = setup()
    const routing = section(ui, "Log routing")
    fireEvent.click(ui.getByRole("button", { name: "Edit Members route" }))
    assert.equal(document.activeElement, routing.getByRole("combobox", { name: "Members destination" }))
    fireEvent.change(routing.getByLabelText("Routing preset"), { target: { value: "three-channel" } })
    fireEvent.click(ui.getByRole("button", { name: "Edit Security route" }))
    assert.equal(document.activeElement, routing.getByRole("combobox", { name: "Moderation and Security channel" }))
    assert.equal(calls.length, 0)
})
