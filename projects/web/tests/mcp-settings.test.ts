import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import { getFunctionName } from "convex/server"
import type { ConvexReactClient } from "convex/react"
import {
    MCP_ALLOWED_FAMILIES,
    MCP_BLOCKED_FAMILIES,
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
    ttlDays: number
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

    return { ui: render(createElement(McpSection, props)), createCalls, revokeCalls, renameCalls }
}

test("Renders 3 token mode radio cards with no disabled Access level dropdown and collapsible capabilities", () => {
    const { ui } = setup()
    const group = ui.getByRole("radiogroup", { name: "Token access mode" })
    const radios = within(group).getAllByRole("radio") as HTMLButtonElement[]
    assert.equal(radios.length, 3)

    const editCard = within(group).getByRole("radio", { name: /Read and edit/i }) as HTMLButtonElement
    const readCard = within(group).getByRole("radio", { name: /Read only/i }) as HTMLButtonElement
    const messagesCard = within(group).getByRole("radio", { name: /Read settings and chat/i }) as HTMLButtonElement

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

    // Default submit button clearly matches Read only mode, and message filter stays hidden
    assert.ok(ui.getByRole("button", { name: "Create read-only token" }))
    assert.equal(ui.queryByRole("radiogroup", { name: "Channel filter mode" }), null)

    const details = ui.getByText("What MCP tokens can and cannot access").closest("details")!
    assert.equal(details.open, false)
    fireEvent.click(details.querySelector("summary")!)
    assert.equal(details.open, true)
})

