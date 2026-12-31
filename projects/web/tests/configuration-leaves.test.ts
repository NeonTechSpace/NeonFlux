import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import type { ComponentType } from "react"
import type {
    DashboardConfigurationDataMap,
    DashboardConfigurationFamily,
    DashboardConfigurationOperationMap,
} from "@neonflux/backend/dashboard-contracts"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import { SafetySettings } from "../src/safety-settings.tsx"
import { GreetingSettings } from "../src/greeting-settings.tsx"
import { CleanupSettings } from "../src/cleanup-settings.tsx"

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
    roles: [{ id: "55", name: "🌿 Support", position: 1 }],
    channels: [
        { id: "123", name: "🌿 Welcome", type: 0 },
        { id: "456", name: "⭐ Calendar", type: 0 },
        { id: "789", name: "🎫 Tickets", type: 4 },
        { id: "321", name: "💡 Ideas", type: 15 },
        { id: "654", name: "📷 Gallery", type: 16 },
        { id: "987", name: "📣 News", type: 5 },
    ],
}
const templates = [
    {
        kind: "template" as const,
        name: "welcome",
        revision: 9,
        content: { content: "Hello" },
        canonicalContent: { content: "Hello" },
        createdAt: 1,
        updatedAt: 2,
    },
]
function setup<F extends DashboardConfigurationFamily>(
    Component: ComponentType<ConfigSectionProps<F>>,
    family: F,
    data: DashboardConfigurationDataMap[F],
    serverCatalog: typeof catalog = catalog,
) {
    const calls: Array<{ operation: DashboardConfigurationOperationMap[F]; revision: number; requestId: string }> = []
    const props = {
        remote: { family, serverId: "2", configRevision: 7, jobs: [], data },
        connected: true,
        catalog: serverCatalog,
        defaultOwnerId: "99",
        templates,
        queue: async (operation: DashboardConfigurationOperationMap[F], revision: number, requestId: string) => {
            calls.push({ operation, revision, requestId })
            return { queued: true, conflict: false, revision, jobId: "job1" }
        },
    } as unknown as ConfigSectionProps<F>
    const ui = render(createElement(Component, props))
    return { ui, props, calls }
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
// Clicks a form's button once and checks the form asks for no confirmation tick first
async function clickOnce(form: ReturnType<typeof within>, name: string) {
    assert.equal(form.queryAllByRole("checkbox", { hidden: true }).length, 0)
    const button = form.getByRole("button", { name, hidden: true }) as HTMLButtonElement
    assert.equal(button.disabled, false)
    await act(async () => {
        fireEvent.click(button)
    })
}
// Event editors mount once their details open
async function openEditors(ui: ReturnType<typeof render>) {
    for (const details of ui.container.querySelectorAll("details"))
        await act(async () => {
            details.open = true
            fireEvent(details, new window.Event("toggle"))
        })
}
function pick(form: ReturnType<typeof within>, name: string, query: string) {
    const input = form.getByRole("combobox", { name, hidden: true })
    fireEvent.change(input, { target: { value: query } })
    fireEvent.keyDown(input, { key: "Enter" })
}
const moderation: DashboardConfigurationDataMap["moderation"] = {
    settings: {
        manualModerationEnabled: true,
        appealsEnabled: true,
        staffRoleIds: { moderation: [], cases: [], automod: [], security: [], appeals: [] },
        logChannelId: null,
        automodEnabled: true,
        automodMode: "dry-run",
        automodBotMessagesEnabled: false,
        securityEnabled: true,
        securityMode: "dry-run",
        joinEnabled: false,
        joinThreshold: 5,
        joinWindowSeconds: 10,
        joinDefcon2: false,
        honeypotEnabled: false,
        honeypotChannelIds: [],
        watchlistEnabled: false,
        defcon: 3,
    },
    privateDataRoleId: null,
    rules: [],
    watchlist: [],
}

const choose = (form: ReturnType<typeof within>, name: string) =>
    fireEvent.click(form.getByRole("radio", { name, hidden: true }))
const set = (form: ReturnType<typeof within>, name: string, value: string) =>
    fireEvent.change(form.getByLabelText(name), { target: { value } })
type NewRule = Pick<Extract<DashboardConfigurationOperationMap["moderation"], { type: "rule-create" }>, "rule">
/** A length of time outside the usual ones: Other, then its amount in the unit it opens with or a named one */
const setLength = (form: ReturnType<typeof within>, name: string, amount: string, unit?: string) => {
    set(form, name, "other")
    const units = form.getByLabelText(`${name}: Unit`) as HTMLSelectElement
    if (unit) set(form, `${name}: Unit`, [...units.options].find((option) => option.text === unit)!.value)
    set(form, `${name}: Amount`, amount)
}
const flip = async (form: ReturnType<typeof within>) => {
    fireEvent.click(form.getByRole("checkbox", { hidden: true }))
    await submit(form)
}
const filter = {
    name: "uploads",
    type: "attachments" as const,
    enabled: true,
    priority: 1,
    action: "delete" as const,
    threshold: 5,
    windowSeconds: 10,
    durationSeconds: 60,
    patterns: [],
    domainMode: "block" as const,
    channelIds: [],
    exemptChannelIds: [],
    exemptRoleIds: ["55"],
}
test("A file filter compares the saved winner with an edit and honors exemptions without queueing", async () => {
    const { ui, calls } = setup(SafetySettings, "moderation", {
        ...moderation,
        rules: [filter, { ...filter, name: "priority", priority: 10, action: "warn" }],
    })
    // A filter's fields mount once its row is opened
    assert.equal(ui.queryByRole("region", { name: "Filter: uploads", hidden: true }) === null, true)
    fireEvent.click(ui.getByRole("button", { name: /^Uploads/ }))
    const fields = section(ui, "Filter: uploads")
    set(fields, "Priority, the higher acts first", "11")
    const says = () =>
        within(fields.getByRole("group", { name: "Try it", hidden: true })).getByRole("status", { hidden: true })
            .textContent!
    assert.match(says(), /Now: Warn the member, by priority\. Only written down/)
    assert.match(says(), /With this edit: Delete the message, by uploads\. Only written down/)
    pick(fields, "With role", "Support")
    assert.match(says(), /With this edit: Nothing$/)
    assert.deepEqual(calls, [])
})

test("The flood check and the trap channels save with the shared configuration CAS", async () => {
    const { ui, calls } = setup(SafetySettings, "moderation", moderation)
    const flood = section(ui, "A flood of joins")
    set(flood, "People", "12")
    set(flood, "Within", "30")
    await submit(flood)
    const traps = section(ui, "Channels that are traps")
    pick(traps, "Trap channels", "cal")
    await submit(traps)
    await flip(section(ui, "Many people at once"))
    assert.deepEqual(
        calls.map((call) => call.operation),
        [
            { type: "settings", patch: { joinThreshold: 12, joinWindowSeconds: 30 } },
            { type: "settings", patch: { honeypotChannelIds: ["456"] } },
            { type: "settings", patch: { joinEnabled: true } },
        ],
    )
    assert.equal(calls[0]?.revision, 7)
})
test("The warning limit reads as off with its defaults, switches on alone and says when it only writes things down", async () => {
    const { ui, calls } = setup(SafetySettings, "moderation", moderation)
    const on = section(ui, "Warning limit").getByRole("checkbox", { hidden: true }) as HTMLInputElement
    assert.equal(on.checked, false)
    const form = section(ui, "How many warnings are too many")
    const shown = (name: string) => (form.getByLabelText(name) as HTMLInputElement).value
    assert.deepEqual([shown("Warnings"), shown("Within"), shown("Time out for")], ["3", "30", "3600"])
    // The filters only watch, and the limit follows them
    assert.ok(ui.getByText(/only writes things down until the filters/))
    await flip(section(ui, "Warning limit"))
    assert.deepEqual(calls[0]?.operation, { type: "settings", patch: { warningPenaltyEnabled: true } })
})
test("With the filters off, the warning limit can be let to act without switching them on", async () => {
    const off = { ...moderation, settings: { ...moderation.settings, automodEnabled: false } }
    const { ui, calls } = setup(SafetySettings, "moderation", off)
    await clickOnce(section(ui, "Let the warning limit act"), "Let the limit time members out")
    assert.deepEqual(calls[0]?.operation, { type: "settings", patch: { automodMode: "enforce" } })
    cleanup()
    const acting = { ...off, settings: { ...off.settings, automodMode: "enforce" as const } }
    const { ui: done } = setup(SafetySettings, "moderation", acting)
    assert.equal(done.queryByRole("region", { name: "Let the warning limit act", hidden: true }) === null, true)
})
test("Switching the warning limit off stays a disable-only request", async () => {
    const { ui, calls } = setup(SafetySettings, "moderation", {
        ...moderation,
        settings: {
            ...moderation.settings,
            automodMode: "enforce" as const,
            warningPenaltyEnabled: true,
            warningPenaltyCount: 5,
            warningPenaltyDays: 14,
            warningPenaltySeconds: 7200,
        },
    })
    assert.equal(ui.queryByText(/only writes things down until the filters/) === null, true)
    await flip(section(ui, "Warning limit"))
    assert.deepEqual(calls[0]?.operation, { type: "settings", patch: { warningPenaltyEnabled: false } })
})
test("The warning limit sends its bounds through the form, and a length past them is not sent", async () => {
    const { ui, calls } = setup(SafetySettings, "moderation", moderation)
    const form = section(ui, "How many warnings are too many")
    set(form, "Warnings", "20")
    set(form, "Within", "365")
    setLength(form, "Time out for", "366", "days")
    await submit(form)
    assert.equal(calls.length, 0)
    set(form, "Time out for: Amount", "365")
    await submit(form)
    assert.deepEqual(calls[0]?.operation, {
        type: "settings",
        patch: { warningPenaltyCount: 20, warningPenaltyDays: 365, warningPenaltySeconds: 31536000 },
    })
})
test("Bots and webhooks can be checked too, and a new filter offers every kind and starts from its usual amounts", async () => {
    const { ui, calls } = setup(SafetySettings, "moderation", moderation)
    await flip(section(ui, "Check bots and webhooks"))
    assert.deepEqual(calls[0]?.operation, { type: "settings", patch: { automodBotMessagesEnabled: true } })
    const create = section(ui, "New filter")
    // Every kind, and four actions
    assert.equal(create.getAllByRole("radio", { hidden: true }).length, 12 + 4)
    choose(create, "Mentions over time")
    choose(create, "Warn the member")
    await submit(create)
    const { rule } = calls[1]?.operation as NewRule
    // Without a name of its own, a filter takes its kind's
    assert.deepEqual(
        [rule.name, rule.type, rule.threshold, rule.windowSeconds, rule.action, rule.enabled],
        ["mention-rate", "mention-rate", 10, 30, "warn", true],
    )
    cleanup()
    const links = setup(SafetySettings, "moderation", moderation)
    const fake = section(links.ui, "New filter")
    set(fake, "Name", "lookalikes")
    choose(fake, "Fake links")
    await submit(fake)
    const second = (links.calls[0]?.operation as NewRule).rule
    assert.deepEqual([second.name, second.type], ["lookalikes", "deceptive-links"])
})
test("Switching a protection off sends only that switch, which DEFCON 1 still allows", async () => {
    const { ui, calls } = setup(SafetySettings, "moderation", moderation)
    for (const name of ["Spam and link filters", "Join checks"]) {
        choose(section(ui, name), "Off")
        await submit(section(ui, name))
    }
    await flip(section(ui, "Appeals"))
    assert.deepEqual(
        calls.map((call) => call.operation),
        [
            { type: "settings", patch: { automodEnabled: false } },
            { type: "settings", patch: { securityEnabled: false } },
            { type: "settings", patch: { appealsEnabled: false } },
        ],
    )
})
test("Filters and join checks go from off to watching or acting in one save, and the emergency level saves alone", async () => {
    const { ui, calls } = setup(SafetySettings, "moderation", {
        ...moderation,
        settings: { ...moderation.settings, automodEnabled: false, securityEnabled: false },
    })
    // The stored mode of both is already watching, so only watching changes only the switch
    for (const [name, choice] of [
        ["Spam and link filters", "Act"],
        ["Join checks", "Watch only"],
        ["Emergency level", "Emergency"],
    ] as const) {
        choose(section(ui, name), choice)
        await submit(section(ui, name))
    }
    assert.deepEqual(
        calls.map((call) => call.operation),
        [
            { type: "settings", patch: { automodEnabled: true, automodMode: "enforce" } },
            { type: "settings", patch: { securityEnabled: true } },
            { type: "settings", patch: { defcon: 1 } },
        ],
    )
})
test("Staff roles stored in another scope order are not a change, so only an edited job is sent", async () => {
    const { ui, calls } = setup(SafetySettings, "moderation", {
        ...moderation,
        settings: {
            ...moderation.settings,
            defcon: 1,
            staffRoleIds: { appeals: [], automod: [], cases: [], moderation: ["50"], security: [] },
        },
    })
    await flip(section(ui, "Appeals"))
    // Jobs with different roles show one field each
    const staff = section(ui, "Staff roles")
    pick(staff, "Decide appeals", "support")
    await submit(staff)
    assert.deepEqual(
        calls.map((call) => call.operation),
        [
            { type: "settings", patch: { appealsEnabled: false } },
            {
                type: "settings",
                patch: { staffRoleIds: { moderation: ["50"], cases: [], automod: [], security: [], appeals: ["55"] } },
            },
        ],
    )
})
test("One field gives a role every staff job while the jobs share their roles", async () => {
    const { ui, calls } = setup(SafetySettings, "moderation", moderation)
    const staff = section(ui, "Staff roles")
    pick(staff, "Staff roles", "support")
    await submit(staff)
    const all = ["55"]
    assert.deepEqual(calls[0]?.operation, {
        type: "settings",
        patch: { staffRoleIds: { moderation: all, cases: all, automod: all, security: all, appeals: all } },
    })
})
test("Cases are kept for a number of days or until erased", async () => {
    const { ui, calls } = setup(SafetySettings, "moderation", moderation)
    const keep = section(ui, "How long cases are kept")
    assert.equal(keep.queryByLabelText("Delete cases after") === null, true)
    choose(keep, "For a while")
    set(keep, "Delete cases after", "90")
    await submit(keep)
    cleanup()
    const kept = setup(SafetySettings, "moderation", {
        ...moderation,
        settings: { ...moderation.settings, caseRetentionDays: 30 },
    })
    const form = section(kept.ui, "How long cases are kept")
    assert.equal((form.getByLabelText("Delete cases after") as HTMLSelectElement).value, "30")
    choose(form, "Until someone erases them")
    await submit(form)
    assert.deepEqual(
        [...calls, ...kept.calls].map((call) => call.operation),
        [
            { type: "settings", patch: { caseRetentionDays: 90 } },
            { type: "settings", patch: { caseRetentionDays: null } },
        ],
    )
})
test("A word filter takes its list one per line without repeats, and refuses a line too long or a list past 1000", async () => {
    const { ui, calls } = setup(SafetySettings, "moderation", moderation)
    const create = section(ui, "New filter")
    choose(create, "Words")
    const box = create.getByLabelText(/^Words and phrases/) as HTMLTextAreaElement
    const write = (value: string) => fireEvent.change(box, { target: { value } })
    for (const wrong of [
        `spam\n${"x".repeat(201)}`,
        Array.from({ length: 1001 }, (_, index) => `word${index}`).join("\n"),
    ]) {
        write(wrong)
        assert.equal(box.validity.valid, false)
        await submit(create)
        assert.equal(calls.length, 0)
    }
    write("spam\r\n  scam* \n\nspam\n*bait")
    assert.equal(box.validity.valid, true)
    await submit(create)
    assert.deepEqual((calls[0]?.operation as NewRule).rule.patterns, ["spam", "scam*", "*bait"])
})
test("A filter can be tried before it is saved, and shows what the member reads about it", async () => {
    const { ui, calls } = setup(SafetySettings, "moderation", moderation)
    const create = section(ui, "New filter")
    const scene = () => create.getByRole("region", { name: "Try the filter", hidden: true }),
        verdict = () => within(scene()).getByRole("status", { hidden: true }).textContent,
        told = () => create.getByText(/^(Your message was removed in|Warning in)/).closest("[aria-hidden]") === null,
        write = (text: string) =>
            fireEvent.change(create.getByRole("textbox", { name: "Write as a member", hidden: true }), {
                target: { value: text },
            })
    assert.match(verdict()!, /^Removed, message \d+ in 10 seconds$/)
    choose(create, "Words")
    fireEvent.change(create.getByLabelText(/^Words and phrases/), { target: { value: "free nitro" } })
    assert.equal(verdict(), "Removed", "The sample is made from the filter's own list")
    write("Nitro is not free")
    assert.deepEqual([verdict(), told()], ["Passes", false])
    write("FREE   nitro")
    assert.equal(verdict(), "Passes")
    write("Get FREE NITRO!")
    assert.deepEqual([verdict(), told()], ["Removed", true])
    choose(create, "Warn the member")
    assert.deepEqual([verdict(), told()], ["Stays", true])
    choose(create, "Only write it down")
    assert.deepEqual([verdict(), told()], ["Stays", false])
    choose(create, "Fake links")
    assert.equal(verdict(), "Stays", "The built-in sample is a link that filter stops")
    write("https://fluxer.com/login")
    assert.equal(verdict(), "Passes")
    fireEvent.keyDown(create.getByRole("textbox", { name: "Write as a member", hidden: true }), { key: "Enter" })
    assert.equal(calls.length, 0, "Trying it saves nothing")
})
test("What a punished member reads follows the appeals switch before it is saved", () => {
    const { ui } = setup(SafetySettings, "moderation", moderation)
    fireEvent.click(ui.getByRole("button", { name: /What a punished member reads/ }))
    const shown = () => ui.getAllByText(/^(Warning in|Banned from)/).filter((title) => !title.closest("[aria-hidden]"))
    assert.match(shown()[0]!.textContent!, /^Warning in/)
    fireEvent.click(ui.getByRole("radio", { name: "Ban" }))
    assert.match(shown()[0]!.textContent!, /^Banned from/)
})
test("Choosing another kind keeps a list the person wrote and otherwise takes that kind's usual one", async () => {
    const { ui, calls } = setup(SafetySettings, "moderation", moderation)
    const create = section(ui, "New filter")
    const list = (name: RegExp) => create.getByLabelText(name) as HTMLTextAreaElement
    choose(create, "Server invites")
    assert.match(list(/^What counts as an invite/).value, /fluxer\.gg/)
    choose(create, "Words")
    assert.equal(list(/^Words and phrases/).value, "")
    fireEvent.change(list(/^Words and phrases/), { target: { value: "example.org" } })
    choose(create, "Websites")
    await submit(create)
    const { rule } = calls[0]?.operation as { rule: { type: string; patterns: string[] } }
    assert.deepEqual([rule.type, rule.patterns], ["domains", ["example.org"]])
})
test("A website filter takes whole links by their plain name, and names an entry that is no website", async () => {
    const { ui, calls } = setup(SafetySettings, "moderation", moderation)
    const create = section(ui, "New filter")
    choose(create, "Websites")
    const list = create.getByLabelText(/^Websites/, { selector: "textarea" })
    fireEvent.change(list, { target: { value: "" } })
    await submit(create)
    assert.match(create.getByRole("alert", { hidden: true }).textContent!, /at least one website/)
    fireEvent.change(list, { target: { value: "https://www.example.org/shop?page=2\nnot a website" } })
    await submit(create)
    assert.match(create.getByRole("alert", { hidden: true }).textContent!, /does not fit: not a website/)
    assert.equal(calls.length, 0)
    fireEvent.change(list, { target: { value: "https://www.example.org/shop?page=2\nexample.org\nshop.example.net" } })
    await submit(create)
    assert.deepEqual((calls[0]?.operation as { rule: { patterns: string[] } }).rule.patterns, [
        "example.org",
        "shop.example.net",
    ])
})
test("Rule channels and exempt roles take more than 20 IDs, pasted as mentions or IDs at once, and staff roles too", async () => {
    const channelIds = Array.from({ length: 21 }, (_, index) => String(1000 + index)),
        roleIds = Array.from({ length: 21 }, (_, index) => String(2000 + index))
    const { ui, calls } = setup(SafetySettings, "moderation", moderation, {
        serverId: "2",
        roles: roleIds.map((id, index) => ({ id, name: `Role ${index}`, position: index + 1 })),
        channels: channelIds.map((id, index) => ({ id, name: `Room ${index}`, type: 0 })),
    })
    const paste = (form: ReturnType<typeof within>, name: string, text: string) =>
        fireEvent.paste(form.getByRole("combobox", { name, hidden: true }), {
            clipboardData: { getData: () => text },
        })
    const create = section(ui, "New filter")
    // Mentions split by spaces, commas or lines, and an ID that matches no channel stays in the box
    paste(create, "Only in these channels", `${channelIds.map((id) => `<#${id}>`).join(", ")}\n9999`)
    assert.equal(
        (create.getByRole("combobox", { name: "Only in these channels", hidden: true }) as HTMLInputElement).value,
        "9999",
    )
    paste(create, "Not for these roles", roleIds.join(" "))
    await submit(create)
    const rule = (calls[0]?.operation as { rule: { channelIds: string[]; exemptRoleIds: string[] } }).rule
    assert.deepEqual([rule.channelIds, rule.exemptRoleIds], [channelIds, roleIds])
    const staff = section(ui, "Staff roles")
    fireEvent.click(staff.getByRole("button", { name: "Different roles for each job", hidden: true }))
    paste(staff, "Read cases", roleIds.join("\n"))
    await submit(staff)
    assert.deepEqual(
        (calls[1]?.operation as { patch: { staffRoleIds: { cases: string[] } } }).patch.staffRoleIds.cases,
        roleIds,
    )
})
test("Only the server owner can choose the private data role, which saves through the shared configuration queue", async () => {
    const { ui, props, calls } = setup(SafetySettings, "moderation", moderation)
    const locked = section(ui, "Who reads cases here")
    assert.ok(locked.getByText(/Only the server owner can change this/))
    pick(locked, "Role that may read cases on this website", "support")
    await submit(locked)
    assert.equal(calls.length, 0)
    cleanup()
    const owner = render(
        createElement(SafetySettings, { ...props, catalog: { ...catalog, ownerId: "99" }, userId: "99" }),
    )
    const form = section(owner, "Who reads cases here")
    pick(form, "Role that may read cases on this website", "support")
    await submit(form)
    assert.deepEqual(
        calls.map((call) => call.operation),
        [{ type: "private-role", roleId: "55" }],
    )
})

test("Watchlist authored reasons are editable without exposing private moderation runtime records", async () => {
    const { ui, calls } = setup(SafetySettings, "moderation", {
        ...moderation,
        watchlist: [{ userId: "555", reason: "Old reason", createdAt: 1 }],
    })
    fireEvent.click(ui.getByRole("button", { name: /^555/, hidden: true }))
    const form = section(ui, "Watched member: 555")
    fireEvent.change(form.getByLabelText("Why"), { target: { value: "Updated configured reason" } })
    await submit(form)
    assert.deepEqual(calls[0]?.operation, { type: "watchlist-add", userId: "555", reason: "Updated configured reason" })
})
test("Moderation rule and watchlist pagination use independent collection cursors", () => {
    const { ui, props } = setup(SafetySettings, "moderation", moderation),
        pages: Array<[string, string | undefined]> = []
    ui.rerender(
        createElement(SafetySettings, {
            ...props,
            remote: { ...props.remote, nextCursors: { rules: "synthetic-rules", watchlist: "synthetic-watchlist" } },
            loadPage: (collection, cursor) => pages.push([collection, cursor]),
        }),
    )
    fireEvent.click(ui.getByRole("button", { name: "Show more filters" }))
    fireEvent.click(ui.getByRole("button", { name: "Show more people", hidden: true }))
    assert.deepEqual(pages, [
        ["rules", "synthetic-rules"],
        ["watchlist", "synthetic-watchlist"],
    ])
})
test("Saving a safety setting never undoes staff roles that were changed elsewhere meanwhile", async () => {
    const { ui, props, calls } = setup(SafetySettings, "moderation", moderation)
    const form = section(ui, "Appeals")
    fireEvent.click(form.getByRole("checkbox", { hidden: true }))
    // Remote adds a staff role at revision + 1 while user only toggled Appeals
    ui.rerender(
        createElement(SafetySettings, {
            ...props,
            remote: {
                ...props.remote,
                configRevision: props.remote.configRevision + 1,
                data: {
                    ...moderation,
                    settings: {
                        ...moderation.settings,
                        staffRoleIds: { ...moderation.settings.staffRoleIds, moderation: ["55"] },
                    },
                },
            },
        }),
    )
    assert.equal(form.queryByText("Changed elsewhere"), null)
    await submit(form)
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0]?.operation, { type: "settings", patch: { appealsEnabled: false } })
    assert.equal(calls[0]?.revision, props.remote.configRevision + 1)
})

