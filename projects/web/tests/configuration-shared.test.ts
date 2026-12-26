import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement, useState } from "react"
import { getFunctionName } from "convex/server"
import type { ConvexReactClient } from "convex/react"
import type { DashboardConfigurationSnapshot } from "@neonflux/backend/dashboard-contracts"
import { PAGE_WINDOW, useConfigurationState } from "../src/configuration-live.ts"
import { GeneralSection } from "../src/general-settings.tsx"
import { ResponseSettings } from "../src/response-settings.tsx"
import { SavedPicker } from "../src/form-parts.tsx"
import { ConfigurationSection, prefetchForm, preloadForms, useTemplateOptions } from "../src/configuration-section.tsx"
import { DraftScopeProvider, hasRowDraft } from "../src/drafts.ts"
import { clearLiveQueryCache } from "../src/live-query.ts"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
const { render, fireEvent, cleanup, act, within } = await import("@testing-library/react")
afterEach(() => {
    cleanup()
    dom.window.sessionStorage.clear()
})
await preloadForms()
const scope = { userId: "1", serverId: "2", section: "custom" }
const sectionProps = {
    sessionToken: "synthetic-session",
    serverId: "2",
    section: "custom" as const,
    connected: true,
    catalogLoading: false,
    catalogError: false,
}

function page(
    name: string,
    revision: number,
    next?: string,
    text = "Synthetic reply",
): Extract<DashboardConfigurationSnapshot, { family: "responses" }> {
    return {
        family: "responses",
        serverId: "2",
        configRevision: revision,
        data: {
            settings: { customEnabled: true, autoEnabled: true },
            definitions: [
                {
                    name,
                    kind: "custom",
                    reply: { type: "text", text },
                    channelIds: [],
                    roleIds: [],
                    cooldownSeconds: 0,
                    priority: 0,
                    enabled: true,
                    createdAt: 1,
                    updatedAt: 1,
                },
            ],
        },
        jobs: [],
        ...(next ? { nextCursors: { definitions: next } } : {}),
    }
}
// A definition edited elsewhere conflicts with its own form's draft. The create form edits no stored definition, so the same save leaves it alone
test("Loading more live definitions keeps drafts and shows drift only once loaded pages agree, and only on the changed definition", async () => {
    const first = { value: page("first", 1, "next") },
        second: { value?: DashboardConfigurationSnapshot } = {}
    const listeners = new Map<string, () => void>()
    const client = {
        watchQuery: (_: unknown, args: { cursors?: { definitions?: string } }) => {
            const key = args.cursors?.definitions ?? "",
                slot = key ? second : first
            return {
                localQueryResult: () => slot.value,
                onUpdate: (listener: () => void) => {
                    listeners.set(key, listener)
                    return () => {
                        if (listeners.get(key) === listener) listeners.delete(key)
                    }
                },
            }
        },
    } as unknown as ConvexReactClient
    function Harness() {
        const state = useConfigurationState(client, "synthetic-session", "2", "responses")
        return state.remote?.family === "responses"
            ? createElement(ResponseSettings, {
                  remote: state.remote,
                  connected: !state.error && !state.loadingPage,
                  queue: async () => ({ queued: false, conflict: true, revision: 3 }),
                  loadPage: state.loadPage,
                  loadingPage: state.loadingPage,
                  kind: "custom",
              })
            : createElement("p", null, "Loading")
    }
    const ui = render(createElement(Harness)),
        form = region(ui, "Create custom command")
    openItems(ui)
    fireEvent.change(form.getByRole("textbox", { name: "Command" }), { target: { value: "keep_draft" } })
    fireEvent.change(form.getByRole("textbox", { name: "Message text" }), { target: { value: "Keep this draft" } })
    const existing = within(ui.getByRole("region", { name: "Response: first", hidden: true }))
    fireEvent.change(existing.getByRole("textbox", { name: "Message text", hidden: true }), {
        target: { value: "My edited reply" },
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Load more definitions" }))
    })
    assert.equal((form.getByRole("textbox", { name: "Command" }) as HTMLInputElement).value, "keep_draft")
    assert.equal(form.getByRole("button", { name: "Create command" }).hasAttribute("disabled"), true)
    await act(async () => {
        first.value = page("first", 2, "next", "Reply changed elsewhere")
        listeners.get("")!()
    })
    assert.ok(!ui.queryByText("Changed elsewhere"), "drift waits until every loaded page has the same revision")
    await act(async () => {
        second.value = page("second", 2)
        listeners.get("next")!()
    })
    assert.ok(ui.getByText("!second", { selector: ".item-text" }))
    assert.ok(existing.getByText("Changed elsewhere"))
    assert.equal(
        (existing.getByRole("textbox", { name: "Message text", hidden: true }) as HTMLTextAreaElement).value,
        "My edited reply",
    )
    assert.ok(!form.queryByText("Changed elsewhere"), "the create form edits no stored definition")
    assert.equal((form.getByRole("textbox", { name: "Message text" }) as HTMLTextAreaElement).value, "Keep this draft")
    assert.equal(form.getByRole("button", { name: "Create command" }).hasAttribute("disabled"), false)
})

