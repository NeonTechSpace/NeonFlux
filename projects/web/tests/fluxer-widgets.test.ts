import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import type {
    DashboardConfigurationFamily,
    DashboardConfigurationOperationMap,
} from "@neonflux/backend/dashboard-contracts"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import { CounterSettings, counterChannelGlyphKind } from "../src/counter-settings.tsx"
import { MemberListSettings, readableRoleColor, reorderMemberList } from "../src/memberlist-settings.tsx"
import { SidebarSettings } from "../src/sidebar-settings.tsx"
import { StickySettings } from "../src/sticky-settings.tsx"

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
    roles: [
        { id: "2", name: "@everyone", position: 0, hoist: false, hoistPosition: null },
        { id: "40", name: "Admins", position: 20, hoist: true, hoistPosition: 50, color: 0xff6b9e },
        { id: "41", name: "Moderators", position: 15, hoist: true, hoistPosition: null },
        { id: "42", name: "Helpers", position: 5, hoist: true, hoistPosition: null },
    ],
    channels: [
        { id: "789", name: "Info", type: 4 },
        { id: "123", name: "general", type: 0, parentId: "789" },
        { id: "124", name: "news", type: 5, parentId: "789" },
        { id: "125", name: "Members", type: 2, parentId: "789" },
        { id: "126", name: "town-hall", type: 13 },
        { id: "127", name: "welcome", type: 0 },
        { id: "601", name: "NeonFlux dashboard", type: 998, parentId: "789" },
    ],
}

const templates = [
    { kind: "template" as const, name: "welcome", revision: 2 },
    { kind: "template" as const, name: "farewell", revision: 1 },
]

function setup<F extends DashboardConfigurationFamily>(
    component: (props: ConfigSectionProps<F>) => unknown,
    family: F,
    data: unknown,
    extra: Partial<ConfigSectionProps<F>> = {},
) {
    const calls: Array<{ operation: DashboardConfigurationOperationMap[F]; revision: number }> = []
    const props = {
        remote: { family, serverId: "2", configRevision: 4, jobs: [], data },
        connected: true,
        catalog,
        templates,
        queue: async (operation: DashboardConfigurationOperationMap[F], revision: number) => {
            calls.push({ operation, revision })
            return { queued: true, conflict: false, revision, jobId: "job1" }
        },
        ...extra,
    } as unknown as ConfigSectionProps<F>
    return { ui: render(createElement(component as never, props as never)), calls }
}

const section = (ui: ReturnType<typeof render>, name: string) => within(ui.getByRole("region", { name, hidden: true }))

