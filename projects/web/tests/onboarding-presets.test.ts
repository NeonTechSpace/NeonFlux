import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import type {
    DashboardConfigurationDataMap,
    DashboardConfigurationOperationMap,
} from "@neonflux/backend/dashboard-contracts"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import { OnboardingSettings } from "../src/onboarding-checklist.tsx"
import { PresetSettings } from "../src/preset-settings.tsx"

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
    channels: [{ id: "31", name: "introductions", type: 0 }],
    roles: [
        { id: "2", name: "@everyone", position: 0 },
        { id: "41", name: "Member", position: 2 },
    ],
}
function setup<F extends "onboarding" | "presets">(family: F, data: DashboardConfigurationDataMap[F]) {
    const calls: Array<{ operation: DashboardConfigurationOperationMap[F]; revision: number }> = []
    const props = {
        remote: { family, serverId: "2", configRevision: 3, jobs: [], data },
        connected: true,
        catalog,
        queue: async (operation: DashboardConfigurationOperationMap[F], revision: number) => {
            calls.push({ operation, revision })
            return { queued: true, conflict: false, revision, jobId: "job1" }
        },
    } as unknown as ConfigSectionProps<F>
    const component = family === "onboarding" ? OnboardingSettings : PresetSettings
    return { ui: render(createElement(component as never, props as never)), calls }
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

test("The checklist steps save as one ordered list, and incomplete steps never reach the queue", async () => {
    const { ui, calls } = setup("onboarding", {
        settings: { enabled: true, delivery: "welcome", steps: [{ type: "rules" }], completionRoleId: null },
        completions: 4,
    })
    assert.ok(ui.getByText("Members who finished it in the last 7 days: 4"))
    const form = section(ui, "Steps")
    fireEvent.click(form.getByRole("button", { name: "Add step", hidden: true }))
    fireEvent.change(form.getByLabelText("Step 2"), { target: { value: "panel" } })
    await submit(form)
    assert.ok(form.getByRole("alert").textContent?.includes("Step 2: Enter the panel name"))
    assert.equal(calls.length, 0)
    fireEvent.change(form.getByLabelText("Panel name"), { target: { value: "Colors" } })
    fireEvent.click(form.getByRole("button", { name: "Add step", hidden: true }))
    fireEvent.change(form.getByLabelText("Step 3"), { target: { value: "link" } })
    const picker = form.getByRole("combobox", { name: "Step 3 channel", hidden: true })
    fireEvent.change(picker, { target: { value: "intro" } })
    fireEvent.keyDown(picker, { key: "Enter" })
    fireEvent.change(form.getByLabelText("Line"), { target: { value: " Say hello " } })
    await submit(form)
    assert.deepEqual(calls, [
        {
            operation: {
                type: "steps",
                steps: [
                    { type: "rules" },
                    { type: "panel", name: "colors" },
                    { type: "link", channelId: "31", text: "Say hello" },
                ],
            },
            revision: 3,
        },
    ])
})

test("A preset lists the exact changes and applies only after confirmation, with the token of that preview", async () => {
    const token = "0a1b2c3d"
    const { ui, calls } = setup("presets", {
        presets: [
            {
                name: "gaming",
                kind: "community",
                description: "Leveling with quick XP",
                token,
                changes: [{ family: "leveling", setting: "leveling", from: "off", to: "on" }],
            },
            { name: "strict", kind: "security", description: "Strict automod", token: "ffffffff", changes: [] },
        ],
    })
    assert.ok(ui.getByText("strict (security level): Already matches"))
    assert.ok(ui.queryByRole("region", { name: "Apply strict", hidden: true }) === null)
    assert.ok(within(ui.getByRole("list", { name: "Changes of gaming", hidden: true })).getByText("leveling: off → on"))
    const form = section(ui, "Apply gaming")
    // Nothing is applied until the manager confirms the listed changes
    assert.equal((form.getByRole("button", { name: "Apply preset", hidden: true }) as HTMLButtonElement).disabled, true)
    fireEvent.click(form.getByLabelText("Confirm the 1 change"))
    await submit(form)
    assert.deepEqual(calls, [{ operation: { type: "apply", name: "gaming", token }, revision: 3 }])
})

test("Multi-family preset plans show unique family scope chips and group changes by family", async () => {
    const token = "1a2b3c4d"
    const { ui, calls } = setup("presets", {
        presets: [
            {
                name: "support",
                kind: "community",
                description:
                    "Private support tickets with a starter category, 90-day history, help desk follow-ups, publishing, reminders, analytics and leveling off",
                token,
                changes: [
                    { family: "tickets", setting: "tickets", from: "off", to: "on" },
                    { family: "tickets", setting: "ticket history days", from: "30", to: "90" },
                    { family: "helpdesk", setting: "help desk reply reminder hours", from: "24", to: "12" },
                    { family: "profile", setting: "profiles", from: "off", to: "on" },
                    { family: "reminders", setting: "reminders", from: "off", to: "on" },
                ],
            },
            { name: "balanced", kind: "security", description: "Balanced safety", token: "eeeeeeee", changes: [] },
        ],
    })
    const cards = [...ui.container.querySelectorAll(".preset-card")]
    assert.equal(cards.length, 2)
    const [supportCard, matchedCard] = cards as [HTMLElement, HTMLElement]
    assert.equal(matchedCard.querySelector(".preset-families"), null)

    const chips = [...supportCard.querySelectorAll(".preset-families .preset-family-chip")].map(
        (node) => node.textContent,
    )
    assert.deepEqual(chips, ["Tickets", "Help desk", "Profiles", "Reminders"])

    const diffScroll = supportCard.querySelector(".preset-diff .preset-diff-scroll")
    assert.ok(diffScroll)
    const groupsRegion = within(supportCard).getByRole("group", { name: "Changes of support", hidden: true })
    assert.ok(groupsRegion.classList.contains("preset-diff-groups"))
    const groupLabels = [...groupsRegion.querySelectorAll(".preset-diff-group-label")].map((node) => node.textContent)
    assert.deepEqual(groupLabels, ["Tickets", "Help desk", "Profiles", "Reminders"])

    const ticketList = within(groupsRegion).getByRole("list", { name: "Tickets changes of support", hidden: true })
    assert.deepEqual(
        [...ticketList.querySelectorAll("li")].map((node) => node.textContent),
        ["tickets: off → on", "ticket history days: 30 → 90"],
    )
    const helpdeskList = within(groupsRegion).getByRole("list", { name: "Help desk changes of support", hidden: true })
    assert.deepEqual(
        [...helpdeskList.querySelectorAll("li")].map((node) => node.textContent),
        ["help desk reply reminder hours: 24 → 12"],
    )

    const form = section(ui, "Apply support")
    fireEvent.click(form.getByLabelText("Confirm the 5 changes"))
    await submit(form)
    assert.deepEqual(calls, [{ operation: { type: "apply", name: "support", token }, revision: 3 }])
})

test("Preset confirmation resets immediately when plan.token changes, scope chips carry data-group, balanced tier reads Standard, and preset-focus scrolls security into view", async () => {
    window.sessionStorage.setItem("neonflux:preset-focus", "security")
    const scrolledIds: string[] = []
    const originalScroll = window.HTMLElement.prototype.scrollIntoView
    window.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
        if (this.id) scrolledIds.push(this.id)
    }
    const calls: Array<{ operation: DashboardConfigurationOperationMap["presets"]; revision: number }> = []
    const makeProps = (token: string, configRevision: number) =>
        ({
            remote: {
                family: "presets",
                serverId: "2",
                configRevision,
                jobs: [],
                data: {
                    presets: [
                        {
                            name: "balanced",
                            kind: "security",
                            description: "Layered automod",
                            token,
                            changes: [
                                { family: "moderation", setting: "automod", from: "off", to: "on" },
                                { family: "publishing", setting: "publishing", from: "off", to: "on" },
                                { family: "analytics", setting: "analytics", from: "off", to: "on" },
                                { family: "tickets", setting: "tickets", from: "off", to: "on" },
                            ],
                        },
                    ],
                },
            },
            connected: true,
            catalog,
            queue: async (operation: DashboardConfigurationOperationMap["presets"], revision: number) => {
                calls.push({ operation, revision })
                return { queued: true, conflict: false, revision, jobId: "job1" }
            },
        }) as unknown as ConfigSectionProps<"presets">

    try {
        const ui = render(createElement(PresetSettings as never, makeProps("tok-1", 3) as never))
        // Consumed sessionStorage focus hint and scrolled Security baselines heading into view
        assert.equal(window.sessionStorage.getItem("neonflux:preset-focus"), null)
        assert.deepEqual(scrolledIds, ["presets-security-title"])

        // Section stage carries data-group="basics" and no dead is-presets class
        const stage = ui.container.querySelector("header.section-stage")
        assert.equal(stage?.getAttribute("data-group"), "basics")
        assert.equal(stage?.classList.contains("is-presets"), false)

        // Balanced security tier label reads Standard (not repeating Balanced)
        assert.equal(ui.container.querySelector(".security-meter-label")?.textContent, "Standard")

        // Scope chips carry unified navigation group colors
        const chipGroups = [...ui.container.querySelectorAll(".preset-family-chip")].map((node) => [
            node.textContent,
            node.getAttribute("data-group"),
        ])
        assert.deepEqual(chipGroups, [
            ["Moderation", "moderation"],
            ["Publishing", "messaging"],
            ["Analytics", "insights"],
            ["Tickets", "community"],
        ])

        // H3: checking Confirm then receiving a new token resets checkbox immediately and blocks apply
        const formBefore = section(ui, "Apply balanced")
        const checkboxBefore = formBefore.getByLabelText("Confirm the 4 changes") as HTMLInputElement
        fireEvent.click(checkboxBefore)
        assert.equal(checkboxBefore.checked, true)
        assert.equal(
            (formBefore.getByRole("button", { name: "Apply preset", hidden: true }) as HTMLButtonElement).disabled,
            false,
        )

        ui.rerender(createElement(PresetSettings as never, makeProps("tok-2", 4) as never))
        const formAfter = section(ui, "Apply balanced")
        const checkboxAfter = formAfter.getByLabelText("Confirm the 4 changes") as HTMLInputElement
        assert.equal(checkboxAfter.checked, false)
        assert.equal(
            (formAfter.getByRole("button", { name: "Apply preset", hidden: true }) as HTMLButtonElement).disabled,
            true,
        )

        // Re-confirming submits the new token cleanly
        fireEvent.click(checkboxAfter)
        await submit(formAfter)
        assert.deepEqual(calls, [{ operation: { type: "apply", name: "balanced", token: "tok-2" }, revision: 4 }])
    } finally {
        window.HTMLElement.prototype.scrollIntoView = originalScroll
        window.sessionStorage.clear()
    }
})
