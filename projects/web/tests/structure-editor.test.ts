import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import { getFunctionName } from "convex/server"
import type { ConvexReactClient } from "convex/react"
import type {
    DashboardStructure,
    DashboardStructurePreview,
    StructureChannel,
    StructureEntry,
} from "@neonflux/backend/dashboard-contracts"
import type { SectionProps } from "../src/dashboard-sections.tsx"
import {
    FluxerChannelGlyph,
    FluxerDragGrip,
    FluxerLockIcon,
    type FluxerChannelGlyphKind,
} from "../src/fluxer-glyphs.tsx"
import { StructureSection } from "../src/structure-editor.tsx"
import { DraftScopeProvider, clearDraft, readDraft } from "../src/drafts.ts"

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

// A live view that tests can change, a one-shot preview and every mutation the section sends
function client(
    view: DashboardStructure | undefined,
    preview?: DashboardStructurePreview,
    options?: { requestResult?: unknown },
) {
    const calls: Array<[string, unknown]> = []
    const listeners: Array<() => void> = []
    let current = view
    const convex = {
        watchQuery: () => ({
            localQueryResult: () => current,
            onUpdate: (listener: () => void) => {
                listeners.push(listener)
                return () => {}
            },
        }),
        mutation: async (ref: unknown, args: unknown) => {
            const name = getFunctionName(ref as never)
            calls.push([name, args])
            if (name === "structure:save") return { queued: true, requestedAt: 7 }
            if (name === "structure:request") return options?.requestResult ?? null
            return null
        },
        query: async (ref: unknown, args: unknown) => {
            calls.push([getFunctionName(ref as never), args])
            return preview
        },
    } as unknown as ConvexReactClient
    return {
        calls,
        convex,
        update: (next: DashboardStructure) => {
            current = next
            listeners.forEach((listener) => listener())
        },
    }
}

const props = (convex: ConvexReactClient) =>
    ({
        section: "structure",
        client: convex,
        sessionToken: "synthetic-session",
        serverId: "2",
        userId: "20",
        connected: true,
        catalogLoading: false,
        catalogError: false,
        catalog: { serverId: "2", channels: [], roles: [{ id: "40", name: "Members", position: 1 }] },
        refreshCatalog: () => {},
        sectionHref: (id: string) => `/servers/2/${id}`,
        openSection: () => {},
    }) satisfies SectionProps

const channel = (
    id: string,
    type: StructureChannel["type"],
    name: string,
    parentId: string | null = null,
    manage = true,
): StructureChannel => ({ id, type, name, parentId, manage })

// Chat holds general and lounge, Info holds rules (locked), and welcome sits at top level
const channels = [
    channel("200", "category", "Chat"),
    channel("201", "text", "general", "200"),
    channel("202", "voice", "lounge", "200"),
    channel("100", "category", "Info"),
    channel("101", "text", "rules", "100", false),
    channel("300", "text", "welcome"),
]

const view = (overrides: Partial<DashboardStructure> = {}): DashboardStructure => ({
    serverId: "2",
    state: "done",
    work: "read",
    requestedAt: 1,
    archived: [],
    save: null,
    read: {
        readAt: Date.UTC(2026, 9, 1, 9, 0),
        channels,
        threadsTruncated: false,
        threads: [
            { id: "900", parentId: "201", name: "plans", private: false, archived: false },
            { id: "901", parentId: "201", name: "secret", private: true, archived: false },
        ],
    },
    ...overrides,
})

const entries = (rows: readonly StructureChannel[]): StructureEntry[] =>
    rows.map(({ id, type, name, parentId }) => ({ id, type, name, parentId }))

// Ordered visible row names from the Fluxer sidebar tree
const treeNames = (ui: ReturnType<typeof render>) =>
    Array.from(ui.container.querySelectorAll(".fx-row")).map(
        (row) => row.querySelector(".fx-row-name")?.textContent ?? "",
    )

const rowById = (ui: ReturnType<typeof render>, id: string) =>
    ui.container.querySelector<HTMLElement>(`.fx-row[data-channel-id="${id}"]`)!

const selectRow = async (ui: ReturnType<typeof render>, id: string) => {
    await act(async () => {
        fireEvent.click(rowById(ui, id))
    })
}

const dragAtY = (type: "dragover" | "drop", clientY: number, dataTransfer: Record<string, unknown>) => {
    const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientY })
    Object.defineProperty(event, "dataTransfer", { value: dataTransfer })
    return event
}

// Each staged item in Pending changes: its name followed by its detail lines (marks + review notes)
const stagedNotes = (ui: ReturnType<typeof render>) =>
    Array.from(ui.container.querySelectorAll(".fx-staged-item")).map((item) => [
        item.querySelector(".fx-staged-name")?.textContent ?? "",
        ...Array.from(item.querySelectorAll(".fx-staged-line")).map((line) => line.textContent ?? ""),
    ])

test("Fluxer shared glyphs render every channel kind, collapsed state, lock, grip, and bot badge", () => {
    const allKinds: FluxerChannelGlyphKind[] = [
        "category",
        "text",
        "voice",
        "stage",
        "announcement",
        "forum",
        "media",
        "link",
        "thread",
    ]
    const ui = render(
        createElement(
            "div",
            null,
            ...allKinds.map((kind) => createElement(FluxerChannelGlyph, { key: kind, kind, size: 16 })),
            createElement(FluxerChannelGlyph, { key: "cat-collapsed", kind: "category", collapsed: true, size: 14 }),
            createElement(FluxerLockIcon, { key: "lock", size: 13 }),
            createElement(FluxerDragGrip, { key: "grip", size: 14 }),
        ),
    )
    for (const kind of allKinds) {
        assert.ok(ui.container.querySelector(`svg[data-glyph="${kind}"]`), `missing glyph for ${kind}`)
    }
    assert.ok(ui.container.querySelector('svg[data-glyph="category"][data-collapsed="true"]'))
    const collapsedChevron = ui.container.querySelector<SVGElement>('svg[data-glyph="category"][data-collapsed="true"]')
    assert.ok(collapsedChevron?.classList.contains("is-collapsed"))
    assert.equal(collapsedChevron?.style.transition, "")
    assert.ok(ui.container.querySelector("svg.fx-lock-icon"))
    assert.ok(ui.container.querySelector("svg.fx-drag-grip"))
})

