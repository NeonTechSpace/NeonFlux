import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import { getFunctionName } from "convex/server"
import type { ConvexReactClient } from "convex/react"
import {
    MCP_ALLOWED_FAMILIES,
    MCP_BLOCKED_FAMILIES,
    MCP_NO_EXPIRY,
    type DashboardMcpView,
    type McpChannelFilterMode,
    type McpTokenCreateResult,
    type McpTokenScope,
    type McpTokenSummary,
} from "@neonflux/contracts/mcp"
import type { SectionProps } from "../src/dashboard-sections.tsx"
import { McpSection } from "../src/mcp-settings.tsx"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://dashboard.example.test" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
const { render, fireEvent, cleanup, act, within } = await import("@testing-library/react")
afterEach(cleanup)

const FUTURE = Date.now() + 30 * 24 * 60 * 60 * 1000
const PAST = Date.now() - 24 * 60 * 60 * 1000

const sampleToken = (overrides: Partial<McpTokenSummary> = {}): McpTokenSummary => ({
    id: "tok_1",
    name: "Inspector",
    tokenPrefix: "nf_mcp_1111",
    scope: "read",
    readMessages: false,
    channelFilterMode: "allowlist",
    channelIds: [],
    createdByUserId: "20",
    createdByUserName: "Manager",
    createdAt: Date.UTC(2026, 5, 1, 12, 0),
    expiresAt: FUTURE,
    ...overrides,
})

interface CreateCall {
    sessionToken: string
    serverId: string
    name: string
    scope: McpTokenScope
    ttlDays: number | null
    readMessages: boolean
    channelFilterMode?: McpChannelFilterMode
    channelIds?: string[]
}

interface RevokeCall {
    sessionToken: string
    serverId: string
    tokenId: string
}

function setup(options: { tokens?: McpTokenSummary[]; connected?: boolean; rejectRename?: boolean } = {}) {
    const tokens = options.tokens ?? []
    const createCalls: CreateCall[] = []
    const revokeCalls: RevokeCall[] = []
    const renameCalls: (RevokeCall & { name: string })[] = []
    const rollCalls: (RevokeCall & { ttlDays: number | null })[] = []
    let notify = () => {}
    let view: DashboardMcpView = {
        serverId: "2",
        tokens,
        allowedFamilies: MCP_ALLOWED_FAMILIES,
        blockedFamilies: MCP_BLOCKED_FAMILIES,
    }
    const client = {
        watchQuery: (ref: unknown) => {
            assert.equal(getFunctionName(ref as never), "dashboardMcp:list")
            return {
                localQueryResult: () => view,
                onUpdate: (callback: () => void) => {
                    notify = callback
                    return () => {}
                },
            }
        },
        action: async (ref: unknown, args: Record<string, unknown>) => {
            const name = getFunctionName(ref as never)
            if (name === "dashboardMcp:create") {
                const call = args as unknown as CreateCall
                createCalls.push(call)
                const created: McpTokenCreateResult = {
                    token: `nf_mcp_${"a".repeat(64)}`,
                    record: sampleToken({
                        id: `tok_new_${createCalls.length}`,
                        name: call.name,
                        tokenPrefix: "nf_mcp_aaaa",
                        scope: call.scope,
                        readMessages: call.readMessages,
                        channelFilterMode: call.channelFilterMode ?? "allowlist",
                        channelIds: call.channelIds ?? [],
                    }),
                }
                return created
            }
            if (name === "dashboardMcp:rename") {
                const call = args as unknown as RevokeCall & { name: string }
                renameCalls.push(call)
                if (options.rejectRename) throw new Error("Offline")
                view = {
                    ...view,
                    tokens: view.tokens.map((row) => (row.id === call.tokenId ? { ...row, name: call.name } : row)),
                }
                notify()
                return
            }
            if (name === "dashboardMcp:roll") {
                const call = args as unknown as RevokeCall & { ttlDays: number | null }
                rollCalls.push(call)
                const old = view.tokens.find((row) => row.id === call.tokenId)!
                const record = { ...old, id: "tok_rolled", tokenPrefix: "nf_mcp_bbbb", expiresAt: MCP_NO_EXPIRY }
                view = {
                    ...view,
                    tokens: view.tokens.flatMap((row) =>
                        row === old ? [record, { ...old, revokedAt: Date.now() }] : [row],
                    ),
                }
                notify()
                return { token: `nf_mcp_${"b".repeat(64)}`, record } satisfies McpTokenCreateResult
            }
            if (name === "dashboardMcp:revoke") {
                revokeCalls.push(args as unknown as RevokeCall)
                return { revoked: true }
            }
            throw new Error(`Unexpected action ${name}`)
        },
    } as unknown as ConvexReactClient

    const props: SectionProps = {
        section: "mcp",
        client,
        sessionToken: "synthetic-session",
        serverId: "2",
        userId: "20",
        connected: options.connected ?? true,
        catalog: {
            serverId: "2",
            channels: [
                { id: "90", name: "Community", type: 4 },
                { id: "100", name: "general", type: 0 },
                { id: "101", name: "announcements", type: 5 },
                { id: "102", name: "voice-lobby", type: 2 },
            ],
            roles: [{ id: "40", name: "Member", position: 1, hoist: false, hoistPosition: null }],
        },
        catalogLoading: false,
        catalogError: false,
        refreshCatalog: () => {},
        sectionHref: (section) => `/servers/2/${section}`,
        openSection: () => {},
    }

    return { ui: render(createElement(McpSection, props)), createCalls, revokeCalls, renameCalls, rollCalls }
}