test("Template choices keep loading page by page past five hundred, and unused pages unsubscribe", async () => {
    const total = 650,
        listeners = new Map<string, () => void>()
    const client = {
        watchQuery: (_: unknown, args: { cursor: string | null }) => {
            const start = args.cursor ? Number(args.cursor) : 0,
                end = Math.min(total, start + 100)
            return {
                localQueryResult: () => ({
                    serverId: "2",
                    templates: Array.from({ length: end - start }, (_, index) => ({
                        kind: "template" as const,
                        name: `t${start + index}`,
                        revision: 1,
                    })),
                    cursor: end < total ? String(end) : null,
                }),
                onUpdate: (listener: () => void) => {
                    listeners.set(args.cursor ?? "", listener)
                    return () => {
                        listeners.delete(args.cursor ?? "")
                    }
                },
            }
        },
    } as unknown as ConvexReactClient
    function Harness() {
        const options = useTemplateOptions(client, "synthetic-session", "2", true)
        return createElement(
            "div",
            null,
            createElement("p", null, `${options.templates?.length ?? 0} choices`),
            options.more
                ? createElement("button", { type: "button", onClick: options.loadMore }, "Load more templates")
                : null,
        )
    }
    const ui = render(createElement(Harness))
    assert.ok(ui.getByText("100 choices"))
    for (let page = 1; page < 7; page++)
        await act(async () => {
            fireEvent.click(ui.getByRole("button", { name: "Load more templates" }))
        })
    assert.ok(ui.getByText("650 choices"))
    assert.ok(ui.queryByRole("button", { name: "Load more templates" }) === null)
    assert.equal(listeners.size, 7)
    ui.unmount()
    assert.equal(listeners.size, 0)
})
test("Template picker keeps an older frozen binding until the user explicitly chooses the current revision", () => {
    let latest = ""
    const template = {
        kind: "template" as const,
        name: "welcome",
        revision: 5,
        content: { content: "New version" },
        canonicalContent: { content: "New version" },
        createdAt: 1,
        updatedAt: 2,
    }
    function Harness() {
        const [value, setValue] = useState('{"kind":"template","name":"welcome","revision":2}')
        latest = value
        return createElement(SavedPicker, {
            label: "Welcome template",
            value,
            onChange: setValue,
            section: { templates: [template] },
        })
    }
    const ui = render(createElement(Harness))
    assert.equal((ui.getByRole("combobox") as HTMLInputElement).value, "welcome")
    assert.equal(JSON.parse(latest).revision, 2)
    fireEvent.click(ui.getByRole("button", { name: "Use the new text" }))
    assert.equal(JSON.parse(latest).revision, 5)
})

test("One press moves a frozen saved message to its newest version", () => {
    const template = {
        kind: "template" as const,
        name: "welcome",
        revision: 5,
        content: { content: "New version" },
        canonicalContent: { content: "New version" },
        createdAt: 1,
        updatedAt: 2,
    }
    let latest = ""
    const ui = render(
        createElement(SavedPicker, {
            label: "Welcome template",
            value: '{"kind":"template","name":"welcome","revision":2}',
            onChange: (value: string) => {
                latest = value
            },
            section: { templates: [template] },
        }),
    )
    fireEvent.click(ui.getByRole("button", { name: "Use the new text" }))
    assert.equal(JSON.parse(latest).revision, 5)
})

test("A picker that follows its saved message shows it once and offers no newer version to choose", () => {
    const template = {
        kind: "template" as const,
        name: "welcome",
        revision: 5,
        content: { content: "New version" },
        canonicalContent: { content: "New version" },
        createdAt: 1,
        updatedAt: 2,
    }
    const ui = render(
        createElement(SavedPicker, {
            label: "Welcome template",
            value: '{"kind":"template","name":"welcome","revision":2}',
            onChange: () => {},
            section: { templates: [template] },
            follows: true,
        }),
    )
    const box = ui.getByRole("combobox") as HTMLInputElement
    assert.equal(box.value, "welcome")
    assert.ok(ui.queryByText(/was changed since/) === null)
    fireEvent.click(box)
    assert.equal(ui.getAllByRole("option").length, 1)
})

test("A live deletion retains the existing edited definition while blocking its mutations until explicit dismissal", async () => {
    let current = page("first", 1),
        listener: (() => void) | undefined
    const client = {
        watchQuery: () => ({
            localQueryResult: () => current,
            onUpdate: (next: () => void) => {
                listener = next
                return () => {
                    if (listener === next) listener = undefined
                }
            },
        }),
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(
            DraftScopeProvider,
            { value: scope },
            createElement(ConfigurationSection, { client, ...sectionProps }),
        ),
    )
    openItems(ui)
    const form = within(ui.getByRole("region", { name: "Response: first", hidden: true }))
    fireEvent.change(form.getByRole("textbox", { name: "Message text", hidden: true }), {
        target: { value: "Retain this unsaved reply" },
    })
    await act(async () => {
        current = {
            ...page("first", 2),
            data: { settings: { customEnabled: true, autoEnabled: true }, definitions: [] },
        }
        listener!()
    })
    assert.equal(
        (form.getByRole("textbox", { name: "Message text", hidden: true }) as HTMLTextAreaElement).value,
        "Retain this unsaved reply",
    )
    assert.equal(form.getByRole("button", { name: "Save changes", hidden: true }).hasAttribute("disabled"), true)
    assert.ok(ui.getByText("Some items are not on this page anymore. Your drafts stay below to copy"))
    const create = region(ui, "Create custom command")
    fireEvent.change(create.getByRole("textbox", { name: "Command" }), { target: { value: "new_definition" } })
    fireEvent.change(create.getByRole("textbox", { name: "Message text" }), {
        target: { value: "An independent current draft" },
    })
    assert.equal(create.getByRole("button", { name: "Create command" }).hasAttribute("disabled"), false)
    assert.equal(hasRowDraft(scope, "custom:first"), true)
    fireEvent.click(ui.getByRole("button", { name: "Dismiss" }))
    assert.ok(ui.queryByRole("region", { name: "Response: first", hidden: true }) === null)
    assert.equal(hasRowDraft(scope, "custom:first"), false, "the dismissed definition's draft is gone")
    assert.equal((create.getByRole("textbox", { name: "Command" }) as HTMLInputElement).value, "new_definition")
})