test("The workbench opens with a fresh read, renders nested non-draggable threads, locks unmanageable channels, and loads closed threads from Inspector", async () => {
    const { calls, convex, update } = client(view({ changedAt: Date.UTC(2026, 9, 1, 9, 5) }))
    const ui = render(createElement(StructureSection, props(convex)))
    await act(async () => {})
    assert.deepEqual(calls, [["structure:request", { sessionToken: "synthetic-session", serverId: "2" }]])
    assert.deepEqual(treeNames(ui), ["Chat", "general", "lounge", "Info", "rules", "welcome"])

    // Categories and editable channels are draggable (5), locked rules and threads are not
    assert.equal(ui.container.querySelectorAll("[draggable=true]").length, 5)
    assert.equal(rowById(ui, "101").getAttribute("draggable"), "false")
    assert.ok(rowById(ui, "101").querySelector("svg.fx-lock-icon"))

    // Nested active threads sit below general and are never draggable
    const nested = within(ui.getByRole("list", { name: "Nested threads in general" })).getAllByRole("listitem")
    assert.deepEqual(
        nested.map((item) => [item.textContent, item.closest("[draggable]")]),
        [
            ["plans", null],
            ["secretPrivate", null],
        ],
    )

    // Clicking the thread pill collapses and re-expands nested sidebar threads
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Toggle threads in general" }))
    })
    assert.equal(ui.queryByRole("list", { name: "Nested threads in general" }), null)
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Toggle threads in general" }))
    })
    assert.ok(ui.getByRole("list", { name: "Nested threads in general" }))

    // Selecting locked channel disables editing in Inspector and explains why
    await selectRow(ui, "101")
    assert.equal((ui.getByRole("textbox", { name: "Name of text rules" }) as HTMLInputElement).disabled, true)
    assert.ok(ui.getByText(/You need Manage channels in Fluxer/))

    // Stale-server notice is visible
    assert.match(
        ui
            .getAllByRole("status")
            .map((item) => item.textContent)
            .join(" "),
        /The channels changed on the server in the meantime/,
    )

    // Select general to inspect threads and load closed threads with instant Loading feedback
    await selectRow(ui, "201")
    const inspectorThreads = within(ui.getByRole("list", { name: "Threads in general" })).getAllByRole("listitem")
    assert.equal(inspectorThreads.length, 2)
    const loadBtn = ui.getByRole("button", { name: "Show closed threads of general" })
    await act(async () => {
        fireEvent.click(loadBtn)
    })
    assert.equal(loadBtn.getAttribute("data-refreshing"), "true")
    assert.match(loadBtn.textContent ?? "", /Loading…/)
    assert.deepEqual(calls.at(-1), [
        "structure:threads",
        { sessionToken: "synthetic-session", serverId: "2", channelId: "201" },
    ])

    // When closed threads arrive, Inspector renders them with truncation note
    await act(async () => {
        update(
            view({
                requestedAt: 2,
                work: "threads",
                archived: [
                    {
                        channelId: "201",
                        more: true,
                        threads: [{ id: "950", parentId: "201", name: "old-topic", private: false, archived: true }],
                    },
                ],
            }),
        )
    })
    const closedItems = within(ui.getByRole("list", { name: "Closed threads in general" })).getAllByRole("listitem")
    assert.equal(closedItems.length, 1)
    assert.match(closedItems[0]?.textContent ?? "", /old-topic/)
    assert.ok(ui.getByText(/most recently closed threads are shown/))
})

test("Names and order change via Inspector, inline rename, buttons, keyboard shortcuts, category select, and drag-and-drop, then review and save", async () => {
    const preview: DashboardStructurePreview = {
        readAt: 1,
        items: [
            {
                itemNo: 1,
                disposition: "apply",
                reason: null,
                change: { type: "rename", channelId: "201", from: "general", to: "chat" },
            },
            {
                itemNo: 2,
                disposition: "conflict",
                reason: "It was moved since your draft started",
                change: {
                    type: "move",
                    channelId: "202",
                    name: "lounge",
                    from: { parentId: "200", parentName: "Chat", afterId: "201", afterName: "general" },
                    to: { parentId: "100", parentName: "Info", afterId: "101", afterName: "rules" },
                },
            },
        ],
    }
    const { calls, convex, update } = client(view(), preview)
    const ui = render(createElement(StructureSection, props(convex)))
    await act(async () => {})

    // Rename general via Inspector
    await selectRow(ui, "201")
    await act(async () => {
        fireEvent.change(ui.getByRole("textbox", { name: "Name of text general" }), { target: { value: "chat" } })
    })

    // Inline rename: double-click lounge, Escape cancels; F2 opens again, Enter commits (then revert back to lounge)
    await act(async () => {
        fireEvent.doubleClick(rowById(ui, "202"))
    })
    const inlineInput = ui.getByRole("textbox", { name: "Inline rename voice lounge" }) as HTMLInputElement
    await act(async () => {
        fireEvent.change(inlineInput, { target: { value: "temp-name" } })
        fireEvent.keyDown(inlineInput, { key: "Escape" })
    })
    assert.equal(rowById(ui, "202").querySelector(".fx-row-name")?.textContent, "lounge")

    await act(async () => {
        fireEvent.keyDown(rowById(ui, "202"), { key: "F2" })
    })
    const inlineInput2 = ui.getByRole("textbox", { name: "Inline rename voice lounge" }) as HTMLInputElement
    await act(async () => {
        fireEvent.change(inlineInput2, { target: { value: "chill" } })
        fireEvent.keyDown(inlineInput2, { key: "Enter" })
    })
    assert.equal(rowById(ui, "202").querySelector(".fx-row-name")?.textContent, "chill")
    // Undo restores lounge cleanly
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Undo" }))
    })
    assert.equal(rowById(ui, "202").querySelector(".fx-row-name")?.textContent, "lounge")

    // Move welcome up using row quick action button
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Move text welcome up" }))
    })
    assert.deepEqual(treeNames(ui), ["Chat", "chat", "lounge", "welcome", "Info", "rules"])

    // Select lounge and move to Info via Inspector category dropdown
    await selectRow(ui, "202")
    await act(async () => {
        fireEvent.change(ui.getByRole("combobox", { name: "Category of voice lounge" }), { target: { value: "100" } })
    })
    assert.match(
        ui
            .getAllByRole("status")
            .map((item) => item.textContent)
            .join(" "),
        /lounge moved to Info, position 2 of 2/,
    )

    // Drag category Info onto category Chat (JSDOM fallback places Info before Chat)
    const dataTransfer = { setData: () => {}, effectAllowed: "move", dropEffect: "move" }
    await act(async () => {
        fireEvent.dragStart(rowById(ui, "100"), { dataTransfer })
    })
    await act(async () => {
        fireEvent.dragOver(rowById(ui, "200"), { dataTransfer })
    })
    assert.equal(rowById(ui, "200").getAttribute("data-drop-position"), "before")
    await act(async () => {
        fireEvent.drop(rowById(ui, "200"), { dataTransfer })
    })
    assert.deepEqual(treeNames(ui), ["Info", "rules", "lounge", "Chat", "chat", "welcome"])
    assert.ok(ui.getByRole("heading", { name: /^\d+ unsaved changes$/ }))

    const draft = [
        { id: "100", type: "category", name: "Info", parentId: null },
        { id: "101", type: "text", name: "rules", parentId: "100" },
        { id: "202", type: "voice", name: "lounge", parentId: "100" },
        { id: "200", type: "category", name: "Chat", parentId: null },
        { id: "201", type: "text", name: "chat", parentId: "200" },
        { id: "300", type: "text", name: "welcome", parentId: null },
    ]
    const sent = { sessionToken: "synthetic-session", serverId: "2", base: entries(channels), draft }
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Review changes" }))
    })
    assert.deepEqual(calls.at(-1), ["structure:preview", sent])
    assert.deepEqual(stagedNotes(ui), [
        [
            "lounge",
            "moved from Chat, after general to Info, after rules",
            "Move: Changed elsewhere (It was moved since your draft started)",
        ],
        ["Chat", "moved from the top level, first to the top level, after Info"],
        ["chat", "was general", "Rename: Will be saved"],
    ])
    assert.ok(ui.getByText("Will be saved: 1"))
    assert.ok(ui.getByText("Changed elsewhere: 1"))

    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Save changes" }))
    })
    assert.deepEqual(calls.at(-1), ["structure:save", sent])
    // Sent draft locks editing while saving
    await selectRow(ui, "201")
    assert.equal((ui.getByRole("textbox", { name: "Name of text general" }) as HTMLInputElement).disabled, true)

    // Results clear the draft and resolve channel and role mentions
    await act(async () => {
        update(
            view({
                state: "queued",
                requestedAt: 8,
                save: {
                    requestedAt: 7,
                    results: [
                        { itemNo: 1, change: preview.items[0]!.change, outcome: "applied", reason: null },
                        {
                            itemNo: 2,
                            change: preview.items[1]!.change,
                            outcome: "failed",
                            reason: "Grant Manage channels to the NeonFlux role and allow it in <#202> and move it above <@&40>",
                        },
                    ],
                },
            }),
        )
    })
    assert.deepEqual(treeNames(ui), ["Chat", "general", "lounge", "Info", "rules", "welcome"])
    const resultRows = within(ui.getAllByRole("table").at(-1)!)
        .getAllByRole("row")
        .slice(1)
        .map((item) =>
            within(item)
                .getAllByRole("cell")
                .map((cell) => cell.textContent)
                .join(" | "),
        )
    assert.deepEqual(resultRows, [
        "Rename general to chat | Saved",
        "Move lounge from Chat, after general to Info, after rules | FailedGrant Manage channels to the NeonFlux role and allow it in #lounge and move it above @Members",
    ])
})

