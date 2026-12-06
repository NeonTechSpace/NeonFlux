import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import { defaultAntiNukeSettings } from "@neonflux/contracts/anti-nuke"
import type { DashboardConfigurationOperationMap } from "@neonflux/backend/dashboard-contracts"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import { FeaturePresetsBar, applyPresetToEdit, deepEqual, matchesPreset } from "../src/feature-presets.tsx"
import type { FeaturePreset } from "../src/feature-presets.tsx"
import { SettingsForm } from "../src/settings-form.tsx"
import type { FormValues } from "../src/settings-form.tsx"
import { LevelingSettings } from "../src/community-settings.tsx"
import { AntiNukeSettings } from "../src/antinuke-settings.tsx"
import { AlertsSettings } from "../src/alerts-settings.tsx"
import { LockdownSettings } from "../src/lockdown-settings.tsx"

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
    const group = within(ui.getByRole("group", { name: "Quick start" }))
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
                        apply: applyPresetToEdit(edit),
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
    assert.ok(ui.getByText("Unsaved changes"))

    await act(async () => {
        fireEvent.submit(submitBtn.closest("form")!)
    })
    assert.deepEqual(saved, [{ enabled: true, xp: "30", cooldown: "45", channelId: "777", roleIds: '["888"]' }])
})

test("Leveling quick-start preset updates XP settings while preserving excluded channels and roles", async () => {
    const queued: Array<DashboardConfigurationOperationMap["leveling"]> = []
    const props = {
        remote: {
            family: "leveling",
            serverId: "2",
            configRevision: 3,
            jobs: [],
            data: {
                settings: {
                    enabled: false,
                    xpPerMessage: 15,
                    cooldownSeconds: 90,
                    onlyChannelIds: ["111"],
                    excludedChannelIds: ["222"],
                    excludedRoleIds: ["333"],
                    levelUp: null,
                    rewardMode: "replace",
                    mappings: [],
                    revision: 5,
                    mappingRevision: 1,
                },
            },
        },
        connected: true,
        catalog: {
            serverId: "2",
            roles: [{ id: "333", name: "Muted", position: 1 }],
            channels: [
                { id: "111", name: "chat", type: 0 },
                { id: "222", name: "bots", type: 0 },
            ],
        },
        queue: async (operation: DashboardConfigurationOperationMap["leveling"], revision: number) => {
            queued.push(operation)
            return { queued: true, conflict: false, revision, jobId: "job1" }
        },
    } as unknown as ConfigSectionProps<"leveling">

    const ui = render(createElement(LevelingSettings, props))
    const form = within(ui.getByRole("region", { name: "Leveling", hidden: true }))
    const gamingBtn = form.getByRole("button", { name: /Active gaming/, hidden: true })
    assert.equal(gamingBtn.getAttribute("aria-pressed"), "false")

    fireEvent.click(gamingBtn)
    assert.equal(queued.length, 0)
    assert.equal(gamingBtn.getAttribute("aria-pressed"), "true")
    assert.equal((form.getByLabelText("XP per message") as HTMLInputElement).value, "20")
    assert.equal((form.getByLabelText("XP cooldown (seconds)") as HTMLInputElement).value, "60")

    await act(async () => {
        fireEvent.submit(
            form
                .getAllByRole("button", { hidden: true })
                .find((btn: HTMLElement) => btn.getAttribute("type") === "submit")!
                .closest("form")!,
        )
    })
    assert.deepEqual(queued, [
        {
            type: "settings",
            expectedRevision: 5,
            patch: {
                enabled: true,
                xpPerMessage: 20,
                cooldownSeconds: 60,
                onlyChannelIds: ["111"],
                excludedChannelIds: ["222"],
                excludedRoleIds: ["333"],
                levelUp: { channelId: null, rewardsOnly: false },
                rewardMode: "stack",
            },
        },
    ])
})

