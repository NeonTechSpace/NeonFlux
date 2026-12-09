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
import { GreetingSettings } from "../src/greeting-settings.tsx"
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
    const list = ui.container.querySelector(".fx-memberlist-list")
    assert.ok(list)

    const items = Array.from(list.querySelectorAll<HTMLLIElement>(".fx-memberlist-group"))
    assert.equal(items.length, 3)
    assert.equal(items[0]?.style.getPropertyValue("--fx-role-color"), "#ff6b9e")
    assert.ok(items[0]?.querySelector(".fx-memberlist-avatar"))
    assert.ok(items[0]?.querySelector(".fx-memberlist-status"))
    assert.ok(items[0]?.querySelector(".fx-drag-grip"))

    const dragged = items[2]!
    const target = items[0]!
    fireEvent.dragStart(dragged)
    fireEvent.dragOver(target)
    assert.equal(target.getAttribute("data-drop-edge"), "before")
    fireEvent.drop(target)
    fireEvent.dragEnd(dragged)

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
    const item = ui.container.querySelector<HTMLLIElement>(".fx-memberlist-group")
    assert.equal(item?.style.getPropertyValue("--fx-role-color"), liftedBlack)
})

test("Greeting routes show live Fluxer message previews with channel or DM headers and placeholder pills", () => {
    const welcomeRoute = {
        revision: 2,
        enabled: true,
        timing: "join" as const,
        channelId: "127",
        templateName: "welcome",
        templateRevision: 2,
        content: {
            content: "Welcome {user.mention} to **{server.name}**!",
            embed: { title: "Hello {user.name}", description: "Posted in {channel.id}" },
        },
    }
    const dmRoute = {
        revision: 2,
        enabled: true,
        timing: "verified" as const,
        templateName: "welcome",
        templateRevision: 2,
        content: { content: "Hi {user.name}, welcome to {server.name}" },
    }
    const emptyGoodbye = { revision: 1, enabled: false, timing: "join" as const }

    const { ui } = setup(GreetingSettings, "greetings", {
        settings: {
            claimsPerMinute: 10,
            retentionDays: 180,
            routes: { welcome: welcomeRoute, dm: dmRoute, goodbye: emptyGoodbye },
        },
    })

    const welcomeForm = section(ui, "Channel welcome route")
    const welcomePreview = welcomeForm.getByRole("region", { name: "Message preview", hidden: true })
    assert.equal(welcomePreview.querySelector(".fx-preview-title")?.textContent, "welcome")
    const pills = Array.from(welcomePreview.querySelectorAll(".fx-placeholder")).map((el) => el.textContent)
    assert.deepEqual(pills, ["{user.mention}", "{server.name}", "{channel.id}"])

    pick(welcomeForm, "Channel welcome channel", "news")
    assert.equal(welcomePreview.querySelector(".fx-preview-title")?.textContent, "news")

    const dmForm = section(ui, "Direct-message welcome route")
    const dmPreview = dmForm.getByRole("region", { name: "Message preview", hidden: true })
    assert.equal(dmPreview.querySelector(".fx-preview-title")?.textContent, "Direct message")
    assert.equal(dmPreview.querySelector(".fx-channel-hash"), null)
    assert.equal(dmPreview.querySelector(".fx-preview-channel")?.textContent, "Direct message")
    assert.equal(dmPreview.querySelector(".fx-msg-time")?.textContent, "After verification")

    const goodbyeForm = section(ui, "Goodbye route")
    assert.equal(goodbyeForm.queryByRole("region", { name: "Message preview", hidden: true }), null)

    pick(welcomeForm, "Channel welcome template", "farewell")
    assert.match(
        welcomeForm.getByRole("region", { name: "Message preview", hidden: true }).textContent ?? "",
        /Save this route to preview its message here/,
    )
    cleanup()

    // Selecting a newer revision of the same template must not show stale saved content
    const newerRevision = setup(
        GreetingSettings,
        "greetings",
        {
            settings: {
                claimsPerMinute: 10,
                retentionDays: 180,
                routes: {
                    welcome: { ...welcomeRoute, templateRevision: 1 },
                    dm: emptyGoodbye,
                    goodbye: emptyGoodbye,
                },
            },
        },
        {
            templates: [{ kind: "template", name: "welcome", revision: 2 }],
        },
    )
    const revForm = section(newerRevision.ui, "Channel welcome route")
    pick(revForm, "Channel welcome template", "version 2")
    const revPreview = revForm.getByRole("region", { name: "Message preview", hidden: true })
    assert.ok(revPreview.querySelector(".fx-msg") === null)
    assert.match(revPreview.textContent ?? "", /Save this route to preview the updated message here/)
    assert.match(revForm.getByText(/Template: welcome v2/).textContent ?? "", /\(saved v1\)/)
})