test("Precise drag-and-drop handles before, into, after, and the top-level drop zone", async () => {
    const { convex } = client(view())
    const ui = render(createElement(StructureSection, props(convex)))
    await act(async () => {})
    const dataTransfer = { setData: () => {}, effectAllowed: "move", dropEffect: "move" }

    // 1. Drag top-level welcome into middle of category Info -> data-drop-position="into"
    const infoRow = rowById(ui, "100")
    infoRow.getBoundingClientRect = () =>
        ({
            top: 100,
            bottom: 140,
            left: 0,
            right: 300,
            width: 300,
            height: 40,
            x: 0,
            y: 100,
            toJSON: () => ({}),
        }) as DOMRect
    await act(async () => {
        fireEvent.dragStart(rowById(ui, "300"), { dataTransfer })
    })
    await act(async () => {
        fireEvent(infoRow, dragAtY("dragover", 120, dataTransfer))
    })
    assert.equal(infoRow.getAttribute("data-drop-position"), "into")
    await act(async () => {
        fireEvent(infoRow, dragAtY("drop", 120, dataTransfer))
    })
    assert.deepEqual(treeNames(ui), ["Chat", "general", "lounge", "Info", "welcome", "rules"])

    // 2. Drag general to bottom 30% of lounge -> data-drop-position="after"
    const loungeRow = rowById(ui, "202")
    loungeRow.getBoundingClientRect = () =>
        ({
            top: 50,
            bottom: 90,
            left: 0,
            right: 300,
            width: 300,
            height: 40,
            x: 0,
            y: 50,
            toJSON: () => ({}),
        }) as DOMRect
    await act(async () => {
        fireEvent.dragStart(rowById(ui, "201"), { dataTransfer })
    })
    await act(async () => {
        fireEvent(loungeRow, dragAtY("dragover", 85, dataTransfer))
    })
    assert.equal(loungeRow.getAttribute("data-drop-position"), "after")
    await act(async () => {
        fireEvent(loungeRow, dragAtY("drop", 85, dataTransfer))
    })
    assert.deepEqual(treeNames(ui), ["Chat", "lounge", "general", "Info", "welcome", "rules"])

    // 3. Drag categorized channel lounge onto the top-level drop zone
    await act(async () => {
        fireEvent.dragStart(rowById(ui, "202"), { dataTransfer })
    })
    const topZone = ui.getByText("Drop here to take it out of its category")
    await act(async () => {
        fireEvent.dragOver(topZone, { dataTransfer })
    })
    assert.equal(topZone.getAttribute("data-drop-active"), "true")
    await act(async () => {
        fireEvent.drop(topZone, { dataTransfer })
    })
    assert.deepEqual(treeNames(ui), ["lounge", "Chat", "general", "Info", "welcome", "rules"])
})