test("Loaded later pages stay within a bounded live window that moves on without reporting dropped pages as removed", async () => {
    const names = ["p0", "p1", "p2", "p3", "p4", "p5", "p6"],
        listeners = new Map<string, () => void>()
    const client = {
        watchQuery: (_: unknown, args: { cursors?: { definitions?: string } }) => {
            const key = args.cursors?.definitions ?? "",
                index = key ? Number(key.slice(5)) : 0
            return {
                localQueryResult: () =>
                    page(names[index]!, 1, index + 1 < names.length ? `after${index + 1}` : undefined),
                onUpdate: (listener: () => void) => {
                    listeners.set(key, listener)
                    return () => {
                        if (listeners.get(key) === listener) listeners.delete(key)
                    }
                },
            }
        },
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(ConfigurationSection, {
            client,
            sessionToken: "synthetic-session",
            serverId: "2",
            section: "custom",
            connected: true,
            catalogLoading: false,
            catalogError: false,
        }),
    )
    for (let index = 0; index <= PAGE_WINDOW; index++)
        await act(async () => {
            fireEvent.click(ui.getByRole("button", { name: "Load more definitions" }))
        })
    assert.equal(listeners.size, 1 + PAGE_WINDOW)
    assert.ok(ui.queryByText("!p1", { selector: ".item-text" }) === null)
    assert.ok(ui.getByText("!p0", { selector: ".item-text" }))
    assert.ok(ui.getByText(`!p${PAGE_WINDOW + 1}`, { selector: ".item-text" }))
    assert.ok(ui.queryByText(/Some items are not on this page anymore/) === null)
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Show definitions from the start" }))
    })
    assert.equal(listeners.size, 1)
    assert.ok(ui.queryByText(/Showing the latest \d+ pages of definitions/) === null)
})
test("Sorted insertion rebases loaded page cursors and retains a pushed-out draft until its new page is loaded", async () => {
    const many = (names: string[], revision: number, next?: string) => ({
        ...page(names[0]!, revision, next),
        data: {
            settings: { customEnabled: true, autoEnabled: true },
            definitions: names.map((name) => page(name, revision).data.definitions[0]!),
        },
    })
    const slots = new Map<string, DashboardConfigurationSnapshot>([
        ["", many(["alpha", "bravo"], 1, "after_bravo")],
        ["after_bravo", many(["charlie", "delta"], 1)],
    ])
    const listeners = new Map<string, () => void>(),
        requested: string[] = []
    const client = {
        watchQuery: (_: unknown, args: { cursors?: { definitions?: string } }) => {
            const key = args.cursors?.definitions ?? ""
            requested.push(key)
            return {
                localQueryResult: () => slots.get(key),
                onUpdate: (listener: () => void) => {
                    listeners.set(key, listener)
                    return () => {
                        if (listeners.get(key) === listener) listeners.delete(key)
                    }
                },
            }
        },
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(
            DraftScopeProvider,
            { value: scope },
            createElement(ConfigurationSection, { client, ...sectionProps }),
        ),
    )
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Load more definitions" }))
    })
    openItems(ui)
    const delta = within(ui.getByRole("region", { name: "Response: delta", hidden: true }))
    fireEvent.change(delta.getByRole("textbox", { name: "Message text", hidden: true }), {
        target: { value: "Keep the draft beyond the shifted boundary" },
    })
    await act(async () => {
        slots.set("", many(["aardvark", "alpha"], 2, "after_alpha"))
        listeners.get("")!()
    })
    assert.ok(requested.includes("after_alpha"))
    assert.equal(
        (delta.getByRole("textbox", { name: "Message text", hidden: true }) as HTMLTextAreaElement).value,
        "Keep the draft beyond the shifted boundary",
    )
    await act(async () => {
        slots.set("after_alpha", many(["bravo", "charlie"], 2, "after_charlie"))
        listeners.get("after_alpha")!()
    })
    assert.ok(ui.getByText("!bravo", { selector: ".item-text" }))
    assert.ok(ui.getByText("!charlie", { selector: ".item-text" }))
    assert.equal(delta.getByRole("button", { name: "Save changes", hidden: true }).hasAttribute("disabled"), true)
    assert.ok(ui.getByText(/Some items are not on this page anymore/))
    slots.set("after_charlie", many(["delta"], 2))
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Load more definitions" }))
    })
    assert.ok(ui.queryByText(/Some items are not on this page anymore/) === null)
    assert.equal(
        (delta.getByRole("textbox", { name: "Message text", hidden: true }) as HTMLTextAreaElement).value,
        "Keep the draft beyond the shifted boundary",
    )
    // delta only moved to a later page and its stored values did not change, so its draft continues on the newer revision without review
    assert.ok(!delta.queryByText("Changed elsewhere"), "a definition that only moved pages is no conflict")
    assert.equal(delta.getByRole("button", { name: "Save changes", hidden: true }).hasAttribute("disabled"), false)
})

test("A definition deleted elsewhere leaves the section at once unless one of its forms holds an unsaved edit", async () => {
    let current = page("first", 1),
        listener: (() => void) | undefined
    const client = {
        watchQuery: () => ({
            localQueryResult: () => current,
            onUpdate: (next: () => void) => {
                listener = next
                return () => {}
            },
        }),
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(
            DraftScopeProvider,
            { value: scope },
            createElement(ConfigurationSection, { client, ...sectionProps }),
        ),
    )
    openItems(ui)
    const remove = within(ui.getByRole("region", { name: "Delete response: first", hidden: true }))
    assert.equal(remove.queryAllByRole("checkbox", { hidden: true }).length, 0, "the removal asks for no tick")
    assert.equal(dom.window.sessionStorage.length, 0, "the removal stores no draft")
    await act(async () => {
        current = {
            ...page("first", 2),
            data: { settings: { customEnabled: true, autoEnabled: true }, definitions: [] },
        }
        listener!()
    })
    assert.ok(!ui.queryByText("!first", { selector: ".item-text" }), "the deleted definition is not listed")
    assert.ok(!ui.queryByRole("alert"), "no warning about unavailable definitions")
})

test("A definition deleted elsewhere leaves the section when its last unsaved edit ends", async () => {
    let current = page("first", 1),
        listener: (() => void) | undefined
    const client = {
        watchQuery: () => ({
            localQueryResult: () => current,
            onUpdate: (next: () => void) => {
                listener = next
                return () => {}
            },
        }),
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(
            DraftScopeProvider,
            { value: scope },
            createElement(ConfigurationSection, { client, ...sectionProps }),
        ),
    )
    openItems(ui)
    const reply = () =>
        within(ui.getByRole("region", { name: "Response: first", hidden: true })).getByRole("textbox", {
            name: "Message text",
            hidden: true,
        })
    fireEvent.change(reply(), { target: { value: "An unsaved edit" } })
    await act(async () => {
        current = {
            ...page("first", 2),
            data: { settings: { customEnabled: true, autoEnabled: true }, definitions: [] },
        }
        listener!()
    })
    assert.ok(ui.queryByText("!first", { selector: ".item-text" }), "the edited definition stays")
    fireEvent.change(reply(), { target: { value: "Synthetic reply" } })
    assert.equal(dom.window.sessionStorage.length, 0)
    assert.ok(!ui.queryByText("!first", { selector: ".item-text" }), "the definition leaves with its last edit")
    assert.ok(!ui.queryByRole("alert"), "no warning is left")
})