test("Rules show the staff log channel, link to Logs and never send it", async () => {
    const opened: string[] = []
    const { ui, props, calls } = setup(SafetySettings, "moderation", {
        ...moderation,
        settings: { ...moderation.settings, logChannelId: "456" },
    })
    ui.rerender(createElement(SafetySettings, { ...props, openSection: (sectionId) => opened.push(sectionId) }))
    assert.ok(ui.getByText("#⭐ Calendar"))
    fireEvent.click(ui.getByRole("button", { name: "Change the staff log channel" }))
    assert.deepEqual(opened, ["logs"])
    await flip(section(ui, "Appeals"))
    assert.deepEqual(calls[0]?.operation, { type: "settings", patch: { appealsEnabled: false } })
})

test("Filters that need two channels or accounts refuse one, and file types are checked and normalized", async () => {
    for (const [kind, label, type] of [
        ["Many channels at once", "Channels", "channel-burst"],
        ["Many accounts, one message", "Accounts", "raid-wave"],
    ] as const) {
        const { ui, calls } = setup(SafetySettings, "moderation", moderation)
        const create = section(ui, "New filter")
        choose(create, kind)
        set(create, label, "1")
        await submit(create)
        assert.equal(calls.length, 0)
        set(create, label, "3")
        await submit(create)
        const { rule } = calls[0]?.operation as { rule: { type: string; threshold: number } }
        assert.deepEqual([rule.type, rule.threshold], [type, 3])
        cleanup()
    }
    const { ui, calls } = setup(SafetySettings, "moderation", moderation)
    const create = section(ui, "New filter")
    choose(create, "Files")
    choose(create, "Everything except the types below")
    await submit(create)
    assert.match(create.getByRole("alert").textContent!, /at least one file type/)
    const box = create.getByLabelText("File types")
    fireEvent.change(box, { target: { value: "not a type" } })
    await submit(create)
    assert.match(create.getByRole("alert").textContent!, /not a type/)
    assert.equal(calls.length, 0)
    fireEvent.change(box, { target: { value: ".ZIP\ntar" } })
    await submit(create)
    const { rule } = calls[0]?.operation as { rule: { type: string; patterns: string[]; domainMode: string } }
    assert.deepEqual([rule.type, rule.patterns, rule.domainMode], ["attachments", ["zip", "tar"], "allow"])
})
test("A filter's own switch sends only that switch, and a name in use is refused before it is sent", async () => {
    const spam = { ...filter, name: "spam", type: "spam" as const, exemptRoleIds: [] }
    const { ui, calls } = setup(SafetySettings, "moderation", { ...moderation, rules: [spam] })
    await flip(section(ui, "Filter spam: On"))
    assert.deepEqual(calls[0]?.operation, { type: "rule-update", name: "spam", patch: { enabled: false } })
    const create = section(ui, "New filter")
    choose(create, "Warn the member")
    await submit(create)
    assert.match(create.getByRole("alert").textContent!, /spam exists/)
    assert.equal(calls.length, 1)
})