test("Keyboard shortcuts navigate tree, reorder with Alt+Arrows, collapse categories, and undo with Ctrl+Z", async () => {
    const { convex } = client(view())
    const ui = render(createElement(StructureSection, props(convex)))
    await act(async () => {})

    const tree = ui.getByRole("tree", { name: "Server channels" })

    // Initial selection is Chat (200); ArrowLeft collapses Chat and hides its children
    await act(async () => {
        fireEvent.keyDown(tree, { key: "ArrowLeft" })
    })
    assert.deepEqual(treeNames(ui), ["Chat", "Info", "rules", "welcome"])
    assert.equal(rowById(ui, "200").querySelector(".fx-count")?.textContent, "2")

    // ArrowRight expands Chat again
    await act(async () => {
        fireEvent.keyDown(tree, { key: "ArrowRight" })
    })
    assert.deepEqual(treeNames(ui), ["Chat", "general", "lounge", "Info", "rules", "welcome"])

    // ArrowDown moves selection to general, then Alt+ArrowDown moves general below lounge
    await act(async () => {
        fireEvent.keyDown(tree, { key: "ArrowDown" })
    })
    assert.equal(rowById(ui, "201").getAttribute("aria-selected"), "true")
    await act(async () => {
        fireEvent.keyDown(tree, { key: "ArrowDown", altKey: true })
    })
    assert.deepEqual(treeNames(ui), ["Chat", "lounge", "general", "Info", "rules", "welcome"])

    // Alt+ArrowUp moves general back up
    await act(async () => {
        fireEvent.keyDown(tree, { key: "ArrowUp", altKey: true })
    })
    assert.deepEqual(treeNames(ui), ["Chat", "general", "lounge", "Info", "rules", "welcome"])

    // Move again and press Ctrl+Z to undo
    await act(async () => {
        fireEvent.keyDown(tree, { key: "ArrowDown", altKey: true })
    })
    assert.deepEqual(treeNames(ui), ["Chat", "lounge", "general", "Info", "rules", "welcome"])
    await act(async () => {
        fireEvent.keyDown(tree, { key: "z", ctrlKey: true })
    })
    assert.deepEqual(treeNames(ui), ["Chat", "general", "lounge", "Info", "rules", "welcome"])
})

test("Quick search filters channels while expanding matching categories, and Collapse all toggles categories", async () => {
    const { convex } = client(view())
    const ui = render(createElement(StructureSection, props(convex)))
    await act(async () => {})

    // Collapse all collapses both Chat and Info
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Collapse all" }))
    })
    assert.deepEqual(treeNames(ui), ["Chat", "Info", "welcome"])

    // Searching for "lounge" reveals Chat and lounge even while collapsed
    const search = ui.getByRole("searchbox", { name: "Search channels" }) as HTMLInputElement
    await act(async () => {
        fireEvent.change(search, { target: { value: "lounge" } })
    })
    assert.deepEqual(treeNames(ui), ["Chat", "lounge"])

    // Clear search restores the collapsed view, then Expand all restores everything
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Clear search" }))
    })
    assert.deepEqual(treeNames(ui), ["Chat", "Info", "welcome"])
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Expand all" }))
    })
    assert.deepEqual(treeNames(ui), ["Chat", "general", "lounge", "Info", "rules", "welcome"])
})

const renamed: DashboardStructurePreview = {
    readAt: 1,
    items: [
        {
            itemNo: 1,
            disposition: "apply",
            reason: null,
            change: { type: "rename", channelId: "201", from: "general", to: "chat" },
        },
    ],
}
test("A save the bot never took keeps the draft so it can be saved again", async () => {
    const { calls, convex, update } = client(view(), renamed)
    const scope = { userId: "20", serverId: "2", section: "structure" }
    const ui = render(
        createElement(DraftScopeProvider, { value: scope }, createElement(StructureSection, props(convex))),
    )
    await act(async () => {})
    await selectRow(ui, "201")
    await act(async () => {
        fireEvent.change(ui.getByRole("textbox", { name: "Name of text general" }), { target: { value: "chat" } })
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Review changes" }))
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Save changes" }))
    })
    assert.equal((ui.getByRole("textbox", { name: "Name of text general" }) as HTMLInputElement).disabled, true)
    assert.ok(readDraft(scope, "draft"), "the draft stays until the result is known")

    await act(async () => {
        update(view({ state: "failed", work: "save", requestedAt: 7, failure: "unanswered" }))
    })
    assert.match(ui.getByRole("alert").textContent!, /NeonFlux did not answer/)
    const input = ui.getByRole("textbox", { name: "Name of text general" }) as HTMLInputElement
    assert.deepEqual([input.value, input.disabled], ["chat", false])
    assert.equal(readDraft<StructureEntry[]>(scope, "draft")?.find((entry) => entry.id === "201")?.name, "chat")
    assert.deepEqual(readDraft<{ entries: StructureEntry[] }>(scope, "base")?.entries, entries(channels))

    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Review changes" }))
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Save changes" }))
    })
    assert.equal(calls.filter(([name]) => name === "structure:save").length, 2)
})

test("A draft marks its changes immediately, per-row revert restores one row, review stays valid until next edit, and Changes only hides unchanged rows", async () => {
    const preview: DashboardStructurePreview = {
        readAt: 1,
        items: [
            {
                itemNo: 1,
                disposition: "apply",
                reason: null,
                change: { type: "rename", channelId: "201", from: "general", to: "chat" },
            },
        ],
    }
    const { calls, convex } = client(view(), preview)
    const ui = render(createElement(StructureSection, props(convex)))
    await act(async () => {})
    assert.deepEqual(stagedNotes(ui), [])
    assert.equal(ui.queryByRole("checkbox", { name: /Changes only/ }), null)

    await selectRow(ui, "201")
    await act(async () => {
        fireEvent.change(ui.getByRole("textbox", { name: "Name of text general" }), { target: { value: "chat" } })
    })
    assert.deepEqual(stagedNotes(ui), [["chat", "was general"]])
    assert.deepEqual(
        calls.map(([name]) => name),
        ["structure:request"],
    )

    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Review changes" }))
    })
    assert.deepEqual(stagedNotes(ui), [["chat", "was general", "Rename: Will be saved"]])
    assert.ok(ui.getByText("Will be saved: 1"))

    // Editing another row invalidates the review and hides Save changes
    await selectRow(ui, "300")
    await act(async () => {
        fireEvent.change(ui.getByRole("textbox", { name: "Name of text welcome" }), { target: { value: "hello" } })
    })
    assert.deepEqual(stagedNotes(ui), [
        ["chat", "was general"],
        ["hello", "was welcome"],
    ])
    assert.equal(ui.queryByRole("button", { name: "Save changes" }), null)

    // Changes only keeps changed rows and their parent category
    await act(async () => {
        fireEvent.click(ui.getByRole("checkbox", { name: /Changes only/ }))
    })
    assert.deepEqual(treeNames(ui), ["Chat", "chat", "hello"])

    // Typing a change back drops its mark while keeping the row visible under the cursor
    await selectRow(ui, "201")
    await act(async () => {
        fireEvent.change(ui.getByRole("textbox", { name: "Name of text general" }), { target: { value: "general" } })
    })
    assert.deepEqual(treeNames(ui), ["Chat", "general", "hello"])
    assert.deepEqual(stagedNotes(ui), [["hello", "was welcome"]])

    // Per-row Revert restores welcome cleanly while kept rows stay visible under Changes only
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Revert changes to welcome" }))
    })
    assert.deepEqual(stagedNotes(ui), [])
    assert.deepEqual(treeNames(ui), ["Chat", "general", "welcome"])
    assert.equal(ui.queryByText("No changes yet"), null)

    // Re-entering Changes only with zero remaining changes leaves zero visible rows and renders No changes yet
    await act(async () => {
        fireEvent.click(ui.getByRole("checkbox", { name: /Changes only/ }))
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("checkbox", { name: /Changes only/ }))
    })
    assert.deepEqual(treeNames(ui), [])
    assert.ok(ui.getByText("No changes yet"))
})