test("Lists that are not paged keep an item removed elsewhere while one of its forms holds an unsaved edit", async () => {
    const menus = (names: string[]) =>
        ({
            family: "rolepicker",
            serverId: "2",
            configRevision: names.length ? 1 : 2,
            jobs: [],
            data: {
                settings: { enabled: true, menus: names.map((name) => ({ name, mode: "multi", roleIds: [] })) },
                access: { allowRoleIds: [], blockRoleIds: [], allowUserIds: [], blockUserIds: [] },
            },
        }) as DashboardConfigurationSnapshot
    const stickies = (channelIds: string[]) =>
        ({
            family: "sticky",
            serverId: "2",
            configRevision: channelIds.length ? 1 : 2,
            jobs: [],
            data: {
                stickies: channelIds.map((channelId) => ({
                    channelId,
                    content: "Read the rules",
                    intervalSeconds: 30,
                    messageId: null,
                    revision: 1,
                    updatedAt: 1,
                })),
            },
        }) as DashboardConfigurationSnapshot
    for (const { section, first, emptied, item, form, field } of [
        {
            section: "rolepicker" as const,
            first: menus(["games", "colors"]),
            emptied: menus([]),
            item: "Games",
            form: "Menu Games",
            field: /^Description/,
        },
        {
            section: "sticky" as const,
            first: stickies(["50", "51"]),
            emptied: stickies([]),
            item: "Channel 50",
            form: "Sticky in Channel 50",
            field: "Sticky text",
        },
    ]) {
        let current = first,
            listener: (() => void) | undefined
        const client = {
            watchQuery: () => ({
                localQueryResult: () => current,
                onUpdate: (next: () => void) => {
                    listener = next
                    return () => {}
                },
            }),
        } as unknown as ConvexReactClient
        const ui = render(
            createElement(
                DraftScopeProvider,
                { value: { ...scope, section } },
                createElement(ConfigurationSection, { client, ...sectionProps, section }),
            ),
        )
        openItem(ui, item)
        const region = () => ui.queryByRole("region", { name: form, hidden: true })
        fireEvent.change(within(region()!).getByLabelText(field), { target: { value: "An unsaved edit" } })
        await act(async () => {
            current = emptied
            listener!()
        })
        assert.ok(region(), `${section}: the edited item stays`)
        assert.equal((within(region()!).getByLabelText(field) as HTMLInputElement).value, "An unsaved edit")
        assert.equal(
            within(region()!)
                .getAllByRole("button", { hidden: true })
                .find((button) => button.getAttribute("type") === "submit")!
                .hasAttribute("disabled"),
            true,
            `${section}: saves are off`,
        )
        assert.ok(ui.getByRole("alert").textContent?.includes("Items were removed."))
        fireEvent.click(ui.getByRole("button", { name: "Dismiss" }))
        assert.ok(region() === null, `${section}: dismissing removes the item`)
        cleanup()
        dom.window.sessionStorage.clear()
    }
})

// Drives a section through the live client, records what reaches the queue, and keeps the first item removed elsewhere through an
// unsaved edit made by edit
async function keepRemoved(
    section: "rolepicker" | "sticky" | "helpdesk" | "temproles" | "voice" | "youtube",
    data: (removed: boolean) => unknown,
    edit: (ui: ReturnType<typeof render>) => void,
) {
    const snapshot = (removed: boolean) =>
        ({
            family: section,
            serverId: "2",
            configRevision: removed ? 2 : 1,
            jobs: [],
            data: data(removed),
        }) as DashboardConfigurationSnapshot
    let current = snapshot(false),
        listener: (() => void) | undefined
    const queued: unknown[] = []
    const client = {
        watchQuery: () => ({
            localQueryResult: () => current,
            onUpdate: (next: () => void) => {
                listener = next
                return () => {}
            },
        }),
        action: async (_: unknown, args: { operation: unknown }) => {
            queued.push(args.operation)
            return { queued: true, conflict: false, revision: 2, jobId: "job1" }
        },
    } as unknown as ConvexReactClient
    const catalog = {
        serverId: "2",
        roles: [{ id: "41", name: "Event winner", position: 2 }],
        channels: ["50", "51", "52", "53", "54"].map((id) => ({ id, name: `room-${id}`, type: 0 })),
    }
    const ui = render(
        createElement(
            DraftScopeProvider,
            { value: { ...scope, section } },
            createElement(ConfigurationSection, { client, ...sectionProps, section, catalog } as Parameters<
                typeof ConfigurationSection
            >[0]),
        ),
    )
    edit(ui)
    await act(async () => {
        current = snapshot(true)
        listener!()
    })
    assert.ok(ui.getByRole("alert").textContent?.includes("Items were removed."), `${section}: the edited item stays`)
    return { ui, queued }
}
const region = (ui: ReturnType<typeof render>, name: string) => within(ui.getByRole("region", { name, hidden: true }))
/** Items mount their forms once they open */
function openItems(ui: ReturnType<typeof render>) {
    for (let round = 0; round < 2; round++)
        for (const details of ui.container.querySelectorAll<HTMLDetailsElement>("details:not([open])"))
            act(() => {
                details.open = true
                fireEvent(details, new window.Event("toggle"))
            })
}
/** Opens one item of a list by its name, which mounts its forms */
function openItem(ui: ReturnType<typeof render>, name: string) {
    const item = [...ui.container.querySelectorAll<HTMLDetailsElement>("details.item")].find((details) =>
        details.querySelector("summary")?.textContent?.includes(name),
    )!
    act(() => {
        item.open = true
        fireEvent(item, new window.Event("toggle"))
    })
}
async function submitForm(form: ReturnType<typeof within>) {
    await act(async () => {
        fireEvent.submit(
            form
                .getAllByRole("button", { hidden: true })
                .find((button: HTMLElement) => button.getAttribute("type") === "submit")!
                .closest("form")!,
        )
    })
}
const pick = (form: ReturnType<typeof within>, label: string, text: string) => {
    const picker = form.getByRole("combobox", { name: label, hidden: true })
    fireEvent.change(picker, { target: { value: text } })
    fireEvent.keyDown(picker, { key: "Enter" })
}
const savesOff = (form: ReturnType<typeof within>) =>
    form
        .getAllByRole("button", { hidden: true })
        .find((button: HTMLElement) => button.getAttribute("type") === "submit")!
        .hasAttribute("disabled")