test("Pausing invites, the account check and the first minutes save partial patches", async () => {
    const { ui, calls } = setup(SafetySettings, "moderation", moderation)
    const flood = section(ui, "A flood of joins")
    assert.ok(flood.getByText(/They stay paused until/))
    fireEvent.click(flood.getByLabelText("Pause all invites"))
    await submit(flood)

    const checked = (form: ReturnType<typeof within>, name: string) =>
        (form.getByRole("radio", { name, hidden: true }) as HTMLInputElement).checked
    const accounts = section(ui, "Signs of a fake account")
    assert.equal((accounts.getByLabelText("Account younger than") as HTMLSelectElement).value, "24")
    assert.equal(checked(accounts, "Only write it down"), true)
    fireEvent.click(accounts.getByLabelText("No profile picture"))
    setLength(accounts, "Account younger than", "2")
    choose(accounts, "Time out")
    setLength(accounts, "For how long", "30", "minutes")
    await submit(accounts)

    const first = section(ui, "The first minutes of a new member")
    assert.equal((first.getByLabelText("After joining, for") as HTMLSelectElement).value, "30")
    assert.equal(checked(first, "Delete the message"), true)
    fireEvent.click(first.getByLabelText("Links"))
    set(first, "After joining, for", "60")
    choose(first, "Time out")
    setLength(first, "Time out for", "15")
    pick(first, "Not for these roles", "support")
    await submit(first)
    await flip(section(ui, "Suspicious accounts"))
    await flip(section(ui, "First minutes"))
    assert.deepEqual(
        calls.map((call) => (call.operation as { patch: unknown }).patch),
        [
            { joinPauseInvites: true },
            {
                altRequireAvatar: true,
                altMinAccountAgeHours: 48,
                altAction: "quarantine",
                altQuarantineSeconds: 1800,
            },
            {
                probationBlockLinks: false,
                probationMinutes: 60,
                probationAction: "timeout",
                probationDurationSeconds: 900,
                probationExemptRoleIds: ["55"],
            },
            { altGuardEnabled: true },
            { probationEnabled: true },
        ],
    )
})