test("Changes only shows where a move lands, and ends with Discard draft", async () => {
    const { convex } = client(view())
    const scope = { userId: "22", serverId: "2", section: "structure" }
    const ui = render(
        createElement(DraftScopeProvider, { value: scope }, createElement(StructureSection, props(convex))),
    )
    await act(async () => {})
    await selectRow(ui, "202")
    await act(async () => {
        fireEvent.change(ui.getByRole("combobox", { name: "Category of voice lounge" }), { target: { value: "100" } })
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("checkbox", { name: /Changes only/ }))
    })
    assert.deepEqual(treeNames(ui), ["Info", "lounge"])
    assert.deepEqual(stagedNotes(ui), [["lounge", "moved from Chat, after general to Info, after rules"]])

    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Move voice lounge up" }))
    })
    assert.deepEqual(stagedNotes(ui), [["lounge", "moved from Chat, after general to Info, first"]])

    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Discard all" }))
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Discard them" }))
    })
    await selectRow(ui, "300")
    await act(async () => {
        fireEvent.change(ui.getByRole("textbox", { name: "Name of text welcome" }), { target: { value: "hello" } })
    })
    assert.deepEqual(treeNames(ui), ["Chat", "general", "lounge", "Info", "rules", "hello"])
    assert.equal((ui.getByRole("checkbox", { name: /Changes only/ }) as HTMLInputElement).checked, false)
})

test("A move either channel explains is marked on the one the manager can change", async () => {
    const read = view().read!
    const fixed = channels.map((row) => (row.id === "100" ? { ...row, manage: false } : row))
    const { convex } = client(view({ read: { ...read, channels: fixed } }))
    const ui = render(createElement(StructureSection, props(convex)))
    await act(async () => {})
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Move text welcome up" }))
    })
    assert.deepEqual(stagedNotes(ui), [
        ["welcome", "moved from the top level, after Info to the top level, after Chat"],
    ])
})

test("A review that answers after an edit is ignored", async () => {
    const preview: DashboardStructurePreview = {
        readAt: 1,
        items: [
            {
                itemNo: 1,
                disposition: "apply",
                reason: null,
                change: { type: "rename", channelId: "201", from: "general", to: "chat" },
            },
        ],
    }
    const { convex } = client(view(), preview)
    let answer: (value: DashboardStructurePreview) => void = () => {}
    Object.assign(convex, {
        query: () =>
            new Promise<DashboardStructurePreview>((resolve) => {
                answer = resolve
            }),
    })
    const ui = render(createElement(StructureSection, props(convex)))
    await act(async () => {})
    await selectRow(ui, "201")
    await act(async () => {
        fireEvent.change(ui.getByRole("textbox", { name: "Name of text general" }), { target: { value: "chat" } })
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Review changes" }))
    })
    assert.equal((ui.getByRole("button", { name: "Checking…" }) as HTMLButtonElement).disabled, true)
    await act(async () => {
        fireEvent.change(ui.getByRole("textbox", { name: "Name of text general" }), { target: { value: "talk" } })
    })
    await act(async () => {
        answer(preview)
    })
    assert.deepEqual(stagedNotes(ui), [["talk", "was general"]])
    assert.equal(ui.queryByRole("button", { name: "Save changes" }), null)
    assert.equal((ui.getByRole("button", { name: "Review changes" }) as HTMLButtonElement).disabled, false)
})

test("A save goes on when its page is left: The draft ends with its result, and stays when the bot never took it", async () => {
    const scope = { userId: "22", serverId: "2", section: "structure" }
    const page = (convex: ConvexReactClient) =>
        createElement(DraftScopeProvider, { value: scope }, createElement(StructureSection, props(convex)))
    /** Renames a channel, saves and opens another page before the bot answers */
    async function saveAndLeave() {
        const server = client(view(), renamed)
        const ui = render(page(server.convex))
        await act(async () => {})
        await selectRow(ui, "201")
        await act(async () => {
            fireEvent.change(ui.getByRole("textbox", { name: "Name of text general" }), { target: { value: "chat" } })
        })
        for (const name of ["Review changes", "Save changes"])
            await act(async () => {
                fireEvent.click(ui.getByRole("button", { name }))
            })
        ui.unmount()
        assert.ok(readDraft(scope, "draft"), "nothing is lost while the result is open")
        return server
    }
    const done = await saveAndLeave()
    done.update(view({ requestedAt: 7, work: "save", save: { requestedAt: 7, results: [] } }))
    assert.equal(readDraft(scope, "draft"), undefined)
    assert.equal(readDraft(scope, "base"), undefined)

    const refused = await saveAndLeave()
    refused.update(view({ state: "failed", work: "save", requestedAt: 7, failure: "unanswered" }))
    const back = render(page(refused.convex))
    await act(async () => {})
    assert.deepEqual(stagedNotes(back), [["chat", "was general"]])
    assert.equal((back.getByRole("button", { name: "Review changes" }) as HTMLButtonElement).disabled, false)
    clearDraft(scope, "draft")
    clearDraft(scope, "base")
})