// The lists start at their limits. Removing the first item elsewhere while its form holds a draft frees a place, and its own
// identity can be added again, while the kept draft stays unsaved
test("An item kept for its draft counts toward no list limit or duplicate check", async () => {
    const at = (removed: boolean, ids: string[]) => (removed ? ids.slice(1) : ids)
    {
        const names = ["games", ...Array.from({ length: 99 }, (_, i) => `menu-${i}`)]
        const { ui, queued } = await keepRemoved(
            "rolepicker",
            (removed) => ({
                settings: {
                    enabled: true,
                    menus: at(removed, names).map((name) => ({ name, mode: "multi", roleIds: [] })),
                },
                access: { allowRoleIds: [], blockRoleIds: [], allowUserIds: [], blockUserIds: [] },
            }),
            (ui) => {
                openItem(ui, "Games")
                fireEvent.change(region(ui, "Menu Games").getByLabelText(/^Description/), {
                    target: { value: "An unsaved edit" },
                })
            },
        )
        // 99 are left, so the hundredth still fits
        const add = region(ui, "Add menu")
        fireEvent.change(add.getByLabelText("Name"), { target: { value: "games" } })
        await submitForm(add)
        assert.deepEqual(queued, [{ type: "menu-set", name: "games", title: "games", mode: "multi", roleIds: [] }])
        assert.ok(savesOff(region(ui, "Menu Games")), "rolepicker: the kept draft stays unsaved")
        cleanup()
        dom.window.sessionStorage.clear()
    }
    {
        const channels = ["50", "51", "52", "53", "54"]
        const { ui, queued } = await keepRemoved(
            "sticky",
            (removed) => ({
                stickies: at(removed, channels).map((channelId) => ({
                    channelId,
                    content: "Read the rules",
                    intervalSeconds: 30,
                    messageId: null,
                    revision: 1,
                    updatedAt: 1,
                })),
            }),
            (ui) => {
                openItems(ui)
                fireEvent.change(region(ui, "Sticky in room-50").getByLabelText("Sticky text"), {
                    target: { value: "An unsaved edit" },
                })
            },
        )
        // Four are left, so the fifth still fits
        openItems(ui)
        const add = region(ui, "Add sticky message")
        pick(add, "Channel", "room-50")
        fireEvent.change(add.getByLabelText("Sticky text"), { target: { value: "Post links in #links" } })
        await submitForm(add)
        assert.deepEqual(queued, [
            { type: "set", channelId: "50", content: "Post links in #links", intervalSeconds: 30 },
        ])
        assert.ok(savesOff(region(ui, "Sticky in room-50")), "sticky: the kept draft stays unsaved")
        cleanup()
        dom.window.sessionStorage.clear()
    }
    {
        const names = ["logs", ...Array.from({ length: 49 }, (_, i) => `answer-${i}`)]
        const { ui, queued } = await keepRemoved(
            "helpdesk",
            (removed) => ({
                settings: {
                    forumIds: [],
                    greeting: null,
                    solvedTag: "Solved",
                    nudgeHours: null,
                    guardChannelId: null,
                    autoArchive: false,
                    revision: 1,
                },
                answers: at(removed, names).map((name) => ({
                    name,
                    title: "Send your logs",
                    content: "Open settings",
                    updatedAt: 1,
                })),
            }),
            (ui) => {
                openItems(ui)
                fireEvent.change(region(ui, "Answer logs").getByLabelText("Title"), {
                    target: { value: "An unsaved edit" },
                })
            },
        )
        openItems(ui)
        const add = region(ui, "Add saved answer")
        fireEvent.change(add.getByRole("textbox", { name: "Command", hidden: true }), { target: { value: "logs" } })
        fireEvent.change(add.getByLabelText("Title"), { target: { value: "Crash" } })
        fireEvent.change(add.getByLabelText("Answer text"), { target: { value: "Reinstall" } })
        await submitForm(add)
        assert.deepEqual(queued, [{ type: "answer-set", name: "logs", title: "Crash", content: "Reinstall" }])
        assert.ok(savesOff(region(ui, "Answer logs")), "helpdesk: the kept draft stays unsaved")
        cleanup()
        dom.window.sessionStorage.clear()
    }
    {
        const ids = ["41", ...Array.from({ length: 999 }, (_, i) => String(1000 + i))]
        const { ui, queued } = await keepRemoved(
            "temproles",
            (removed) => ({
                settings: { roles: at(removed, ids).map((roleId) => ({ roleId, defaultSeconds: 3600 })) },
                grants: [],
                more: false,
            }),
            (ui) => {
                assert.equal(ui.queryByRole("region", { name: "Usual length of a role", hidden: true }), null)
                openItem(ui, "Event winner")
                fireEvent.change(region(ui, "Lengths of Event winner").getByLabelText("Usually lasts"), {
                    target: { value: "2h" },
                })
            },
        )
        // 999 are left, so the thousandth still fits
        const add = region(ui, "Usual length of a role")
        pick(add, "Role", "Event winner")
        fireEvent.change(add.getByLabelText("Usually lasts"), { target: { value: "3h" } })
        await submitForm(add)
        assert.deepEqual(queued, [{ type: "role", roleId: "41", defaultSeconds: 10800, maxSeconds: null }])
        assert.ok(savesOff(region(ui, "Lengths of Event winner")), "temproles: the kept draft stays unsaved")
        cleanup()
        dom.window.sessionStorage.clear()
    }
    {
        const channels = Array.from({ length: 10 }, (_, i) => String(60 + i))
        const { ui, queued } = await keepRemoved(
            "voice",
            (removed) => ({
                generators: at(removed, channels).map((channelId) => ({
                    channelId,
                    categoryId: null,
                    template: "{owner}'s room",
                    userLimit: null,
                    region: null,
                    revision: 1,
                    createdAt: 1,
                    updatedAt: 1,
                })),
                rooms: 0,
            }),
            (ui) => {
                const item = ui.container.querySelector("details.item") as HTMLDetailsElement
                act(() => {
                    item.open = true
                    fireEvent(item, new window.Event("toggle"))
                })
                fireEvent.change(region(ui, "Rooms of 60").getByLabelText("Channel people join"), {
                    target: { value: "An unsaved edit" },
                })
            },
        )
        // Nine are left, so the tenth still fits
        await submitForm(region(ui, "Add voice rooms"))
        assert.deepEqual(queued, [
            {
                type: "generator-add",
                channelName: "Join to create",
                categoryId: null,
                template: "{owner}'s room",
                userLimit: null,
                region: null,
                panel: true,
            },
        ])
        cleanup()
        dom.window.sessionStorage.clear()
    }
    {
        const ids = Array.from({ length: 10 }, (_, i) => `UC${"a".repeat(21)}${i}`)
        const { ui, queued } = await keepRemoved(
            "youtube",
            (removed) => ({
                configured: true,
                subscriptions: at(removed, ids).map((youtubeChannelId) => ({
                    youtubeChannelId,
                    channelId: "50",
                    enabled: true,
                    createdAt: 1,
                    status: {},
                })),
            }),
            (ui) => {
                openItems(ui)
                pick(region(ui, `Alert channel for ${ids[0]}`), "Post in", "room-52")
            },
        )
        openItems(ui)
        const add = region(ui, "Follow a YouTube channel")
        fireEvent.change(add.getByLabelText("YouTube channel ID"), { target: { value: ids[0] } })
        pick(add, "Post in", "room-51")
        await submitForm(add)
        assert.deepEqual(queued, [{ type: "add", youtubeChannelId: ids[0], channelId: "51" }])
        assert.ok(savesOff(region(ui, `Alert channel for ${ids[0]}`)), "youtube: the kept draft stays unsaved")
    }
})

