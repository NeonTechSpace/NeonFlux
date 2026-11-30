import assert from "node:assert/strict"
import { afterEach, mock, test } from "node:test"
import type { ConvexReactClient } from "convex/react"
import { getFunctionName } from "convex/server"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import type { EditingPresenceEntry } from "@neonflux/backend/dashboard-contracts"
import { EditingPresenceProvider, PRESENCE_HEARTBEAT_MS } from "../src/editing-presence.tsx"
import { SettingsForm } from "../src/settings-form.tsx"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
const { render, fireEvent, cleanup, act } = await import("@testing-library/react")

afterEach(() => {
    cleanup()
    mock.restoreAll()
    mock.timers.reset()
})

function mockClient(entries: () => EditingPresenceEntry[]) {
    const mutations: Array<{ name: string; args: Record<string, unknown> }> = []
    let notify: (() => void) | undefined
    const client = {
        mutation: async (ref: unknown, args: Record<string, unknown>) => {
            mutations.push({ name: getFunctionName(ref as never), args })
            return { expiresAt: Date.now() + 60_000 }
        },
        watchQuery: () => ({
            localQueryResult: () => entries(),
            onUpdate: (cb: () => void) => {
                notify = cb
                return () => {
                    notify = undefined
                }
            },
        }),
    } as unknown as ConvexReactClient
    return { client, mutations, triggerUpdate: () => notify?.() }
}

test("Phase 3 presence UI: sends 0 writes when clean/unfocused, heartbeats every 25s while dirty, and clears on save or unmount", async () => {
    mock.timers.enable({ apis: ["setInterval"] })
    const { client, mutations } = mockClient(() => [])
    const ui = render(
        createElement(
            EditingPresenceProvider,
            {
                client,
                sessionToken: "synthetic-session",
                serverId: "2",
                section: "general",
                currentUserId: "1",
                connected: true,
                tabId: "00000000-0000-4000-8000-000000000001",
            },
            createElement(SettingsForm, {
                title: "General",
                description: "Command prefix",
                connected: true,
                snapshot: { revision: 1, values: { prefix: "!" } },
                save: async () => ({ saved: true as const, revision: 2 }),
                fields: (values, edit, disabled) =>
                    createElement(
                        "label",
                        {},
                        "Prefix",
                        createElement("input", {
                            value: String(values.prefix),
                            disabled,
                            onChange: (event: { target: { value: string } }) => edit("prefix", event.target.value),
                        }),
                    ),
            }),
        ),
    )

    // Zero writes while idle and clean, even after multiple intervals
    mock.timers.tick(PRESENCE_HEARTBEAT_MS * 3)
    assert.equal(mutations.length, 0)
    assert.equal(ui.queryByRole("status", { name: "Active editors" }), null)

    // Editing immediately fires a dirty heartbeat
    fireEvent.change(ui.getByLabelText("Prefix"), { target: { value: "?" } })
    assert.equal(mutations.length, 1)
    assert.equal(mutations[0]!.name, "dashboardPresence:heartbeat")
    assert.equal(mutations[0]!.args.dirty, true)
    assert.equal(mutations[0]!.args.scopeKey, "General")

    // Advancing 25s sends a periodic refresh heartbeat
    mock.timers.tick(PRESENCE_HEARTBEAT_MS)
    assert.equal(mutations.length, 2)
    assert.equal(mutations[1]!.name, "dashboardPresence:heartbeat")

    // Saving immediately clears presence
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Save changes" }).closest("form")!)
    })
    assert.equal(mutations.at(-1)?.name, "dashboardPresence:clear")
    assert.equal(mutations.at(-1)?.args.tabId, "00000000-0000-4000-8000-000000000001")

    // Unmounting while dirty also triggers immediate clear
    fireEvent.change(ui.getByLabelText("Prefix"), { target: { value: "$" } })
    const beforeUnmount = mutations.length
    assert.equal(mutations[beforeUnmount - 1]?.name, "dashboardPresence:heartbeat")
    ui.unmount()
    assert.equal(mutations.length, beforeUnmount + 1)
    assert.equal(mutations.at(-1)?.name, "dashboardPresence:clear")
})