test("Multi-form quick-start presets in Anti-nuke, Alerts and Lockdown stage drafts without auto-saving or touching exemptions", () => {
    const antiNukeCalls: unknown[] = []
    const antiNukeUi = render(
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
                antiNukeCalls.push(op)
                return { queued: true, conflict: false, revision, jobId: "j1" }
            },
        } as unknown as ConfigSectionProps<"antinuke">),
    )
    const hardenedBtn = antiNukeUi.getByRole("button", { name: /Hardened defense/ })
    fireEvent.click(hardenedBtn)
    assert.equal(antiNukeCalls.length, 0)
    assert.equal(hardenedBtn.getAttribute("aria-pressed"), "true")
    assert.equal((antiNukeUi.getByRole("checkbox", { name: "Anti-nuke on" }) as HTMLInputElement).checked, true)
    assert.equal((antiNukeUi.getByRole("combobox", { name: "Mode" }) as HTMLSelectElement).value, "enforce")
    assert.equal((antiNukeUi.getByRole("combobox", { name: "Response" }) as HTMLSelectElement).value, "kick")
    assert.equal((antiNukeUi.getByLabelText("Incidents may start the lockdown") as HTMLInputElement).checked, true)
    assert.equal((antiNukeUi.getByLabelText("Trusted accounts 1") as HTMLInputElement).value, "99")
    cleanup()

    const alertsCalls: unknown[] = []
    const alertsUi = render(
        createElement(AlertsSettings, {
            remote: {
                family: "alerts",
                serverId: "2",
                configRevision: 4,
                jobs: [],
                data: {
                    settings: {
                        invites: false,
                        bots: false,
                        webhooks: false,
                        privileges: false,
                        impersonation: false,
                        kickBots: false,
                        deleteWebhooks: false,
                        removePermissions: false,
                        expectedBotIds: ["77"],
                        expectedWebhookIds: ["88"],
                    },
                    invites: null,
                },
            },
            connected: true,
            queue: async (op: unknown, revision: number) => {
                alertsCalls.push(op)
                return { queued: true, conflict: false, revision, jobId: "j1" }
            },
        } as unknown as ConfigSectionProps<"alerts">),
    )
    const activeBtn = alertsUi.getByRole("button", { name: /Active defense/ })
    fireEvent.click(activeBtn)
    assert.equal(alertsCalls.length, 0)
    assert.equal(activeBtn.getAttribute("aria-pressed"), "true")
    assert.equal((alertsUi.getByLabelText("Invite logs on") as HTMLInputElement).checked, true)
    assert.equal((alertsUi.getByLabelText("Kick unexpected bots on") as HTMLInputElement).checked, true)
    assert.equal((alertsUi.getByLabelText("Expected bots 1") as HTMLInputElement).value, "77")
    assert.equal((alertsUi.getByLabelText("Expected webhooks 1") as HTMLInputElement).value, "88")
    cleanup()

    const lockdownCalls: unknown[] = []
    const lockdownUi = render(
        createElement(LockdownSettings, {
            remote: {
                family: "lockdown",
                serverId: "2",
                configRevision: 4,
                jobs: [],
                data: {
                    settings: {
                        exemptChannelIds: ["123"],
                        pauseInvites: false,
                        pauseMemberDms: false,
                        endLiveStages: false,
                    },
                    lockdown: null,
                },
            },
            connected: true,
            catalog: { serverId: "2", roles: [], channels: [{ id: "123", name: "rules", type: 0 }] },
            queue: async (op: unknown, revision: number) => {
                lockdownCalls.push(op)
                return { queued: true, conflict: false, revision, jobId: "j1" }
            },
        } as unknown as ConfigSectionProps<"lockdown">),
    )
    const fullBtn = lockdownUi.getByRole("button", { name: /Full containment/ })
    fireEvent.click(fullBtn)
    assert.equal(lockdownCalls.length, 0)
    assert.equal(fullBtn.getAttribute("aria-pressed"), "true")
    assert.equal((lockdownUi.getByLabelText("Pause invites during lockdown") as HTMLInputElement).checked, true)
    assert.equal((lockdownUi.getByLabelText("Pause member DMs during lockdown") as HTMLInputElement).checked, true)
    assert.equal(
        (lockdownUi.getByLabelText("End live stages when locking stage channels") as HTMLInputElement).checked,
        true,
    )
    assert.ok(lockdownUi.getByRole("button", { name: "Remove rules" }))
    const exemptSection = within(lockdownUi.getByRole("region", { name: "Exempt channels" }))
    assert.equal(exemptSection.getByRole("button", { name: "Save exempt channels" }).hasAttribute("disabled"), true)
})