test("A saved message is sent from its own entry, in the version that is live, and never while it has unsaved edits", async () => {
    let drafts = [
        {
            kind: "draft" as const,
            name: "news",
            revision: 1,
            content: { content: "First" },
            canonicalContent: { content: "First" },
            createdAt: 1,
            updatedAt: 1,
        },
    ]
    const listeners = new Set<() => void>(),
        sent: unknown[] = []
    const client = {
        watchQuery: (ref: unknown) => ({
            localQueryResult: () =>
                getFunctionName(ref as never) === "dashboardViews:messages"
                    ? { jobs: [] }
                    : {
                          family: "publishing",
                          serverId: "2",
                          configRevision: 1,
                          jobs: [],
                          data: { settings: { enabled: true }, drafts },
                      },
            onUpdate: (listener: () => void) => {
                listeners.add(listener)
                return () => listeners.delete(listener)
            },
        }),
        action: async (_: unknown, args: { content: unknown }) => {
            sent.push(args.content)
            return { jobId: "job1" }
        },
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(
            DraftScopeProvider,
            { value: { ...scope, section: "publishing" } },
            createElement(ConfigurationSection, {
                client,
                ...sectionProps,
                section: "publishing",
                catalog: { serverId: "2", roles: [], channels: [{ id: "123", name: "news-room", type: 0 }] },
            }),
        ),
    )
    await act(async () => {})
    openItems(ui)
    const editor = region(ui, "Draft: news")
    const preview = () => within(editor.getByRole("region", { name: "Message preview", hidden: true }))
    assert.ok(preview().getByText("First"))
    await act(async () => {
        drafts = [
            { ...drafts[0]!, revision: 2, content: { content: "Second" }, canonicalContent: { content: "Second" } },
        ]
        listeners.forEach((listener) => listener())
    })
    assert.ok(preview().getByText("Second"))
    assert.ok(preview().queryByText("First") === null)
    const sender = region(ui, "Send news")
    pick(sender, "Send to channel", "news-room")
    fireEvent.change(editor.getByLabelText("Message text"), { target: { value: "Not saved yet" } })
    assert.ok(sender.getByText("Save your changes first, then send"))
    await submitForm(sender)
    assert.deepEqual(sent, [])
    fireEvent.change(editor.getByLabelText("Message text"), { target: { value: "Second" } })
    await submitForm(sender)
    assert.deepEqual(sent, [{ content: "Second" }])
})

test("useConfigurationState caches page-0 snapshots per client and session identity, survives token rotation, and clears with live cache", async () => {
    const tokenA1 = "sess-a.1.sig1"
    const tokenA2 = "sess-a.2.sig2"
    const tokenB = "sess-b.1.sig3"
    let serveLive = true
    const listeners = new Set<() => void>()
    const client = {
        watchQuery: () => ({
            localQueryResult: () => (serveLive ? page("cached_cmd", 3) : undefined),
            onUpdate: (listener: () => void) => {
                listeners.add(listener)
                return () => listeners.delete(listener)
            },
        }),
    } as unknown as ConvexReactClient

    function Probe({ sessionToken }: { sessionToken: string }) {
        const state = useConfigurationState(client, sessionToken, "2", "responses")
        return createElement(
            "div",
            null,
            state.remote?.family === "responses"
                ? `${state.remote.data.definitions[0]?.name ?? "none"}:${state.fresh ? "fresh" : "cached"}`
                : "loading",
        )
    }

    const first = render(createElement(Probe, { sessionToken: tokenA1 }))
    assert.equal(first.container.textContent, "cached_cmd:fresh")

    // Rotating the sessionToken window for the same sessionIdentity keeps remote intact without flashing loading
    serveLive = false
    first.rerender(createElement(Probe, { sessionToken: tokenA2 }))
    assert.equal(first.container.textContent, "cached_cmd:fresh")
    first.unmount()

    // Remounting with warm cache paints immediately before the live subscription resolves
    const warm = render(createElement(Probe, { sessionToken: tokenA2 }))
    assert.equal(warm.container.textContent, "cached_cmd:cached")

    // Switching to another account drops Account A's cached snapshot immediately
    warm.rerender(createElement(Probe, { sessionToken: tokenB }))
    assert.equal(warm.container.textContent, "loading")
    warm.unmount()

    // clearLiveQueryCache runs the registered configuration cache cleaner
    clearLiveQueryCache(client)
    const afterClear = render(createElement(Probe, { sessionToken: tokenA2 }))
    assert.equal(afterClear.container.textContent, "loading")
    afterClear.unmount()

    // prefetchForm safely accepts both section IDs and non-config IDs without throwing
    await prefetchForm("custom")
    await prefetchForm("responses")
    await prefetchForm("overview")
})

test("useConfigurationState tracks client identity so switching clients never serves a prior client's state", async () => {
    const token = "sess-client.1.sig"
    const clientA = {
        watchQuery: () => ({
            localQueryResult: () => page("from_client_a", 1),
            onUpdate: () => () => {},
        }),
    } as unknown as ConvexReactClient
    const clientB = {
        watchQuery: () => ({
            localQueryResult: () => undefined,
            onUpdate: () => () => {},
        }),
    } as unknown as ConvexReactClient

    function Probe({ client }: { client: ConvexReactClient }) {
        const state = useConfigurationState(client, token, "2", "responses")
        return createElement(
            "div",
            null,
            state.remote?.family === "responses"
                ? `${state.remote.data.definitions[0]?.name ?? "none"}:${state.fresh ? "fresh" : "cached"}`
                : `loading:${state.fresh ? "fresh" : "cached"}`,
        )
    }

    const ui = render(createElement(Probe, { client: clientA }))
    assert.equal(ui.container.textContent, "from_client_a:fresh")

    ui.rerender(createElement(Probe, { client: clientB }))
    assert.equal(ui.container.textContent, "loading:cached")
})