test("Sticky settings show live Fluxer channel-bottom previews for both existing and new stickies", () => {
    const existing = {
        channelId: "123",
        content: "Read **#rules** before posting",
        intervalSeconds: 45,
        messageId: "900",
        revision: 2,
        updatedAt: 1,
    }
    const { ui } = setup(StickySettings, "sticky", { stickies: [existing] })

    const editForm = section(ui, "Sticky in general")
    assert.ok(editForm.getByText("Pinned to bottom of #general"))
    assert.ok(editForm.getByText("Reposts at most every 45s"))
    const editPreview = editForm.getByRole("region", { name: "Message preview", hidden: true })
    assert.equal(editPreview.classList.contains("is-embedded"), true)
    assert.equal(editPreview.querySelector(".fx-preview-chrome"), null)
    assert.equal(editPreview.querySelector("strong")?.textContent, "#rules")

    fireEvent.change(editForm.getByLabelText("Sticky text"), { target: { value: "Updated sticky notice" } })
    assert.match(editPreview.textContent ?? "", /Updated sticky notice/)

    const addForm = section(ui, "Add sticky message")
    pick(addForm, "Channel", "news")
    fireEvent.change(addForm.getByLabelText("Sticky text"), { target: { value: "Announcements stay below" } })
    fireEvent.change(addForm.getByLabelText("Repost interval in seconds"), { target: { value: "120" } })

    const addBanner = addForm.getByText("Pinned to bottom of #news")
    assert.equal(addBanner.querySelector("svg")?.getAttribute("data-glyph"), "announcement")
    assert.ok(addForm.getByText("Reposts at most every 120s"))
    assert.match(
        addForm.getByRole("region", { name: "Message preview", hidden: true }).textContent ?? "",
        /Announcements stay below/,
    )
})

test("Sidebar settings render live Fluxer sidebar link previews with category headers", () => {
    const empty = setup(SidebarSettings, "sidebar", { link: null })
    const addForm = section(empty.ui, "Add dashboard link")
    const addSnippet = empty.ui.container.querySelector(".fx-sidebar-snippet")!
    assert.equal(addSnippet.querySelector(".fx-sidebar-glyph")?.getAttribute("data-glyph"), "link")
    assert.equal(addSnippet.querySelector(".fx-sidebar-channel-name")?.textContent, "NeonFlux dashboard")
    assert.equal(addSnippet.querySelector(".fx-sidebar-category"), null)

    fireEvent.change(addForm.getByLabelText("Link name"), { target: { value: "Control panel" } })
    pick(addForm, "Category", "Info")
    assert.equal(addSnippet.querySelector(".fx-sidebar-channel-name")?.textContent, "Control panel")
    assert.equal(addSnippet.querySelector(".fx-sidebar-category-name")?.textContent, "Info")
    assert.equal(addSnippet.querySelector(".fx-sidebar-cat-glyph")?.getAttribute("data-glyph"), "category")
    assert.ok(addSnippet.querySelector(".fx-sidebar-channel--nested"))
    cleanup()

    const existing = setup(SidebarSettings, "sidebar", { link: { channelId: "601", revision: 1, updatedAt: 1 } })
    const renameForm = section(existing.ui, "Rename dashboard link")
    const snippets = existing.ui.container.querySelectorAll(".fx-sidebar-snippet")
    assert.equal(snippets.length, 2)
    assert.equal(snippets[0]?.querySelector(".fx-sidebar-category-name")?.textContent, "Info")

    fireEvent.change(renameForm.getByLabelText("Link name"), { target: { value: "Staff hub" } })
    assert.equal(snippets[1]?.querySelector(".fx-sidebar-channel-name")?.textContent, "Staff hub")
})

test("Counter settings render live Fluxer sidebar previews with accurate channel glyphs and example counts", () => {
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

    const editForm = section(ui, "Name of Members")
    const editSnippet = editForm.getByText("Fluxer sidebar preview").closest(".fx-sidebar-snippet")!
    assert.equal(editSnippet.querySelector(".fx-sidebar-glyph")?.getAttribute("data-glyph"), "voice")
    assert.equal(editSnippet.querySelector(".fx-sidebar-category-name")?.textContent, "Info")
    assert.equal(editSnippet.querySelector(".fx-sidebar-channel-name")?.textContent, "Members: 1248")

    fireEvent.change(editForm.getByLabelText("Channel name"), { target: { value: "Community" } })
    assert.ok(editForm.getByText("Add {count}"))

    const addForm = section(ui, "Add a counter")
    const addSnippet = addForm.getByText("Fluxer sidebar preview").closest(".fx-sidebar-snippet")!

    pick(addForm, "Channel to rename", "town-hall")
    fireEvent.change(addForm.getByLabelText("Channel name"), { target: { value: "Listeners: {count}" } })
    assert.equal(addSnippet.querySelector(".fx-sidebar-glyph")?.getAttribute("data-glyph"), "stage")
    assert.equal(addSnippet.querySelector(".fx-sidebar-channel-name")?.textContent, "Listeners: 1248")

    fireEvent.change(addForm.getByLabelText("Count"), { target: { value: "role" } })
    pick(addForm, "Counted role", "Admins")
    fireEvent.change(addForm.getByLabelText("Channel name"), { target: { value: "Admins: {count}" } })
    assert.equal(addSnippet.querySelector(".fx-sidebar-channel-name")?.textContent, "Admins: 42")

    pick(addForm, "Channel to rename", "Info")
    assert.equal(addSnippet.querySelector(".fx-sidebar-glyph")?.getAttribute("data-glyph"), "category")
    assert.ok(addSnippet.querySelector(".fx-sidebar-category--active"))
})
