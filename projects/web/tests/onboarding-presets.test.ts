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
    assert.ok(ui.getByText("4 members finished it in the last 7 days"))
    const form = section(ui, "Checklist")
    const add = () => fireEvent.click(form.getByRole("button", { name: "Add a step" }))
    const kind = (step: number, value: string) =>
        fireEvent.change(form.getByRole("combobox", { name: `Step ${step}` }), { target: { value } })
    add()
    kind(2, "panel")
    await submit(form)
    assert.ok(form.getByRole("alert").textContent?.includes("Step 2: Choose the message with the roles"))
    assert.equal(calls.length, 0)
    // The names could not be loaded here, so one is typed
    fireEvent.change(form.getByLabelText("Message with the roles"), { target: { value: "Colors" } })
    add()
    kind(3, "link")
    const channel = form.getByRole("combobox", { name: "Channel" })
    fireEvent.change(channel, { target: { value: "introductions" } })
    fireEvent.keyDown(channel, { key: "Enter" })
    fireEvent.change(form.getByLabelText("What to do there"), { target: { value: " Say hello " } })
    fireEvent.click(form.getByRole("button", { name: "Move step 3 up" }))
    await submit(form)
    // Only what changed is sent, and the switch, the greeting and the role stay as saved
    assert.deepEqual(calls, [
        {
            operation: {
                type: "steps",
                steps: [
                    { type: "rules" },
                    { type: "link", channelId: "31", text: "Say hello" },
                    { type: "panel", name: "colors" },
                ],
            },
            revision: 3,
        },
    ])
})

const changes = (ui: ReturnType<typeof render>, name: string) =>
    within(ui.getByRole("list", { name, hidden: true }))
        .getAllByRole("listitem", { hidden: true })
        .map((item) => item.textContent)
const gains = (card: Element) =>
    [...card.querySelectorAll(".preset-gains li")].map((item) => [item.textContent, item.getAttribute("data-group")])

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
    assert.ok(within(ui.getByRole("article", { name: "Strict" })).getByText("Already set up"))
    assert.ok(ui.queryByRole("region", { name: "Apply strict", hidden: true }) === null)
    assert.deepEqual(changes(ui, "Levels changes of Gaming community"), ["leveling off → on"])
    const form = section(ui, "Apply gaming")
    // Nothing is applied until the manager confirms the listed changes
    assert.equal((form.getByRole("button", { name: "Apply preset", hidden: true }) as HTMLButtonElement).disabled, true)
    fireEvent.click(form.getByLabelText("Make this 1 change"))
    await submit(form)
    assert.deepEqual(calls, [{ operation: { type: "apply", name: "gaming", token }, revision: 3 }])
})

test("A preset shows what it brings before it is applied, and groups its exact changes by feature", async () => {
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
    assert.equal(matchedCard.querySelector(".preset-gains"), null)
    assert.deepEqual(gains(supportCard), [
        ["Tickets", "talk"],
        ["Help desk", "talk"],
        ["Profiles", "play"],
        ["Reminders", "play"],
    ])
    assert.deepEqual(
        [...supportCard.querySelectorAll(".preset-list h4")].map((node) => node.textContent),
        ["Tickets", "Help desk", "Profiles", "Reminders"],
    )
    assert.deepEqual(changes(ui, "Tickets changes of Support server"), [
        "tickets off → on",
        "ticket history days 30 → 90",
    ])
    assert.deepEqual(changes(ui, "Help desk changes of Support server"), ["help desk reply reminder hours 24 → 12"])

    const form = section(ui, "Apply support")
    fireEvent.click(form.getByLabelText("Make these 5 changes"))
    await submit(form)
    assert.deepEqual(calls, [{ operation: { type: "apply", name: "support", token }, revision: 3 }])
})

test("A preset confirmation resets at once when the preview changes, and a link to a preset opens its exact changes", async () => {
    window.history.replaceState(null, "", "/presets#preset-balanced")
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
                                { family: "moderation", setting: "rule preset-spam", from: "none", to: "spam, delete" },
                                { family: "helpdesk", setting: "help desk reply reminder hours", from: "24", to: "12" },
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
        assert.deepEqual(scrolledIds, ["preset-balanced"])
        assert.equal(document.activeElement?.id, "preset-balanced")
        assert.equal(ui.container.querySelector("details")?.open, true)
        // A safety level names what it protects from, and a feature without such a word names itself
        assert.deepEqual(gains(ui.container), [
            ["Spam", "protect"],
            ["Help desk", "talk"],
            ["Statistics", "run"],
            ["Tickets", "talk"],
        ])

        // H3: checking Confirm then receiving a new token resets checkbox immediately and blocks apply
        const formBefore = section(ui, "Apply balanced")
        const checkboxBefore = formBefore.getByLabelText("Make these 4 changes") as HTMLInputElement
        fireEvent.click(checkboxBefore)
        assert.equal(checkboxBefore.checked, true)
        assert.equal(
            (formBefore.getByRole("button", { name: "Apply preset", hidden: true }) as HTMLButtonElement).disabled,
            false,
        )

        ui.rerender(createElement(PresetSettings as never, makeProps("tok-2", 4) as never))
        const formAfter = section(ui, "Apply balanced")
        const checkboxAfter = formAfter.getByLabelText("Make these 4 changes") as HTMLInputElement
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
        window.history.replaceState(null, "", "/")
        window.HTMLElement.prototype.scrollIntoView = originalScroll
        window.sessionStorage.clear()
    }
})