test("Revisiting a cached ConfigurationSection and NicknameSection locks forms with fresh=false until the live update arrives", async () => {
    const token = "sess-fresh.1.sig"
    let serveLive = true
    let responseSnapshot = page("cached_cmd", 1)
    let nicknameSnapshot: DashboardConfigurationSnapshot = {
        family: "nickname",
        serverId: "2",
        configRevision: 4,
        jobs: [],
        data: { settings: { nickname: "Neon", revision: 4, result: null } },
    }
    const listeners = new Set<() => void>()
    const client = {
        watchQuery: (ref: unknown, args: { family?: string }) => {
            const name = getFunctionName(ref as never)
            return {
                localQueryResult: () => {
                    if (name === "dashboardViews:general") {
                        return serveLive ? { serverId: "2", prefix: "!", replyStyle: "embed", revision: 1 } : undefined
                    }
                    if (!serveLive) return undefined
                    return args.family === "nickname" ? nicknameSnapshot : responseSnapshot
                },
                onUpdate: (listener: () => void) => {
                    listeners.add(listener)
                    return () => listeners.delete(listener)
                },
            }
        },
        action: async () => ({ queued: true, conflict: false, revision: 2, jobId: "job1" }),
    } as unknown as ConvexReactClient

    // Warm the cache for ConfigurationSection ("custom")
    const first = render(createElement(ConfigurationSection, { client, ...sectionProps, sessionToken: token }))
    const firstCreate = region(first, "Create custom command")
    assert.equal(firstCreate.getByRole("textbox", { name: "Command", hidden: true }).hasAttribute("disabled"), false)
    first.unmount()

    // Revisit while live query has not yet emitted: renders cached form as syncing/read-only
    serveLive = false
    const revisit = render(createElement(ConfigurationSection, { client, ...sectionProps, sessionToken: token }))
    const createRegion = region(revisit, "Create custom command")
    const createForm = revisit
        .getByRole("region", { name: "Create custom command", hidden: true })
        .querySelector("form")!
    assert.equal(createForm.getAttribute("data-syncing"), "true")
    assert.ok(createRegion.getByText("Syncing latest settings…"))
    assert.equal(createRegion.getByRole("textbox", { name: "Command", hidden: true }).hasAttribute("disabled"), true)
    assert.equal(
        createRegion.getByRole("button", { name: "Create command", hidden: true }).hasAttribute("disabled"),
        true,
    )

    // Once live update arrives, form unlocks cleanly
    await act(async () => {
        serveLive = true
        responseSnapshot = page("cached_cmd", 2)
        listeners.forEach((listener) => listener())
    })
    assert.equal(createForm.getAttribute("data-syncing"), null)
    assert.equal(createRegion.queryByText("Syncing latest settings…"), null)
    assert.equal(createRegion.getByRole("textbox", { name: "Command", hidden: true }).hasAttribute("disabled"), false)
    revisit.unmount()

    // Warm and revisit NicknameSection inside GeneralSection
    const generalFirst = render(
        createElement(GeneralSection, {
            section: "general",
            client,
            sessionToken: token,
            serverId: "2",
            userId: "1",
            connected: true,
            catalogLoading: false,
            catalogError: false,
            refreshCatalog: () => {},
            sectionHref: (id) => `/servers/2/${id}`,
            openSection: () => {},
        }),
    )
    assert.equal(generalFirst.getByRole("textbox", { name: "Nickname" }).hasAttribute("disabled"), false)
    generalFirst.unmount()

    serveLive = false
    const generalRevisit = render(
        createElement(GeneralSection, {
            section: "general",
            client,
            sessionToken: token,
            serverId: "2",
            userId: "1",
            connected: true,
            catalogLoading: false,
            catalogError: false,
            refreshCatalog: () => {},
            sectionHref: (id) => `/servers/2/${id}`,
            openSection: () => {},
        }),
    )
    const nickRegion = within(generalRevisit.getByRole("region", { name: "Bot nickname" }))
    const nickForm = generalRevisit.getByRole("region", { name: "Bot nickname" }).querySelector("form")!
    assert.equal(nickForm.getAttribute("data-syncing"), "true")
    assert.ok(nickRegion.getByText("Syncing latest settings…"))
    assert.equal(nickRegion.getByRole("textbox", { name: "Nickname" }).hasAttribute("disabled"), true)
    assert.equal(nickRegion.getByRole("button", { name: "Apply nickname" }).hasAttribute("disabled"), true)
    assert.equal(generalRevisit.getByRole("button", { name: "Use the bot's username" }).hasAttribute("disabled"), true)

    await act(async () => {
        serveLive = true
        nicknameSnapshot = {
            family: "nickname",
            serverId: "2",
            configRevision: 5,
            jobs: [],
            data: { settings: { nickname: "Neon", revision: 5, result: null } },
        }
        listeners.forEach((listener) => listener())
    })
    assert.equal(nickForm.getAttribute("data-syncing"), null)
    assert.equal(nickRegion.getByRole("textbox", { name: "Nickname" }).hasAttribute("disabled"), false)
    assert.equal(generalRevisit.getByRole("button", { name: "Use the bot's username" }).hasAttribute("disabled"), false)
})