test("Phase 3 presence UI: renders compact pills for other editors and own other tab while filtering self and expired rows", () => {
    const now = Date.now()
    const ownTab = "00000000-0000-4000-8000-000000000001"
    const list: EditingPresenceEntry[] = [
        // Own tab: filtered out
        { tabId: ownTab, userId: "1", userName: "Me", dirty: true, updatedAt: now, expiresAt: now + 60_000 },
        // Same user in another tab: labeled "Another tab of yours"
        {
            tabId: "00000000-0000-4000-8000-000000000002",
            userId: "1",
            userName: "Me",
            dirty: false,
            updatedAt: now,
            expiresAt: now + 60_000,
        },
        // Remote dirty editor
        {
            tabId: "00000000-0000-4000-8000-000000000003",
            userId: "2",
            userName: "Alice",
            dirty: true,
            scopeKey: "General",
            updatedAt: now,
            expiresAt: now + 60_000,
        },
        // Expired row: filtered out
        {
            tabId: "00000000-0000-4000-8000-000000000004",
            userId: "3",
            userName: "Stale",
            dirty: true,
            updatedAt: now - 120_000,
            expiresAt: now - 10_000,
        },
    ]
    const { client } = mockClient(() => list)
    const ui = render(
        createElement(
            EditingPresenceProvider,
            {
                client,
                sessionToken: "synthetic-session",
                serverId: "2",
                section: "general",
                currentUserId: "1",
                connected: true,
                tabId: ownTab,
            },
            createElement("div", {}, "Form body"),
        ),
    )

    assert.ok(ui.getByText("@Alice has unsaved changes in General"))
    assert.ok(ui.getByText("Another tab of yours is editing this section"))
    assert.equal(ui.queryByText(/@Stale/), null)
})

test("Phase 3 presence UI: switching serverId while dirty clears the previous serverId without heartbeating the new server", () => {
    const { client, mutations } = mockClient(() => [])
    const makeTree = (serverId: string) =>
        createElement(
            EditingPresenceProvider,
            {
                client,
                sessionToken: "synthetic-session",
                serverId,
                section: "general",
                currentUserId: "1",
                connected: true,
                tabId: "00000000-0000-4000-8000-000000000009",
            },
            createElement(SettingsForm, {
                key: serverId,
                title: "General",
                description: "Command prefix",
                connected: true,
                snapshot: { revision: 1, values: { prefix: "!" } },
                save: async () => ({ saved: true as const, revision: 2 }),
                fields: (values, edit, disabled) =>
                    createElement(
                        "label",
                        {},
                        "Prefix",
                        createElement("input", {
                            value: String(values.prefix),
                            disabled,
                            onChange: (event: { target: { value: string } }) => edit("prefix", event.target.value),
                        }),
                    ),
            }),
        )

    const ui = render(makeTree("server-a"))
    fireEvent.change(ui.getByLabelText("Prefix"), { target: { value: "?" } })
    assert.equal(mutations.length, 1)
    assert.equal(mutations[0]!.name, "dashboardPresence:heartbeat")
    assert.equal(mutations[0]!.args.serverId, "server-a")

    // Switch to server-b: cleanup must clear server-a (NOT server-b) and send zero heartbeats to server-b
    ui.rerender(makeTree("server-b"))
    const clears = mutations.filter((m) => m.name === "dashboardPresence:clear")
    assert.equal(clears.length, 1)
    assert.equal(clears[0]!.args.serverId, "server-a")
    assert.equal(
        mutations.some((m) => m.name === "dashboardPresence:heartbeat" && m.args.serverId === "server-b"),
        false,
    )
})