const pick = (form: ReturnType<typeof within>, label: string, value: string) => {
    const picker = form.getByRole("combobox", { name: label, hidden: true })
    fireEvent.change(picker, { target: { value } })
    fireEvent.keyDown(picker, { key: "Enter" })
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

test("Member list preview renders Fluxer role groups with colors, sample members, and drag-and-drop reordering", async () => {
    assert.deepEqual(reorderMemberList(["40", "41", "42"], "42", "40", "before"), ["42", "40", "41"])
    assert.deepEqual(reorderMemberList(["40", "41", "42"], "40", "42", "after"), ["41", "42", "40"])
    assert.deepEqual(reorderMemberList(["40", "41", "42"], "40", "40", "before"), ["40", "41", "42"])

    const { ui, calls } = setup(MemberListSettings, "memberlist", {})
    const form = section(ui, "Display order")
    const items = within(form.getByRole("list")).getAllByRole("listitem")
    assert.equal(items.length, 3)
    assert.equal(items[0]?.style.getPropertyValue("--fx-role-color"), "#ff6b9e")
    const groups = () =>
        [...ui.container.querySelectorAll(".fx-memberlist-role")].map((group) => group.textContent?.split(" · ")[0])
    assert.deepEqual(groups(), ["Admins", "Moderators", "Helpers"])

    const dragged = items[2]!
    const target = items[0]!
    fireEvent.dragStart(dragged)
    fireEvent.dragOver(target)
    assert.equal(target.getAttribute("data-drop-edge"), "before")
    fireEvent.drop(target)
    fireEvent.dragEnd(dragged)
    // The member list beside it follows before anything is saved
    assert.deepEqual(groups(), ["Helpers", "Admins", "Moderators"])

    await submit(form)
    assert.deepEqual(calls, [{ operation: { type: "set", roleIds: ["42", "40", "41"] }, revision: 4 }])
})

test("Member list dark role color helper lifts very dark Fluxer colors while preserving bright accents", () => {
    assert.equal(readableRoleColor("#ff6b9e"), "#ff6b9e")
    const liftedBlack = readableRoleColor("#010101")
    const liftedCharcoal = readableRoleColor("#0a0a0a")
    assert.notEqual(liftedBlack, "#010101")
    assert.notEqual(liftedCharcoal, "#0a0a0a")
    assert.match(liftedBlack, /^#[0-9a-f]{6}$/)
    assert.ok(Number.parseInt(liftedBlack.slice(1, 3), 16) > 100)

    const darkCatalog = {
        ...catalog,
        roles: [
            { id: "2", name: "@everyone", position: 0, hoist: false, hoistPosition: null },
            { id: "44", name: "Shadow", position: 10, hoist: true, hoistPosition: 10, color: 0x010101 },
        ],
    } as unknown as ConfigSectionProps<"memberlist">["catalog"]
    const { ui } = setup(MemberListSettings, "memberlist", {}, { catalog: darkCatalog })
    const item = ui.container.querySelector<HTMLLIElement>(".order-row")
    assert.equal(item?.style.getPropertyValue("--fx-role-color"), liftedBlack)
})

test("Sticky settings show the text right above the channel's message box for both existing and new stickies", async () => {
    const existing = {
        channelId: "123",
        content: "Read **#rules** before posting",
        intervalSeconds: 45,
        messageId: "900",
        revision: 2,
        updatedAt: 1,
    }
    const { ui } = setup(StickySettings, "sticky", { stickies: [existing] })
    const item = ui.getByText("#general").closest("details")!
    await act(async () => {
        item.open = true
        fireEvent(item, new window.Event("toggle"))
    })
    const editForm = section(ui, "Sticky in general")
    const editPreview = editForm.getByRole("region", { name: "Message preview", hidden: true })
    assert.equal(editPreview.querySelector("strong")?.textContent, "#rules")
    assert.equal(editPreview.querySelector(".fx-composer")?.textContent, "Message #general")
    assert.equal((editForm.getByLabelText("Seconds") as HTMLInputElement).value, "45")
    fireEvent.change(editForm.getByLabelText("Sticky text"), { target: { value: "Updated sticky notice" } })
    assert.match(editPreview.textContent ?? "", /Updated sticky notice/)

    const addForm = section(ui, "Add sticky message")
    pick(addForm, "Channel", "news")
    fireEvent.change(addForm.getByLabelText("Sticky text"), { target: { value: "Announcements stay below" } })
    const addPreview = addForm.getByRole("region", { name: "Message preview", hidden: true })
    assert.match(addPreview.textContent ?? "", /Announcements stay below/)
    assert.equal(addPreview.querySelector(".fx-composer")?.textContent, "Message #news")
})

test("Sidebar settings render live Fluxer sidebar link previews with category headers", () => {
    const empty = setup(SidebarSettings, "sidebar", { link: null })
    const addForm = section(empty.ui, "Dashboard link")
    const addSnippet = empty.ui.container.querySelector(".fx-sidebar-snippet")!
    assert.equal(addSnippet.querySelector(".fx-sidebar-glyph")?.getAttribute("data-glyph"), "link")
    assert.equal(addSnippet.querySelector(".fx-sidebar-channel-name")?.textContent, "NeonFlux dashboard")
    assert.equal(addSnippet.querySelector(".fx-sidebar-category"), null)

    fireEvent.change(addForm.getByLabelText("Name"), { target: { value: "Control panel" } })
    pick(addForm, "Category", "Info")
    assert.equal(addSnippet.querySelector(".fx-sidebar-channel-name")?.textContent, "Control panel")
    assert.equal(addSnippet.querySelector(".fx-sidebar-category-name")?.textContent, "Info")
    assert.equal(addSnippet.querySelector(".fx-sidebar-cat-glyph")?.getAttribute("data-glyph"), "category")
    assert.ok(addSnippet.querySelector(".fx-sidebar-channel--nested"))
    cleanup()

    const existing = setup(SidebarSettings, "sidebar", { link: { channelId: "601", revision: 1, updatedAt: 1 } })
    const renameForm = section(existing.ui, "Dashboard link")
    const snippet = existing.ui.container.querySelector(".fx-sidebar-snippet")
    assert.equal(snippet?.querySelector(".fx-sidebar-category-name")?.textContent, "Info")

    fireEvent.change(renameForm.getByLabelText("Name"), { target: { value: "Staff hub" } })
    assert.equal(snippet?.querySelector(".fx-sidebar-channel-name")?.textContent, "Staff hub")
})

test("Counter settings render live Fluxer sidebar previews with accurate channel glyphs and example counts", async () => {
    assert.equal(counterChannelGlyphKind(0), "text")
    assert.equal(counterChannelGlyphKind(2), "voice")
    assert.equal(counterChannelGlyphKind(4), "category")
    assert.equal(counterChannelGlyphKind(5), "announcement")
    assert.equal(counterChannelGlyphKind(13), "stage")

    const at = Date.parse("2026-10-01T12:30:00Z")
    const { ui } = setup(CounterSettings, "counters", {
        enabled: true,
        counters: [{ channelId: "125", kind: "members", template: "Members: {count}", enabled: true, createdAt: at }],
    })

    const item = ui.container.querySelector("details.item") as HTMLDetailsElement
    await act(async () => {
        item.open = true
        fireEvent(item, new window.Event("toggle"))
    })
    const editForm = section(ui, "Name of Members"),
        editList = editForm.getByRole("img", { name: /^Channel list/, hidden: true })
    assert.equal(editList.querySelector(".fx-sidebar-glyph")?.getAttribute("data-glyph"), "voice")
    assert.equal(editList.querySelector(".fx-sidebar-category-name")?.textContent, "Info")
    assert.equal(editList.querySelector(".fx-sidebar-channel-name")?.textContent, "Members: 1248")
    fireEvent.change(editForm.getByLabelText(/^Channel name/), { target: { value: "Community" } })
    assert.ok(editForm.getByText(/Add \{count\}/))

    const addForm = section(ui, "Add a counter"),
        addList = addForm.getByRole("img", { name: /^Channel list/, hidden: true })
    pick(addForm, "Channel to rename", "town-hall")
    fireEvent.change(addForm.getByLabelText(/^Channel name/), { target: { value: "Listeners: {count}" } })
    assert.equal(addList.querySelector(".fx-sidebar-glyph")?.getAttribute("data-glyph"), "stage")
    assert.equal(addList.querySelector(".fx-sidebar-channel-name")?.textContent, "Listeners: 1248")

    fireEvent.click(addForm.getByRole("radio", { name: "Members with a role", hidden: true }))
    pick(addForm, "Role", "Admins")
    fireEvent.change(addForm.getByLabelText(/^Channel name/), { target: { value: "Admins: {count}" } })
    assert.equal(addList.querySelector(".fx-sidebar-channel-name")?.textContent, "Admins: 42")

    pick(addForm, "Channel to rename", "Info")
    assert.equal(addList.querySelector(".fx-sidebar-glyph")?.getAttribute("data-glyph"), "category")
    assert.ok(addList.querySelector(".fx-sidebar-category--active"))
})