test("Leaving the section keeps the draft with its start, and Discard draft clears both", async () => {
    const scope = { userId: "21", serverId: "2", section: "structure" }
    const { convex } = client(view())
    const open = () =>
        render(createElement(DraftScopeProvider, { value: scope }, createElement(StructureSection, props(convex))))
    let ui = open()
    await act(async () => {})
    await selectRow(ui, "201")
    await act(async () => {
        fireEvent.change(ui.getByRole("textbox", { name: "Name of text general" }), { target: { value: "chat" } })
    })
    assert.equal(readDraft<StructureEntry[]>(scope, "draft")?.find((entry) => entry.id === "201")?.name, "chat")
    assert.deepEqual(readDraft<{ entries: StructureEntry[] }>(scope, "base")?.entries, entries(channels))

    ui.unmount()
    ui = open()
    await act(async () => {})
    assert.deepEqual(treeNames(ui), ["Chat", "chat", "lounge", "Info", "rules", "welcome"])
    assert.deepEqual(stagedNotes(ui), [["chat", "was general"]])
    assert.ok(ui.getByRole("heading", { name: /unsaved change/ }))

    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Discard all" }))
    })
    assert.ok(readDraft(scope, "draft"), "it asks once more first")
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Discard them" }))
    })
    assert.equal(readDraft(scope, "draft"), undefined)
    assert.equal(readDraft(scope, "base"), undefined)
    assert.deepEqual(treeNames(ui), ["Chat", "general", "lounge", "Info", "rules", "welcome"])
    assert.deepEqual(stagedNotes(ui), [])
    assert.equal(ui.queryByRole("heading", { name: /unsaved change/ }), null)

    ui.unmount()
    ui = open()
    await act(async () => {})
    assert.deepEqual(treeNames(ui), ["Chat", "general", "lounge", "Info", "rules", "welcome"])
    assert.equal(ui.queryByRole("heading", { name: /unsaved change/ }), null)
})

test("Stage channels render the stage glyph and badge, offer no threads section, and edit cleanly", async () => {
    const withStage = [
        channel("200", "category", "Chat"),
        channel("201", "text", "general", "200"),
        channel("203", "stage", "town-hall", "200"),
        channel("100", "category", "Info"),
    ]
    const preview: DashboardStructurePreview = {
        readAt: 1,
        items: [
            {
                itemNo: 1,
                disposition: "apply",
                reason: null,
                change: { type: "rename", channelId: "203", from: "town-hall", to: "keynote" },
            },
            {
                itemNo: 2,
                disposition: "apply",
                reason: null,
                change: {
                    type: "move",
                    channelId: "203",
                    name: "keynote",
                    from: { parentId: "200", parentName: "Chat", afterId: "201", afterName: "general" },
                    to: { parentId: "100", parentName: "Info", afterId: null, afterName: null },
                },
            },
        ],
    }
    const { calls, convex } = client(view({ read: { ...view().read!, channels: withStage, threads: [] } }), preview)
    const ui = render(createElement(StructureSection, props(convex)))
    await act(async () => {})

    const stageRow = rowById(ui, "203")
    assert.equal(stageRow.getAttribute("data-kind"), "stage")
    assert.ok(stageRow.querySelector('svg[data-glyph="stage"]'))

    await selectRow(ui, "203")
    assert.ok(ui.getByText("Stage channel"))
    assert.equal(ui.queryByRole("button", { name: "Show closed threads of town-hall" }), null)

    await act(async () => {
        fireEvent.change(ui.getByRole("textbox", { name: "Name of stage town-hall" }), { target: { value: "keynote" } })
    })
    await act(async () => {
        fireEvent.change(ui.getByRole("combobox", { name: "Category of stage town-hall" }), {
            target: { value: "100" },
        })
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Review changes" }))
    })
    assert.deepEqual(calls.at(-1), [
        "structure:preview",
        {
            sessionToken: "synthetic-session",
            serverId: "2",
            base: entries(withStage),
            draft: [
                { id: "200", type: "category", name: "Chat", parentId: null },
                { id: "201", type: "text", name: "general", parentId: "200" },
                { id: "100", type: "category", name: "Info", parentId: null },
                { id: "203", type: "stage", name: "keynote", parentId: "100" },
            ],
        },
    ])
})

test("Rows carry data-kind, loading says so without rows, and a disconnected mount skips the first request", () => {
    const loading = client(undefined)
    const loadingUi = render(createElement(StructureSection, props(loading.convex)))
    assert.ok(loadingUi.getByText("Loading channels…"))
    assert.equal(loadingUi.container.querySelector(".fx-row"), null)
    loadingUi.unmount()

    const { calls, convex } = client(view())
    const ui = render(createElement(StructureSection, { ...props(convex), connected: false }))
    assert.equal(calls.length, 0)
    const rows = [...ui.container.querySelectorAll(".fx-row")]
    assert.equal(rows[0]?.getAttribute("data-kind"), "category")
    assert.ok(rows.some((row) => row.getAttribute("data-kind") === "text"))
})

test("Load again and the button of the stale notice answer at once, spin icon, block duplicates, and show Checked just now on cooldown", async () => {
    let resolveMutation: (value: unknown) => void = () => {}
    const calls: string[] = []
    const listeners: Array<() => void> = []
    let current = view({
        changedAt: Date.UTC(2026, 9, 1, 9, 5),
        read: { ...view().read!, readAt: Date.now() - 10_000 },
    })
    const convex = {
        watchQuery: () => ({
            localQueryResult: () => current,
            onUpdate: (listener: () => void) => {
                listeners.push(listener)
                return () => {}
            },
        }),
        mutation: (ref: unknown) => {
            calls.push(getFunctionName(ref as never))
            return new Promise((resolve) => {
                resolveMutation = resolve
            })
        },
        query: async () => undefined,
    } as unknown as ConvexReactClient

    const ui = render(createElement(StructureSection, props(convex)))
    await act(async () => {})
    assert.equal(calls.length, 0)

    // Frame 0: clicking Check again synchronously flips to Checking… with data-refreshing="true" and disables duplicate clicks
    const checkBtn = ui.getByRole("button", { name: "Load again" }) as HTMLButtonElement
    await act(async () => {
        fireEvent.click(checkBtn)
    })
    assert.equal(calls.length, 1)
    assert.equal(checkBtn.getAttribute("data-refreshing"), "true")
    assert.equal(checkBtn.disabled, true)
    assert.match(checkBtn.textContent ?? "", /Loading…/)
    assert.ok(checkBtn.querySelector(".inline-refresh-icon"))
    // Stale banner button also reflects Checking… immediately
    const staleBtn = ui.container.querySelector<HTMLButtonElement>(".fx-stale-btn")!
    assert.equal(staleBtn.getAttribute("data-refreshing"), "true")
    assert.equal(staleBtn.disabled, true)

    // Duplicate click while checking does nothing
    await act(async () => {
        fireEvent.click(checkBtn)
    })
    assert.equal(calls.length, 1)

    // Backend returning { status: "cooldown" } clears Checking immediately and displays "Checked just now"
    await act(async () => {
        resolveMutation({ status: "cooldown", retryAfterMs: 4000 })
    })
    assert.equal(checkBtn.getAttribute("data-refreshing"), null)
    assert.equal(checkBtn.disabled, false)
    assert.match(checkBtn.textContent ?? "", /Load again/)
    assert.ok(ui.getByText("Checked just now"))

    // Clicking Show them as they are now also triggers 0ms optimistic checking and settles when readAt advances
    await act(async () => {
        fireEvent.click(staleBtn)
    })
    assert.equal(calls.length, 2)
    assert.equal(staleBtn.getAttribute("data-refreshing"), "true")
    assert.match(staleBtn.textContent ?? "", /Loading…/)
    await act(async () => {
        resolveMutation({ status: "queued" })
    })
    // Still checking until live query updates
    assert.equal(checkBtn.getAttribute("data-refreshing"), "true")
    await act(async () => {
        current = view({ read: { ...view().read!, readAt: Date.now() } })
        listeners.forEach((listener) => listener())
    })
    assert.equal(checkBtn.getAttribute("data-refreshing"), null)
    assert.equal(checkBtn.disabled, false)
})