test("A channel welcome returns from Publishing with its channel, timing and saved message, and one save sets it up before turning it on", async () => {
    const route = { enabled: false, timing: "join", revision: 1 }
    const template = {
        kind: "template",
        name: "hello",
        revision: 1,
        content: { content: "Welcome {user.name} in {channel.id}" },
    }
    let created = false,
        configured = false
    const calls: unknown[] = []
    const listeners = new Set<() => void>()
    function snapshot(family: string) {
        return {
            family,
            serverId: "2",
            configRevision: configured ? 3 : created ? 2 : 1,
            jobs:
                created && family === "publishing"
                    ? [{ id: "job1", state: "applied", operation: { type: "draft-create" } }]
                    : [],
            data:
                family === "publishing"
                    ? { settings: { enabled: false }, drafts: created ? [template] : [] }
                    : {
                          settings: {
                              claimsPerMinute: 10,
                              retentionDays: 30,
                              routes: {
                                  welcome: configured
                                      ? {
                                            ...route,
                                            templateName: "hello",
                                            templateRevision: 1,
                                            channelId: "123",
                                            timing: "verified",
                                            content: template.content,
                                        }
                                      : route,
                                  dm: route,
                                  goodbye: route,
                              },
                          },
                      },
        }
    }
    const client = {
        watchQuery: (ref: unknown, args: { family: string }) => ({
            localQueryResult: () =>
                getFunctionName(ref as never) === "dashboardViews:messages"
                    ? { jobs: [] }
                    : getFunctionName(ref as never) === "dashboardViews:roles"
                      ? { roles: { settings: { verificationEnabled: false }, panels: [] } }
                      : snapshot(args.family),
            onUpdate: (listener: () => void) => {
                listeners.add(listener)
                return () => listeners.delete(listener)
            },
        }),
        query: async (ref: unknown, args: { name: string; revision: number }) => {
            assert.equal(getFunctionName(ref as never), "dashboardViews:templatePreview")
            assert.equal(args.name, template.name)
            assert.equal(args.revision, template.revision)
            return template.content
        },
        action: async (_: unknown, args: { operation: unknown }) => {
            calls.push(args.operation)
            return calls.length === 1 ? { queued: true, jobId: "job1", revision: 1 } : { applied: true, revision: 3 }
        },
    } as unknown as ConvexReactClient
    function Journey() {
        const [section, go] = useState<"publishing" | "greetings">("greetings")
        return createElement(
            DraftScopeProvider,
            { value: { ...scope, section, serverName: "Station" } },
            createElement(ConfigurationSection, {
                ...sectionProps,
                client,
                section,
                key: section,
                catalog: { serverId: "2", roles: [], channels: [{ id: "123", name: "entrance", type: 0 }] },
                templates: [],
                openSection: (next) => {
                    if (next === "publishing" || next === "greetings") go(next)
                },
            }),
        )
    }
    const ui = render(createElement(Journey))
    const form = (name: string) => within(ui.getByRole("region", { name }))
    const welcome = form("Welcome in a channel")
    fireEvent.click(welcome.getByLabelText("Welcome in a channel"))
    fireEvent.click(welcome.getByRole("radio", { name: "After verification" }))
    fireEvent.click(welcome.getByRole("button", { name: "Write one", hidden: true }))
    const create = form("Create draft or template")
    assert.equal((create.getByLabelText("Type") as HTMLSelectElement).value, "template")
    fireEvent.change(create.getByLabelText("Name"), { target: { value: "hello" } })
    fireEvent.change(create.getByRole("textbox", { name: "Message text" }), {
        target: { value: template.content.content },
    })
    await act(async () => {
        fireEvent.click(create.getByRole("button", { name: "Create" }))
    })
    assert.equal(ui.queryByRole("button", { name: /Use hello/ }), null)
    await act(async () => {
        created = true
        listeners.forEach((listener) => listener())
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: /Use hello/ }))
    })
    const returned = form("Welcome in a channel")
    assert.match(returned.getByRole("region", { name: "Message preview" }).textContent!, /Welcome Alex in 123/)
    assert.equal((returned.getByLabelText("Welcome in a channel") as HTMLInputElement).checked, true)
    await act(async () => {
        fireEvent.click(returned.getByRole("button", { name: "Save changes" }))
    })
    assert.deepEqual(calls.slice(1), [
        {
            type: "configure",
            route: "welcome",
            timing: "verified",
            channelId: "123",
            templateName: "hello",
            expectedTemplateRevision: 1,
        },
    ])
    // The switch follows once the message and channel are in place
    await act(async () => {
        configured = true
        listeners.forEach((listener) => listener())
    })
    assert.deepEqual(calls[2], { type: "module", route: "welcome", enabled: true })
})

test("Checklist previews omit unpublished steps and link to the selected welcome", async () => {
    const empty = { revision: 1, timing: "join", enabled: false }
    const current = {
        serverId: "2",
        family: "onboarding",
        configRevision: 1,
        jobs: [],
        data: {
            completions: 0,
            settings: {
                delivery: "welcome",
                enabled: true,
                completionRoleId: null,
                steps: [
                    { type: "rules" },
                    { type: "panel", name: "music" },
                    { type: "menu", name: "color" },
                    { type: "link", channelId: "123", text: "Say hello" },
                ],
            },
        },
    }
    const client = {
        watchQuery: () => ({ localQueryResult: () => current, onUpdate: () => () => {} }),
        query: async (_: unknown, args: { family?: string }) => {
            if (args.family === "rolepicker")
                return {
                    family: args.family,
                    data: { settings: { enabled: true, menus: [{ name: "color", roleIds: ["45"] }] } },
                }
            if (args.family === "greetings")
                return {
                    family: args.family,
                    data: { settings: { routes: { welcome: empty, dm: empty, goodbye: empty } } },
                }
            return {
                general: { prefix: "?" },
                roles: {
                    settings: { panelsEnabled: true, verificationEnabled: true },
                    panels: [
                        { kind: "verification", enabled: true, published: { channelId: "123" } },
                        { name: "music", kind: "reaction", enabled: true },
                    ],
                },
            }
        },
    } as unknown as ConvexReactClient
    const navigation: unknown[] = []
    const ui = render(
        createElement(ConfigurationSection, {
            ...sectionProps,
            client,
            section: "onboarding",
            openSection: (section, target) => navigation.push({ section, target }),
        }),
    )
    await act(async () => {})
    const form = within(ui.getByRole("region", { name: "Checklist" }))
    const preview = form.getByRole("region", { name: "Message preview" }).textContent!
    assert.match(preview, /1\. Accept the server rules.*2\. Choose your color roles.*3\..*Say hello/s)
    assert.match(preview, /Send \?onboarding/)
    // The step whose message is not posted is left out, and says so where it is edited
    assert.doesNotMatch(preview, /music/)
    assert.ok(form.getByText(/Left out until its message is posted/))
    assert.ok(form.getByText(/welcome in a channel is off/))
    fireEvent.click(form.getByRole("radio", { name: "The direct message" }))
    assert.ok(form.getByText(/direct message to newcomers is off/))
    fireEvent.click(form.getByRole("button", { name: "Open Greetings" }))
    assert.deepEqual(navigation, [{ section: "greetings", target: "form-welcome-by-direct-message" }])
})