test("Greeting channel edits preserve the frozen template revision instead of replacing it with the latest", async () => {
    const route = {
        revision: 2,
        enabled: true,
        timing: "join" as const,
        channelId: "123",
        templateName: "welcome",
        templateRevision: 2,
    }
    const { ui, calls } = setup(GreetingSettings, "greetings", {
        settings: { claimsPerMinute: 10, retentionDays: 180, routes: { welcome: route, dm: route, goodbye: route } },
    })
    const form = section(ui, "Welcome in a channel")
    pick(form, "Channel", "calndr")
    await submit(form)
    assert.deepEqual(calls[0]?.operation, {
        type: "configure",
        route: "welcome",
        templateName: "welcome",
        expectedTemplateRevision: 2,
        channelId: "456",
        timing: "join",
    })
})
const cleanupPolicy = {
    channelId: "123",
    revision: 4,
    enabled: false,
    ageMs: 3600001,
    ownerId: "99",
    excludedAuthorIds: ["55"],
    excludedMessageIds: ["321"],
    nextCheckAt: 1,
}
const cleanupChannel = async (policy: typeof cleanupPolicy) => {
    const made = setup(CleanupSettings, "cleanup", {
        settings: { enabled: true, revision: 2, policies: 1, receipts: 0 },
        policies: [policy],
    })
    await openEditors(made.ui)
    return made
}
test("Cleaning a channel starts only after its confirmation, keeps the exact policy revision and stops in one press", async () => {
    const { ui, calls } = await cleanupChannel(cleanupPolicy)
    const start = section(ui, "Start cleaning #🌿 Welcome")
    await submit(start)
    assert.equal(calls.length, 0)
    await flip(start)
    assert.deepEqual(calls[0]?.operation, {
        type: "enable",
        channelId: "123",
        expectedRevision: 4,
        enabled: true,
        confirm: true,
    })
    cleanup()
    const running = await cleanupChannel({ ...cleanupPolicy, enabled: true })
    await clickOnce(section(running.ui, "Stop cleaning #🌿 Welcome"), "Stop cleaning")
    assert.deepEqual(running.calls[0]?.operation, {
        type: "enable",
        channelId: "123",
        expectedRevision: 4,
        enabled: false,
    })
})
test("A channel that is not cleaned leaves the list on the first click with the contract's confirmation, and a running one cannot", async () => {
    const { ui, calls } = await cleanupChannel(cleanupPolicy)
    await clickOnce(section(ui, "Remove #🌿 Welcome from the list"), "Remove from the list")
    assert.deepEqual(calls[0]?.operation, {
        type: "policy-delete",
        channelId: "123",
        expectedRevision: 4,
        confirm: true,
    })
    cleanup()
    const running = await cleanupChannel({ ...cleanupPolicy, enabled: true })
    assert.equal(running.ui.queryByRole("button", { name: "Remove from the list", hidden: true }) === null, true)
})
test("Cleanup exceptions take pasted ID lists in one job, and an entry that is no ID is refused with the reason", async () => {
    const { ui, calls } = await cleanupChannel(cleanupPolicy)
    const form = section(ui, "Exceptions in #🌿 Welcome")
    // More than the old 50 people, apart, split by commas or one per line, with one repeated
    const people = Array.from({ length: 60 }, (_, index) => String(1000 + index))
    fireEvent.change(form.getByLabelText("Never delete from these people"), {
        target: { value: `55 ${people.slice(0, 30).join(" ")}\n${people.slice(30).join(", ")}\n55` },
    })
    const messages = form.getByLabelText(/^Never delete these messages/) as HTMLTextAreaElement
    fireEvent.change(messages, { target: { value: "777 888,nope" } })
    assert.equal(messages.validity.valid, false)
    await submit(form)
    assert.match(form.getByRole("alert").textContent!, /Enter a valid message ID/)
    assert.equal(calls.length, 0)
    fireEvent.change(messages, { target: { value: "777 888" } })
    await submit(form)
    assert.deepEqual(calls[0]?.operation, {
        type: "exclusions",
        channelId: "123",
        expectedRevision: 4,
        excludedAuthorIds: ["55", ...people],
        excludedMessageIds: ["777", "888"],
    })
    // An emptied box clears its list and leaves the other alone
    cleanup()
    const fresh = await cleanupChannel({ ...cleanupPolicy, excludedAuthorIds: people })
    const cleared = section(fresh.ui, "Exceptions in #🌿 Welcome")
    fireEvent.change(cleared.getByLabelText("Never delete from these people"), { target: { value: "" } })
    await submit(cleared)
    assert.deepEqual(fresh.calls[0]?.operation, {
        type: "exclusions",
        channelId: "123",
        expectedRevision: 4,
        excludedAuthorIds: [],
        excludedMessageIds: ["321"],
    })
})
test("A saved age keeps its exact milliseconds when only the admin changes, and an age outside the limits is refused", async () => {
    const { ui, calls } = await cleanupChannel(cleanupPolicy)
    const form = section(ui, "How old in #🌿 Welcome")
    assert.equal((form.getByLabelText("Delete messages older than: Amount") as HTMLInputElement).value, "3600001")
    set(form, "Delete messages older than", "86400000")
    setLength(form, "Delete messages older than", "366", "days")
    await submit(form)
    assert.equal(calls.length, 0)
    cleanup()
    const again = await cleanupChannel(cleanupPolicy)
    const owner = section(again.ui, "How old in #🌿 Welcome")
    fireEvent.change(owner.getByLabelText(/^Responsible admin/), { target: { value: "999" } })
    await submit(owner)
    assert.deepEqual(again.calls[0]?.operation, {
        type: "configure",
        channelId: "123",
        expectedRevision: 4,
        ageMs: 3600001,
        ownerId: "999",
    })
})
test("A new cleanup channel is added switched off, for the server owner unless another admin is named", async () => {
    const { ui, calls } = setup(CleanupSettings, "cleanup", {
        settings: { enabled: false, revision: 1, policies: 0, receipts: 0 },
        policies: [],
    })
    const form = section(ui, "Clean up a channel")
    pick(form, "Channel", "welcome")
    set(form, "Delete messages older than", "604800000")
    await submit(form)
    assert.deepEqual(calls[0]?.operation, {
        type: "configure",
        channelId: "123",
        expectedRevision: 0,
        ageMs: 604800000,
        ownerId: "99",
    })
})
test("Automod rules and watchlist entries are removed on the first click", async () => {
    const rule = {
        name: "links",
        type: "domains" as const,
        enabled: true,
        priority: 0,
        action: "delete" as const,
        threshold: 1,
        windowSeconds: 10,
        durationSeconds: 60,
        patterns: ["example.com"],
        domainMode: "block" as const,
        channelIds: [],
        exemptChannelIds: [],
        exemptRoleIds: [],
    }
    const { ui, calls } = setup(SafetySettings, "moderation", {
        ...moderation,
        rules: [rule],
        watchlist: [{ userId: "555", reason: "Old reason", createdAt: 1 }],
    })
    await openEditors(ui)
    // The watched person's row mounts inside the opened watchlist
    await openEditors(ui)
    await clickOnce(section(ui, "Delete filter: links"), "Delete filter")
    await clickOnce(section(ui, "Stop watching: 555"), "Remove from the list")
    assert.deepEqual(
        calls.map((call) => call.operation),
        [
            { type: "rule-delete", name: "links" },
            { type: "watchlist-remove", userId: "555" },
        ],
    )
})
test("A greeting route is cleared on the first click", async () => {
    const route = {
        revision: 2,
        enabled: true,
        timing: "join" as const,
        channelId: "123",
        templateName: "welcome",
        templateRevision: 2,
    }
    const { ui, calls } = setup(GreetingSettings, "greetings", {
        settings: { claimsPerMinute: 10, retentionDays: 180, routes: { welcome: route, dm: route, goodbye: route } },
    })
    await clickOnce(section(ui, "Clear: Goodbye"), "Clear the goodbye")
    assert.deepEqual(calls[0]?.operation, { type: "clear", route: "goodbye" })
})