test("Auto-read respects 60s client cooldown, bypasses on failed state, never burns cooldown on reject, and sets data-connecting", async () => {
    const recent = client(view({ read: { ...view().read!, readAt: Date.now() - 10_000 } }))
    const ui = render(createElement(StructureSection, props(recent.convex)))
    await act(async () => {})
    assert.equal(recent.calls.length, 0)

    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Load again" }))
    })
    assert.equal(recent.calls.length, 1)
    assert.equal(recent.calls[0]?.[0], "structure:request")
    ui.unmount()

    // Remounting the same client after an automatic read skips duplicate auto-reads within 60s
    const stale = client(view())
    const first = render(createElement(StructureSection, props(stale.convex)))
    await act(async () => {})
    assert.equal(stale.calls.length, 1)
    first.unmount()

    const second = render(createElement(StructureSection, props(stale.convex)))
    await act(async () => {})
    assert.equal(stale.calls.length, 1)
    second.unmount()

    // Connecting state sets data-connecting="true"
    const connectingUi = render(
        createElement(StructureSection, {
            ...props(recent.convex),
            connected: false,
            connectionStatus: "connecting",
        }),
    )
    assert.equal(connectingUi.container.querySelector(".role-section")?.getAttribute("data-connecting"), "true")
    connectingUi.unmount()

    // Failed state with recent readAt still retries on mount and revisit
    const failed = client(
        view({
            state: "failed",
            failure: "unanswered",
            read: { ...view().read!, readAt: Date.now() - 10_000 },
        }),
    )
    const firstFailed = render(createElement(StructureSection, props(failed.convex)))
    await act(async () => {})
    assert.equal(failed.calls.length, 1)
    firstFailed.unmount()

    const secondFailed = render(createElement(StructureSection, props(failed.convex)))
    await act(async () => {})
    assert.equal(failed.calls.length, 2)
    secondFailed.unmount()

    // Rejected request mutation does not burn client cooldown
    let shouldFail = true
    const calls: string[] = []
    const convex = {
        watchQuery: () => ({
            localQueryResult: () => view(),
            onUpdate: () => () => {},
        }),
        mutation: async (ref: unknown) => {
            calls.push(getFunctionName(ref as never))
            if (shouldFail) throw new Error("transient failure")
            return { status: "queued" }
        },
        query: async () => undefined,
    } as unknown as ConvexReactClient

    const mount1 = render(createElement(StructureSection, props(convex)))
    await act(async () => {})
    assert.equal(calls.length, 1)
    mount1.unmount()

    shouldFail = false
    const mount2 = render(createElement(StructureSection, props(convex)))
    await act(async () => {})
    assert.equal(calls.length, 2)
    mount2.unmount()

    // Once succeeded, revisiting within 60s respects the client cooldown
    const mount3 = render(createElement(StructureSection, props(convex)))
    await act(async () => {})
    assert.equal(calls.length, 2)
    mount3.unmount()
})

test("Double-clicking row action buttons does not enter inline rename, and closing inline rename restores row focus", async () => {
    const { convex } = client(view())
    const ui = render(createElement(StructureSection, props(convex)))
    await act(async () => {})

    // Double-clicking Move up, Move down, category toggle, and thread pill never enters inline rename
    await act(async () => {
        fireEvent.doubleClick(ui.getByRole("button", { name: "Move text welcome up" }))
    })
    assert.equal(ui.queryByRole("textbox", { name: /^Inline rename/ }), null)

    await act(async () => {
        fireEvent.doubleClick(ui.getByRole("button", { name: "Move text general down" }))
    })
    assert.equal(ui.queryByRole("textbox", { name: /^Inline rename/ }), null)

    await act(async () => {
        fireEvent.doubleClick(ui.getByRole("button", { name: "Collapse category Chat" }))
    })
    assert.equal(ui.queryByRole("textbox", { name: /^Inline rename/ }), null)

    await act(async () => {
        fireEvent.doubleClick(ui.getByRole("button", { name: "Toggle threads in general" }))
    })
    assert.equal(ui.queryByRole("textbox", { name: /^Inline rename/ }), null)

    // Canceling or committing inline rename with keyboard restores focus to that tree row
    await act(async () => {
        fireEvent.doubleClick(rowById(ui, "202"))
    })
    const cancelInput = ui.getByRole("textbox", { name: "Inline rename voice lounge" }) as HTMLInputElement
    await act(async () => {
        fireEvent.keyDown(cancelInput, { key: "Escape" })
    })
    assert.equal(document.activeElement, rowById(ui, "202"))

    await act(async () => {
        fireEvent.keyDown(rowById(ui, "202"), { key: "F2" })
    })
    const commitInput = ui.getByRole("textbox", { name: "Inline rename voice lounge" }) as HTMLInputElement
    await act(async () => {
        fireEvent.change(commitInput, { target: { value: "hangout" } })
        fireEvent.keyDown(commitInput, { key: "Enter" })
    })
    assert.equal(rowById(ui, "202").querySelector(".fx-row-name")?.textContent, "hangout")
    assert.equal(document.activeElement, rowById(ui, "202"))
})