test("A new key starts as one that only looks, with the three kinds side by side and what none of them gets in a fold", () => {
    const { ui } = setup()
    const group = ui.getByRole("radiogroup", { name: "What it may do" })
    const radios = within(group).getAllByRole("radio") as HTMLButtonElement[]
    assert.equal(radios.length, 3)

    const editCard = within(group).getByRole("radio", { name: /^Change settings/ }) as HTMLButtonElement
    const readCard = within(group).getByRole("radio", { name: /^See settings$/ }) as HTMLButtonElement
    const messagesCard = within(group).getByRole("radio", { name: /read chat$/ }) as HTMLButtonElement

    assert.equal(editCard.getAttribute("aria-checked"), "false")
    assert.equal(readCard.getAttribute("aria-checked"), "true")
    assert.equal(messagesCard.getAttribute("aria-checked"), "false")
    assert.equal(editCard.disabled, false)
    assert.equal(readCard.disabled, false)
    assert.equal(messagesCard.disabled, false)

    // No legacy Access level select or disabled dropdown anywhere on the form
    assert.equal(ui.queryByLabelText(/Access level/i), null)
    const selects = ui.container.querySelectorAll("select")
    assert.equal(selects.length, 1)
    assert.equal(selects[0]!.disabled, false)

    // Nothing asks about channels while the key reads no chat
    assert.equal(ui.queryByRole("radiogroup", { name: "Channels it may read" }), null)

    const details = ui.getByText("What no key ever gets").closest("details")!
    assert.equal(details.open, false)
    fireEvent.click(details.querySelector("summary")!)
    assert.equal(details.open, true)
})

test("A key that may change things is created without reading chat", async () => {
    const { ui, createCalls } = setup()
    const group = ui.getByRole("radiogroup", { name: "What it may do" })
    fireEvent.click(within(group).getByRole("radio", { name: /^Change settings/ }))

    assert.equal(
        within(group)
            .getByRole("radio", { name: /^Change settings/ })
            .getAttribute("aria-checked"),
        "true",
    )
    assert.ok(ui.getByRole("button", { name: "Create key" }))
    assert.equal(ui.queryByRole("radiogroup", { name: "Channels it may read" }), null)

    fireEvent.change(ui.getByLabelText(/^Name/), { target: { value: "  Setup assistant  " } })
    fireEvent.change(ui.getByLabelText("Works for"), { target: { value: "60" } })
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Create key" }).closest("form")!)
    })

    assert.deepEqual(createCalls, [
        {
            sessionToken: "synthetic-session",
            serverId: "2",
            name: "Setup assistant",
            scope: "read-write",
            ttlDays: 60,
            readMessages: false,
        },
    ])
})

test("A key only looks unless something else is chosen", async () => {
    const { ui, createCalls } = setup()
    fireEvent.change(ui.getByLabelText(/^Name/), { target: { value: "Health inspector" } })
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Create key" }).closest("form")!)
    })

    assert.deepEqual(createCalls, [
        {
            sessionToken: "synthetic-session",
            serverId: "2",
            name: "Health inspector",
            scope: "read",
            ttlDays: 30,
            readMessages: false,
        },
    ])
})

