import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import { defaultAntiNukeSettings } from "@neonflux/contracts/anti-nuke"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import { FeaturePresetsBar, deepEqual, matchesPreset } from "../src/feature-presets.tsx"
import type { FeaturePreset } from "../src/feature-presets.tsx"
import { SettingsForm } from "../src/settings-form.tsx"
import type { FormValues } from "../src/settings-form.tsx"
import { AntiNukeSettings } from "../src/antinuke-settings.tsx"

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

test("deepEqual and matchesPreset compare primitives, arrays and plain objects exactly", () => {
    assert.equal(deepEqual({ a: 1, b: [2, 3] }, { b: [2, 3], a: 1 }), true)
    assert.equal(deepEqual({ a: 1, b: [2, 3] }, { a: 1, b: [3, 2] }), false)
    assert.equal(deepEqual([1, { x: "ok" }], [1, { x: "ok" }]), true)
    assert.equal(deepEqual(true, "true"), false)

    const preset: FeaturePreset<Record<string, unknown>> = {
        id: "p1",
        label: "Starter",
        summary: "20 XP · 60s",
        values: { xp: "20", tags: ["a", "b"], nested: { mode: "stack" } },
    }
    assert.equal(
        matchesPreset(preset, { xp: "20", tags: ["a", "b"], nested: { mode: "stack" }, channelId: "999" }),
        true,
    )
    assert.equal(matchesPreset(preset, { xp: "10", tags: ["a", "b"], nested: { mode: "stack" } }), false)
    assert.equal(matchesPreset({ id: "empty", label: "Empty", summary: "None", values: {} }, { xp: "20" }), false)
})

test("FeaturePresetsBar renders presets, reflects aria-pressed and respects disabled", () => {
    const applied: Array<Partial<FormValues>> = []
    const presets: readonly FeaturePreset<FormValues>[] = [
        { id: "light", label: "Light", summary: "10 per member", values: { enabled: true, limit: "10" } },
        { id: "std", label: "Standard", summary: "15 per member", values: { enabled: true, limit: "15" } },
    ]
    const ui = render(
        createElement(FeaturePresetsBar<FormValues>, {
            presets,
            values: { enabled: true, limit: "15", channelId: "123" },
            apply: (patch) => applied.push(patch),
        }),
    )
    const group = within(ui.getByRole("group", { name: "Ready-made sets" }))
    const lightBtn = group.getByRole("button", { name: /Light/ }) as HTMLButtonElement
    const stdBtn = group.getByRole("button", { name: /Standard/ }) as HTMLButtonElement
    assert.equal(lightBtn.type, "button")
    assert.equal(lightBtn.getAttribute("aria-pressed"), "false")
    assert.equal(lightBtn.classList.contains("is-active"), false)
    assert.equal(stdBtn.getAttribute("aria-pressed"), "true")
    assert.equal(stdBtn.classList.contains("is-active"), true)

    fireEvent.click(lightBtn)
    assert.deepEqual([...applied], [{ enabled: true, limit: "10" }])

    ui.rerender(
        createElement(FeaturePresetsBar<FormValues>, {
            presets,
            values: { enabled: true, limit: "15" },
            apply: (patch) => applied.push(patch),
            disabled: true,
        }),
    )
    assert.equal((group.getByRole("button", { name: /Light/ }) as HTMLButtonElement).disabled, true)
    assert.equal((group.getByRole("button", { name: /Standard/ }) as HTMLButtonElement).disabled, true)
    fireEvent.click(group.getByRole("button", { name: /Light/ }))
    assert.equal(applied.length, 1)
})