test("Dropping a channel onto the lower half of a category moves it into that category, and the top-level dropzone overlays the sidebar header", async () => {
    const { convex } = client(view())
    const ui = render(createElement(StructureSection, props(convex)))
    await act(async () => {})
    const dataTransfer = { setData: () => {}, effectAllowed: "move", dropEffect: "move" }

    const infoRow = rowById(ui, "100")
    infoRow.getBoundingClientRect = () =>
        ({
            top: 100,
            bottom: 140,
            left: 0,
            right: 300,
            width: 300,
            height: 40,
            x: 0,
            y: 100,
            toJSON: () => ({}),
        }) as DOMRect

    // Lower 65% of category Info (ratio = 0.85) drops welcome INTO Info at index 0 rather than after Info's children
    await act(async () => {
        fireEvent.dragStart(rowById(ui, "300"), { dataTransfer })
    })
    await act(async () => {
        fireEvent(infoRow, dragAtY("dragover", 134, dataTransfer))
    })
    assert.equal(infoRow.getAttribute("data-drop-position"), "into")
    await act(async () => {
        fireEvent(infoRow, dragAtY("drop", 134, dataTransfer))
    })
    assert.deepEqual(treeNames(ui), ["Chat", "general", "lounge", "Info", "welcome", "rules"])

    // Top 35% of category Chat (ratio = 0.2) drops welcome BEFORE Chat at top level
    const chatRow = rowById(ui, "200")
    chatRow.getBoundingClientRect = () =>
        ({
            top: 20,
            bottom: 60,
            left: 0,
            right: 300,
            width: 300,
            height: 40,
            x: 0,
            y: 20,
            toJSON: () => ({}),
        }) as DOMRect
    await act(async () => {
        fireEvent.dragStart(rowById(ui, "300"), { dataTransfer })
    })
    // Top-level dropzone sits inside .fx-sidebar-head so .fx-tree never shifts vertically
    const topZone = ui.getByText("Drop here to take it out of its category")
    assert.ok(topZone.closest(".fx-sidebar-head"))
    assert.equal(topZone.closest(".fx-sidebar-body"), null)
    await act(async () => {
        fireEvent(chatRow, dragAtY("dragover", 28, dataTransfer))
    })
    assert.equal(chatRow.getAttribute("data-drop-position"), "before")
    await act(async () => {
        fireEvent(chatRow, dragAtY("drop", 28, dataTransfer))
    })
    assert.deepEqual(treeNames(ui), ["welcome", "Chat", "general", "lounge", "Info", "rules"])
})

test("Rapid double-click on Check again fires only one mutation and server switch drops in-flight cooldown", async () => {
    let resolveFirst: (value: unknown) => void = () => {}
    const calls: Array<[string, unknown]> = []
    const recentView = view({ read: { ...view().read!, readAt: Date.now() - 10_000 } })
    const convex = {
        watchQuery: () => ({
            localQueryResult: () => recentView,
            onUpdate: () => () => {},
        }),
        mutation: (ref: unknown, args: unknown) => {
            calls.push([getFunctionName(ref as never), args])
            return new Promise((resolve) => {
                resolveFirst = resolve
            })
        },
        query: async () => undefined,
    } as unknown as ConvexReactClient

    const ui = render(createElement(StructureSection, props(convex)))
    await act(async () => {})
    assert.equal(calls.length, 0)

    const checkBtn = ui.getByRole("button", { name: "Load again" }) as HTMLButtonElement
    // Two synchronous clicks in the same tick before React re-renders only fire one mutation
    await act(async () => {
        fireEvent.click(checkBtn)
        fireEvent.click(checkBtn)
    })
    assert.equal(calls.length, 1)

    // Switching server while in flight prevents stale cooldown note from leaking onto the new server
    ui.rerender(createElement(StructureSection, { ...props(convex), serverId: "99" }))
    await act(async () => {
        resolveFirst({ status: "cooldown", retryAfterMs: 4000 })
    })
    assert.equal(ui.queryByText("Checked just now"), null)
    assert.equal(ui.queryByRole("alert"), null)
})

test("Closed-threads loading disables concurrent channel requests and clears after the 10s safety timeout", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] })
    const { calls, convex } = client(view({ read: { ...view().read!, readAt: Date.now() - 10_000 } }))
    const ui = render(createElement(StructureSection, props(convex)))
    await act(async () => {})

    await selectRow(ui, "201")
    const generalLoadBtn = ui.getByRole("button", { name: "Show closed threads of general" }) as HTMLButtonElement
    await act(async () => {
        fireEvent.click(generalLoadBtn)
    })
    assert.equal(generalLoadBtn.disabled, true)
    assert.equal(calls.filter(([name]) => name === "structure:threads").length, 1)

    // Switching to another text channel keeps Load closed threads disabled while general is loading
    await selectRow(ui, "300")
    const welcomeLoadBtn = ui.getByRole("button", { name: "Show closed threads of welcome" }) as HTMLButtonElement
    assert.equal(welcomeLoadBtn.disabled, true)

    // After the 10s safety timeout, Loading clears so the control is never stuck
    await act(async () => {
        context.mock.timers.tick(10_000)
    })
    assert.equal(welcomeLoadBtn.disabled, false)
})

test("Channel tree remains reachable via Tab when the selected row is hidden by search, collapse, or Changes only", async () => {
    const { convex } = client(view())
    const ui = render(createElement(StructureSection, props(convex)))
    await act(async () => {})

    // Select general (201), then search for "welcome" so general is filtered out
    await selectRow(ui, "201")
    assert.equal(rowById(ui, "201").tabIndex, 0)

    const search = ui.getByRole("searchbox", { name: "Search channels" })
    await act(async () => {
        fireEvent.change(search, { target: { value: "welcome" } })
    })
    assert.deepEqual(treeNames(ui), ["welcome"])
    assert.equal(rowById(ui, "300").tabIndex, 0)

    // Clear search and collapse Chat so selected general is hidden inside a collapsed category
    await act(async () => {
        fireEvent.change(search, { target: { value: "" } })
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Collapse category Chat" }))
    })
    assert.equal(rowById(ui, "200").tabIndex, 0)

    // Expand Chat, rename welcome, select general (unchanged), and enable Changes only
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Expand category Chat" }))
    })
    await selectRow(ui, "300")
    await act(async () => {
        fireEvent.change(ui.getByRole("textbox", { name: "Name of text welcome" }), { target: { value: "lobby" } })
    })
    await selectRow(ui, "201")
    await act(async () => {
        fireEvent.click(ui.getByRole("checkbox", { name: /Changes only/ }))
    })
    assert.deepEqual(treeNames(ui), ["lobby"])
    assert.equal(rowById(ui, "300").tabIndex, 0)
})

test("The stacked inspector returns focus to the selected channel without losing its staged name", async () => {
    const { convex } = client(view())
    const ui = render(createElement(StructureSection, props(convex)))
    await act(async () => {})
    const back = ui.getByRole("button", { name: "Back to channels" })
    back.style.setProperty("--stacked-inspector", "1")
    await selectRow(ui, "201")
    assert.equal(document.activeElement, back)
    fireEvent.change(ui.getByRole("textbox", { name: "Name of text general" }), { target: { value: "lobby" } })
    fireEvent.click(back)
    assert.equal(document.activeElement, rowById(ui, "201"))
    assert.ok(treeNames(ui).includes("lobby"))
})