test("A key that reads chat asks for its channels and is created with exactly them", async () => {
    const { ui, createCalls } = setup()
    const group = ui.getByRole("radiogroup", { name: "What it may do" })
    fireEvent.click(within(group).getByRole("radio", { name: /read chat$/ }))

    assert.ok(ui.getByRole("button", { name: "Create key" }))
    const filterGroup = ui.getByRole("radiogroup", { name: "Channels it may read" })
    assert.equal(within(filterGroup).getByRole("radio", { name: "Only these" }).getAttribute("aria-checked"), "true")
    fireEvent.click(within(filterGroup).getByRole("radio", { name: "All but these" }))
    assert.equal(within(filterGroup).getByRole("radio", { name: "All but these" }).getAttribute("aria-checked"), "true")

    const pickerInput = ui.getByLabelText("Channels and categories it may not read")
    fireEvent.focus(pickerInput)
    fireEvent.change(pickerInput, { target: { value: "general" } })
    fireEvent.click(ui.getByRole("option", { name: "#general" }))

    fireEvent.change(ui.getByLabelText(/^Name/), { target: { value: "Chat reader" } })
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Create key" }).closest("form")!)
    })

    assert.deepEqual(createCalls, [
        {
            sessionToken: "synthetic-session",
            serverId: "2",
            name: "Chat reader",
            scope: "read",
            ttlDays: 30,
            readMessages: true,
            channelFilterMode: "denylist",
            channelIds: ["100"],
        },
    ])

    // Switching back to a key without chat hides the channels again
    cleanup()
    const again = setup().ui
    fireEvent.click(again.getByRole("radio", { name: /read chat$/ }))
    assert.ok(again.getByRole("radiogroup", { name: "Channels it may read" }))
    fireEvent.click(again.getByRole("radio", { name: /^Change settings/ }))
    assert.equal(again.queryByRole("radiogroup", { name: "Channels it may read" }), null)
})

test("A new key shows once with ways to copy it, every key says what it may do, and removing one needs a confirmation", async (context) => {
    const copiedValues: string[] = []
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard")
    Object.defineProperty(navigator, "clipboard", {
        value: {
            writeText: async (text: string) => {
                copiedValues.push(text)
            },
        },
        configurable: true,
    })
    context.after(() => {
        if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard)
        else Reflect.deleteProperty(navigator, "clipboard")
    })

    const { ui, revokeCalls } = setup({
        tokens: [
            sampleToken({ id: "tok_rw", name: "Config bot", scope: "read-write", readMessages: false }),
            sampleToken({
                id: "tok_msg_all",
                name: "All chat",
                scope: "read",
                readMessages: true,
                channelFilterMode: "allowlist",
                channelIds: [],
            }),
            sampleToken({
                id: "tok_msg_wl",
                name: "Allowed chat",
                scope: "read",
                readMessages: true,
                channelFilterMode: "allowlist",
                channelIds: ["100"],
            }),
            sampleToken({
                id: "tok_msg_bl",
                name: "Filtered chat",
                scope: "read",
                readMessages: true,
                channelFilterMode: "denylist",
                channelIds: ["100", "101"],
                expiresAt: PAST,
            }),
        ],
    })

    // Every key says what it may do and where it reads, in words
    const tokensRegion = within(ui.getByRole("region", { name: "Keys for this server" }))
    const says = (name: string) => tokensRegion.getByText(name).nextElementSibling!.textContent!
    assert.match(says("Config bot"), /^Change settings and send messages, made by .*, ends /)
    assert.match(says("All chat"), /^See settings and read chat in every channel, made by .*, ends /)
    assert.match(says("Allowed chat"), /^See settings and read chat in 1 channel, made by .*, ends /)
    assert.match(says("Filtered chat"), /^See settings and read chat except in 2 channels, made by .*, ended /)

    // Create a token and inspect the one-time reveal card
    fireEvent.change(ui.getByLabelText(/^Name/), { target: { value: "Laptop" } })
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Create key" }).closest("form")!)
    })

    const revealCard = within(ui.getByRole("status"))
    const rawToken = `nf_mcp_${"a".repeat(64)}`
    assert.equal((revealCard.getByLabelText("The new key") as HTMLInputElement).value, rawToken)
    assert.equal(document.activeElement, revealCard.getByLabelText("The new key"))
    assert.ok(revealCard.getByRole("button", { name: "Copy key" }))
    assert.ok(revealCard.getByRole("button", { name: "Copy the JSON" }))
    assert.ok(revealCard.getByRole("button", { name: "Copy the address" }))

    await act(async () => {
        fireEvent.click(revealCard.getByRole("button", { name: "Copy key" }))
    })
    assert.deepEqual(copiedValues, [rawToken])

    fireEvent.click(revealCard.getByRole("button", { name: "I saved it" }))
    assert.equal(ui.queryByRole("status"), null)
    assert.equal(ui.container.innerHTML.includes(rawToken), false)

    assert.equal(ui.getAllByRole("region")[0], ui.getByRole("region", { name: "Keys for this server" }))
    assert.equal(tokensRegion.getByText("Filtered chat").closest("details")?.open, false)
    // Only an explicit confirmation for the selected token revokes it
    const revokeButtons = tokensRegion.getAllByRole("button", { name: "Remove" })
    assert.equal(revokeButtons.length, 3)
    fireEvent.click(revokeButtons[0]!)
    assert.deepEqual(revokeCalls, [])
    const confirmation = tokensRegion.getByRole("group", { name: "Remove Config bot" })
    assert.equal(document.activeElement, within(confirmation).getByRole("button", { name: "Cancel" }))
    fireEvent.keyDown(confirmation, { key: "Escape" })
    assert.deepEqual(revokeCalls, [])
    assert.equal(document.activeElement, tokensRegion.getAllByRole("button", { name: "Remove" })[0])
    fireEvent.click(tokensRegion.getAllByRole("button", { name: "Remove" })[0]!)
    await act(async () => {
        fireEvent.click(tokensRegion.getByRole("button", { name: "Remove the key" }))
    })
    assert.deepEqual(revokeCalls, [{ sessionToken: "synthetic-session", serverId: "2", tokenId: "tok_rw" }])
})