test("Selecting Read and edit updates submit label and submits read-write without message reading", async () => {
    const { ui, createCalls } = setup()
    const group = ui.getByRole("radiogroup", { name: "Token access mode" })
    fireEvent.click(within(group).getByRole("radio", { name: /Read and edit/i }))

    assert.equal(
        within(group)
            .getByRole("radio", { name: /Read and edit/i })
            .getAttribute("aria-checked"),
        "true",
    )
    assert.ok(ui.getByRole("button", { name: "Create read-and-edit token" }))
    assert.equal(ui.queryByRole("radiogroup", { name: "Channel filter mode" }), null)

    fireEvent.change(ui.getByLabelText(/^Label/), { target: { value: "  Setup assistant  " } })
    fireEvent.change(ui.getByLabelText("Expires after"), { target: { value: "60" } })
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Create read-and-edit token" }).closest("form")!)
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

test("Default Read only mode submits read scope with readMessages false", async () => {
    const { ui, createCalls } = setup()
    fireEvent.change(ui.getByLabelText(/^Label/), { target: { value: "Health inspector" } })
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Create read-only token" }).closest("form")!)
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

test("Selecting Read settings and chat reveals channel choices and submits a filtered read token", async () => {
    const { ui, createCalls } = setup()
    const group = ui.getByRole("radiogroup", { name: "Token access mode" })
    fireEvent.click(within(group).getByRole("radio", { name: /Read settings and chat/i }))

    assert.ok(ui.getByRole("button", { name: "Create message-reading token" }))
    const filterGroup = ui.getByRole("radiogroup", { name: "Channel filter mode" })
    assert.equal(within(filterGroup).getByRole("radio", { name: "Only selected" }).getAttribute("aria-checked"), "true")
    fireEvent.click(within(filterGroup).getByRole("radio", { name: "Except selected" }))
    assert.equal(
        within(filterGroup).getByRole("radio", { name: "Except selected" }).getAttribute("aria-checked"),
        "true",
    )

    const pickerInput = ui.getByLabelText("Channels and categories to exclude")
    fireEvent.focus(pickerInput)
    fireEvent.change(pickerInput, { target: { value: "general" } })
    fireEvent.click(ui.getByRole("option", { name: "#general 100" }))

    fireEvent.change(ui.getByLabelText(/^Label/), { target: { value: "Chat reader" } })
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Create message-reading token" }).closest("form")!)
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

    // Switching back to Read and edit hides the channel filter drawer again
    fireEvent.click(within(group).getByRole("radio", { name: /Read and edit/i }))
    assert.equal(ui.queryByRole("radiogroup", { name: "Channel filter mode" }), null)
    assert.ok(ui.getByRole("button", { name: "Create read-and-edit token" }))
})

test("Reveals created token once with copy actions, dismisses cleanly, shows friendly token badges, and revokes", async (context) => {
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

    // Human-friendly labels appear instead of raw scope strings
    const tokensRegion = within(ui.getByRole("region", { name: "Tokens for this server" }))
    assert.ok(tokensRegion.getByText("Read and edit"))
    assert.equal(tokensRegion.queryByText("read-write"), null)
    assert.ok(tokensRegion.getByText("All readable channels"))
    assert.ok(tokensRegion.getByText("Only selected (1)"))
    assert.ok(tokensRegion.getByText("Except selected (2)"))

    // Create a token and inspect the one-time reveal card
    fireEvent.change(ui.getByLabelText(/^Label/), { target: { value: "Claude Desktop" } })
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Create read-only token" }).closest("form")!)
    })

    const revealCard = within(ui.getByRole("status"))
    const rawToken = `nf_mcp_${"a".repeat(64)}`
    assert.equal((revealCard.getByLabelText("New MCP bearer token") as HTMLInputElement).value, rawToken)
    assert.equal(document.activeElement, revealCard.getByLabelText("New MCP bearer token"))
    assert.ok(revealCard.getByRole("button", { name: "Copy token" }))
    assert.ok(revealCard.getByRole("button", { name: "Copy client JSON" }))
    assert.ok(revealCard.getByRole("button", { name: "Copy URL" }))

    await act(async () => {
        fireEvent.click(revealCard.getByRole("button", { name: "Copy token" }))
    })
    assert.deepEqual(copiedValues, [rawToken])

    fireEvent.click(revealCard.getByRole("button", { name: "Dismiss" }))
    assert.equal(ui.queryByRole("status"), null)

    assert.equal(ui.getAllByRole("region")[0], ui.getByRole("region", { name: "Tokens for this server" }))
    assert.equal(tokensRegion.getByText("Filtered chat").closest("details")?.open, false)
    // Only an explicit confirmation for the selected token revokes it
    const revokeButtons = tokensRegion.getAllByRole("button", { name: "Revoke" })
    assert.equal(revokeButtons.length, 3)
    fireEvent.click(revokeButtons[0]!)
    assert.deepEqual(revokeCalls, [])
    const confirmation = tokensRegion.getByRole("group", { name: "Revoke Config bot" })
    assert.equal(document.activeElement, within(confirmation).getByRole("button", { name: "Cancel" }))
    fireEvent.keyDown(confirmation, { key: "Escape" })
    assert.deepEqual(revokeCalls, [])
    assert.equal(document.activeElement, tokensRegion.getAllByRole("button", { name: "Revoke" })[0])
    fireEvent.click(tokensRegion.getAllByRole("button", { name: "Revoke" })[0]!)
    await act(async () => {
        fireEvent.click(tokensRegion.getByRole("button", { name: "Confirm revoke" }))
    })
    assert.deepEqual(revokeCalls, [{ sessionToken: "synthetic-session", serverId: "2", tokenId: "tok_rw" }])
})

test("An empty channel selection needs explicit consent for all readable channels, even after changing filters", async () => {
    const { ui, createCalls } = setup()
    fireEvent.click(ui.getByRole("radio", { name: "Read settings and chat" }))
    fireEvent.change(ui.getByLabelText(/^Label/), { target: { value: "Chat" } })
    const submit = ui.getByRole("button", { name: "Create message-reading token" }) as HTMLButtonElement
    const consent = () => ui.getByRole("checkbox", { name: /Allow all readable channels/ })
    assert.equal(submit.disabled, true)
    fireEvent.submit(submit.form!)
    assert.equal(createCalls.length, 0)
    fireEvent.click(consent())
    assert.equal(submit.disabled, false)
    fireEvent.click(ui.getByRole("radio", { name: "Except selected" }))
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

test("Rejects blank token labels and supports arrow-key navigation across token mode cards", async () => {
    const { ui, createCalls } = setup()
    fireEvent.change(ui.getByLabelText(/^Label/), { target: { value: "   " } })
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Create read-only token" }).closest("form")!)
    })
    assert.equal(createCalls.length, 0)
    assert.equal(ui.getByRole("alert").textContent, "Enter a token label first")

    const group = ui.getByRole("radiogroup", { name: "Token access mode" })
    const readCard = within(group).getByRole("radio", { name: /Read only/i })
    fireEvent.keyDown(readCard, { key: "ArrowRight" })
    assert.equal(
        within(group)
            .getByRole("radio", { name: /Read settings and chat/i })
            .getAttribute("aria-checked"),
        "true",
    )
    fireEvent.keyDown(within(group).getByRole("radio", { name: /Read settings and chat/i }), { key: "ArrowLeft" })
    assert.equal(
        within(group)
            .getByRole("radio", { name: /Read only/i })
            .getAttribute("aria-checked"),
        "true",
    )
})

test("Rename selects the active token label, cancels cleanly and saves only the trimmed name", async () => {
    const { ui, renameCalls, revokeCalls } = setup({
        tokens: [
            sampleToken({ id: "old", expiresAt: PAST }),
            sampleToken({ id: "revoked", revokedAt: PAST }),
            sampleToken(),
        ],
    })
    const rename = () => ui.getByRole("button", { name: "Rename" })
    fireEvent.click(rename())
    const input = ui.getByLabelText("Token label") as HTMLInputElement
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
    fireEvent.change(ui.getByLabelText("Token label"), { target: { value: "  Desktop  " } })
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

test("A failed rename keeps the draft and error in the token row until cancellation", async () => {
    const { ui } = setup({ tokens: [sampleToken()], rejectRename: true })
    const row = within(ui.getByText("Inspector").closest("li")!)
    fireEvent.click(row.getByRole("button", { name: "Rename" }))
    const input = row.getByLabelText("Token label") as HTMLInputElement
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