test("A greeting that was never set up turns on in one save, and one that misses a channel says so", async () => {
    const empty = { revision: 0, enabled: false, timing: "join" as const }
    const withText = { ...empty, templateName: "welcome", templateRevision: 1, content: { content: "Hello" } }
    const { ui, calls } = setup(GreetingSettings, "greetings", {
        settings: {
            claimsPerMinute: 10,
            retentionDays: 180,
            routes: { welcome: empty, dm: withText, goodbye: withText },
        },
    })
    // Switching it on writes a text to start from and picks the channel whose name fits
    const welcome = section(ui, "Welcome in a channel")
    assert.ok(welcome.queryByRole("textbox", { name: "Message text" }) === null)
    fireEvent.click(welcome.getByLabelText("Welcome in a channel"))
    const text = (welcome.getByRole("textbox", { name: "Message text" }) as HTMLTextAreaElement).value
    assert.match(text, /\{user\.mention\}/)
    await submit(welcome)
    assert.deepEqual(calls[0]?.operation, { type: "set", route: "welcome", text, channelId: "123", timing: "join" })
    // A direct message needs no channel, so its switch is all that is sent
    const dm = section(ui, "Welcome by direct message")
    fireEvent.click(dm.getByLabelText("Welcome by direct message"))
    await submit(dm)
    assert.deepEqual(calls[1]?.operation, { type: "module", route: "dm", enabled: true })
    const goodbye = section(ui, "Goodbye")
    fireEvent.click(goodbye.getByLabelText("Goodbye"))
    await submit(goodbye)
    assert.equal(calls.length, 2)
    assert.ok(goodbye.getAllByRole("alert").some((alert) => alert.textContent?.includes("Choose a channel")))
})