test("The list says when a key is refused because its creator no longer manages the server, and the key can be removed", () => {
    const { ui } = setup({
        tokens: [
            sampleToken({ id: "tok_ok", name: "Working" }),
            sampleToken({ id: "tok_refused", name: "Refused", creatorManages: false }),
            sampleToken({ id: "tok_ended", name: "Ended", creatorManages: false, expiresAt: PAST }),
        ],
    })
    const note = "Its creator no longer manages this server"
    assert.equal(ui.getAllByText(note).length, 1)
    const row = ui.getByText(note).closest("li")!
    assert.ok(within(row).getByText("Refused"))
    assert.ok(within(row).getByRole("button", { name: "Remove" }))
})

test("An empty channel selection needs explicit consent for all readable channels, even after changing filters", async () => {
    const { ui, createCalls } = setup()
    fireEvent.click(ui.getByRole("radio", { name: "See settings and read chat" }))
    fireEvent.change(ui.getByLabelText(/^Name/), { target: { value: "Chat" } })
    const submit = ui.getByRole("button", { name: "Create key" }) as HTMLButtonElement
    const consent = () => ui.getByRole("checkbox", { name: /^Let it read every channel/ })
    assert.equal(submit.disabled, true)
    fireEvent.submit(submit.form!)
    assert.equal(createCalls.length, 0)
    fireEvent.click(consent())
    assert.equal(submit.disabled, false)
    fireEvent.click(ui.getByRole("radio", { name: "All but these" }))
    assert.equal(submit.disabled, true)
    fireEvent.click(consent())
    await act(async () => {
        fireEvent.submit(submit.form!)
    })
    assert.deepEqual(createCalls, [
        {
            sessionToken: "synthetic-session",
            serverId: "2",
            name: "Chat",
            scope: "read",
            readMessages: true,
            channelFilterMode: "denylist",
            channelIds: [],
            ttlDays: 30,
        },
    ])
    assert.equal(submit.disabled, true)
})

test("A key needs a name, and the arrow keys move between the kinds", async () => {
    const { ui, createCalls } = setup()
    fireEvent.change(ui.getByLabelText(/^Name/), { target: { value: "   " } })
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Create key" }).closest("form")!)
    })
    assert.equal(createCalls.length, 0)
    assert.equal(ui.getByRole("alert").textContent, "Give the key a name first")

    const group = ui.getByRole("radiogroup", { name: "What it may do" })
    const readCard = within(group).getByRole("radio", { name: /^See settings$/ })
    fireEvent.keyDown(readCard, { key: "ArrowRight" })
    assert.equal(
        within(group)
            .getByRole("radio", { name: /read chat$/ })
            .getAttribute("aria-checked"),
        "true",
    )
    fireEvent.keyDown(within(group).getByRole("radio", { name: /read chat$/ }), { key: "ArrowLeft" })
    assert.equal(
        within(group)
            .getByRole("radio", { name: /^See settings$/ })
            .getAttribute("aria-checked"),
        "true",
    )
})