test("FeaturePresetsBar fills SettingsForm draft without auto-saving or overwriting unrelated fields", async () => {
    const saved: FormValues[] = []
    const presets: readonly FeaturePreset<FormValues>[] = [
        { id: "fast", label: "Fast", summary: "30 XP · 45s", values: { enabled: true, xp: "30", cooldown: "45" } },
        { id: "slow", label: "Slow", summary: "10 XP · 120s", values: { enabled: true, xp: "10", cooldown: "120" } },
    ]
    const ui = render(
        createElement(SettingsForm, {
            title: "Sample feature",
            description: "Configure sample feature",
            connected: true,
            snapshot: {
                revision: 1,
                values: { enabled: false, xp: "15", cooldown: "60", channelId: "777", roleIds: '["888"]' },
            },
            save: async (values) => {
                saved.push(values)
                return { saved: true, revision: 2 }
            },
            fields: (values, edit, disabled) =>
                createElement(
                    "div",
                    null,
                    createElement(FeaturePresetsBar<FormValues>, {
                        presets,
                        values,
                        apply: (patch) => {
                            for (const [key, value] of Object.entries(patch)) if (value !== undefined) edit(key, value)
                        },
                        disabled,
                    }),
                    createElement("input", {
                        "aria-label": "XP",
                        value: String(values.xp),
                        onChange: (event: Event) => edit("xp", (event.target as HTMLInputElement).value),
                    }),
                    createElement("input", {
                        "aria-label": "Channel",
                        value: String(values.channelId),
                        onChange: (event: Event) => edit("channelId", (event.target as HTMLInputElement).value),
                    }),
                ),
        }),
    )
    const submitBtn = ui.getByRole("button", { name: "Save changes" }) as HTMLButtonElement
    assert.equal(submitBtn.disabled, true)
    const fastBtn = ui.getByRole("button", { name: /Fast/ })
    assert.equal(fastBtn.getAttribute("aria-pressed"), "false")

    fireEvent.click(fastBtn)
    assert.equal(saved.length, 0)
    assert.equal(submitBtn.disabled, false)
    assert.equal(fastBtn.getAttribute("aria-pressed"), "true")
    assert.equal((ui.getByLabelText("XP") as HTMLInputElement).value, "30")
    assert.equal((ui.getByLabelText("Channel") as HTMLInputElement).value, "777")
    assert.ok(ui.container.querySelector("[data-dirty]"))

    await act(async () => {
        fireEvent.submit(submitBtn.closest("form")!)
    })
    assert.deepEqual(saved, [{ enabled: true, xp: "30", cooldown: "45", channelId: "777", roleIds: '["888"]' }])
})

test("Anti-nuke's quick start fills all four limits as drafts without saving or touching trusted accounts", () => {
    const calls: unknown[] = []
    const ui = render(
        createElement(AntiNukeSettings, {
            remote: {
                family: "antinuke",
                serverId: "2",
                configRevision: 4,
                jobs: [],
                data: {
                    settings: { ...defaultAntiNukeSettings(), trustedIds: ["99"] },
                    incidentCount: 0,
                    unconfirmedCount: 0,
                },
            },
            connected: true,
            queue: async (op: unknown, revision: number) => {
                calls.push(op)
                return { queued: true, conflict: false, revision, jobId: "j1" }
            },
        } as unknown as ConfigSectionProps<"antinuke">),
    )
    const strict = ui.getByRole("button", { name: /^Strict/ })
    assert.equal(ui.getByRole("button", { name: /^Standard/ }).getAttribute("aria-pressed"), "true")
    fireEvent.click(strict)
    assert.deepEqual(calls, [])
    assert.equal(strict.getAttribute("aria-pressed"), "true")
    const count = (name: string) =>
        (
            within(ui.getByRole("region", { name, hidden: true })).getByRole("spinbutton", {
                hidden: true,
            }) as HTMLInputElement
        ).value
    assert.deepEqual(["Bans", "Kicks", "Deleted channels", "Deleted roles"].map(count), ["5", "5", "3", "3"])
    const trusted = within(ui.getByRole("region", { name: "Trusted accounts", hidden: true }))
    assert.equal((trusted.getByRole("textbox", { hidden: true }) as HTMLTextAreaElement).value, "99")
})
