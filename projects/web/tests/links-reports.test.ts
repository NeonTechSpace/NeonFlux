import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import { LINK_HOST_DEFAULTS } from "@neonflux/contracts/link-previews"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
const { render, fireEvent, cleanup, act } = await import("@testing-library/react")
const { LinkPreviewSettings } = await import("../src/link-previews-settings.tsx")
const { ReportSettings } = await import("../src/report-settings.tsx")
afterEach(cleanup)

const save = (ui: ReturnType<typeof render>) =>
    act(async () => {
        fireEvent.submit(
            ui.getByRole("region", { name: /^(?:Links to answer|Member reports)$/ }).querySelector("form")!,
        )
    })
const catalog = {
    serverId: "2",
    channels: [{ id: "10", name: "staff-chat", type: 0 }],
    roles: [],
}

function links(change: { queue?: (operation: unknown) => void } = {}) {
    const sent: unknown[] = []
    const props = {
        remote: {
            family: "links",
            serverId: "2",
            configRevision: 3,
            jobs: [],
            data: {
                settings: { enabled: true, hosts: { ...LINK_HOST_DEFAULTS, reddit: null }, ignoredChannelIds: [] },
                defaults: LINK_HOST_DEFAULTS,
            },
        },
        connected: true,
        catalog,
        queue: async (operation: unknown, revision: number) => {
            sent.push(operation)
            change.queue?.(operation)
            return { queued: false, applied: true, conflict: false, revision: revision + 1 }
        },
    } as unknown as ConfigSectionProps<"links">
    return { ui: render(createElement(LinkPreviewSettings, props)), sent }
}

test("A platform's switch and preview site are saved alone, so the others keep following their own settings", async () => {
    const { ui, sent } = links()
    assert.equal((ui.getByRole("checkbox", { name: "Reddit" }) as HTMLInputElement).checked, false)
    fireEvent.click(ui.getByRole("checkbox", { name: "TikTok" }))
    fireEvent.click(ui.getByRole("checkbox", { name: "Reddit" }))
    fireEvent.change(ui.getByRole("textbox", { name: "X", hidden: true }), { target: { value: "FixupX.com " } })
    await save(ui)
    assert.deepEqual(sent, [
        { type: "settings", patch: { hosts: { x: "fixupx.com", tiktok: null, reddit: "default" } } },
    ])
})

test("A preview site that is no plain address, or the platform itself, is refused before anything is sent", async () => {
    for (const host of ["https://fxtwitter.com/", "twitter.com"]) {
        const { ui, sent } = links()
        fireEvent.change(ui.getByRole("textbox", { name: "X", hidden: true }), { target: { value: host } })
        await save(ui)
        assert.match(ui.getByRole("alert").textContent ?? "", /preview site for X/)
        assert.deepEqual(sent, [])
        cleanup()
    }
})

function reports(settings: object) {
    const sent: unknown[] = [],
        opened: string[] = []
    const props = {
        remote: {
            family: "moderation",
            serverId: "2",
            configRevision: 3,
            jobs: [],
            data: { settings: { manualModerationEnabled: false, ...settings } },
        },
        connected: true,
        catalog,
        prefix: "?",
        openSection: (section: string) => opened.push(section),
        queue: async (operation: unknown, revision: number) => {
            sent.push(operation)
            return { queued: false, applied: true, conflict: false, revision: revision + 1 }
        },
    } as unknown as ConfigSectionProps<"moderation">
    return { ui: render(createElement(ReportSettings, props)), sent, opened }
}

test("Choosing a staff channel turns reports on, and the page says when its reactions cannot act", async () => {
    const off = reports({})
    assert.equal(off.ui.queryByRole("button", { name: "Turn it on" }), null)
    fireEvent.focus(off.ui.getByRole("combobox", { name: "Send reports to" }))
    fireEvent.click(off.ui.getByRole("option", { name: /staff-chat/ }))
    await save(off.ui)
    assert.deepEqual(off.sent, [{ type: "settings", patch: { reportChannelId: "10" } }])
    cleanup()

    const on = reports({ reportChannelId: "10", reportHourlyLimit: 5 })
    fireEvent.click(on.ui.getByRole("button", { name: "Turn it on" }))
    assert.deepEqual(on.opened, ["moderation"])
    fireEvent.click(on.ui.getByRole("button", { name: /^Remove / }))
    await save(on.ui)
    assert.deepEqual(on.sent, [{ type: "settings", patch: { reportChannelId: null } }])
})