test("Rolling asks first, offers to drop the expiry and shows the new key once", async () => {
    const { ui, rollCalls } = setup({
        tokens: [sampleToken({ createdAt: Date.now() - 1000, expiresAt: Date.now() + 90 * 86400000 })],
    })
    const says = () => ui.getAllByText("Inspector").at(0)!.nextElementSibling!.textContent!
    assert.match(says(), /, ends /)
    fireEvent.click(ui.getByRole("button", { name: "Roll" }))
    const dialog = within(ui.getByRole("group", { name: "Roll Inspector" }))
    assert.equal(document.activeElement, dialog.getByRole("button", { name: "Cancel" }))
    // It starts with how long the key was made for
    const lifetime = dialog.getByLabelText("Works for") as HTMLSelectElement
    assert.equal(lifetime.value, "90")
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }))
    assert.deepEqual(rollCalls, [])
    assert.equal(document.activeElement, ui.getByRole("button", { name: "Roll" }))

    fireEvent.click(ui.getByRole("button", { name: "Roll" }))
    fireEvent.change(within(ui.getByRole("group", { name: "Roll Inspector" })).getByLabelText("Works for"), {
        target: { value: "none" },
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Roll the key" }))
    })
    assert.deepEqual(rollCalls, [{ sessionToken: "synthetic-session", serverId: "2", tokenId: "tok_1", ttlDays: null }])
    const card = within(ui.getByRole("status"))
    assert.equal((card.getByLabelText("The new key") as HTMLInputElement).value, `nf_mcp_${"b".repeat(64)}`)
    assert.match(says(), /, no expiry, /)
    // Rolling again keeps the choice
    fireEvent.click(ui.getByRole("button", { name: "Roll" }))
    const again = within(ui.getByRole("group", { name: "Roll Inspector" }))
    assert.equal((again.getByLabelText("Works for") as HTMLSelectElement).value, "none")
})

test("A key can be created without an expiry", async () => {
    const { ui, createCalls } = setup()
    fireEvent.change(ui.getByLabelText(/^Name/), { target: { value: "Home server" } })
    fireEvent.change(ui.getByLabelText("Works for"), { target: { value: "none" } })
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Create key" }).closest("form")!)
    })
    assert.equal(createCalls.length, 1)
    assert.equal(createCalls[0]!.ttlDays, null)
})

test("Rename selects the name of the key, cancels cleanly and saves only the trimmed name", async () => {
    const { ui, renameCalls, revokeCalls } = setup({
        tokens: [
            sampleToken({ id: "old", expiresAt: PAST }),
            sampleToken({ id: "revoked", revokedAt: PAST }),
            sampleToken(),
        ],
    })
    const rename = () => ui.getByRole("button", { name: "Rename" })
    fireEvent.click(rename())
    const input = ui.getByLabelText("Name of the key") as HTMLInputElement
    assert.equal(input.value, "Inspector")
    assert.equal(document.activeElement, input)
    const save = () => ui.getByRole("button", { name: "Save" }) as HTMLButtonElement
    assert.ok(save().disabled)
    fireEvent.change(input, { target: { value: "  " } })
    assert.ok(save().disabled)
    fireEvent.submit(input.form!)
    fireEvent.keyDown(input, { key: "Escape" })
    assert.equal(document.activeElement, rename())
    assert.equal(renameCalls.length, 0)
    fireEvent.click(rename())
    fireEvent.change(ui.getByLabelText("Name of the key"), { target: { value: "  Desktop  " } })
    await act(async () => {
        fireEvent.click(save())
    })
    assert.deepEqual(renameCalls, [
        { sessionToken: "synthetic-session", serverId: "2", tokenId: "tok_1", name: "Desktop" },
    ])
    assert.equal(revokeCalls.length, 0)
    assert.ok(ui.getByText("Desktop"))
    assert.equal(document.activeElement, rename())
})

test("A failed rename keeps the draft and the error in its row until it is cancelled", async () => {
    const { ui } = setup({ tokens: [sampleToken()], rejectRename: true })
    const row = within(ui.getByText("Inspector").closest("li")!)
    fireEvent.click(row.getByRole("button", { name: "Rename" }))
    const input = row.getByLabelText("Name of the key") as HTMLInputElement
    fireEvent.change(input, { target: { value: "Desktop" } })
    await act(async () => {
        fireEvent.submit(input.form!)
    })
    assert.ok(row.getByRole("alert"))
    assert.equal(input.value, "Desktop")
    fireEvent.click(row.getByRole("button", { name: "Cancel" }))
    assert.equal(row.queryByRole("alert"), null)
    assert.ok(row.getByText("Inspector"))
})
