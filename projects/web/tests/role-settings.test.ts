import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import type { ConvexReactClient } from "convex/react"
import type { DashboardRolesView } from "@neonflux/backend/dashboard-contracts"
import { DraftScopeProvider, hasRowDraft } from "../src/drafts.ts"
import { RoleSettings } from "../src/role-settings.tsx"
// Tests edit copies of contract values, whose shared types are read-only
type DeepMutable<T> = { -readonly [K in keyof T]: DeepMutable<T[K]> }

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
/** Opens a panel in the list, which mounts its forms, and returns the form that edits it */
async function openPanel(ui: ReturnType<typeof render>, name: string) {
    const item = [...ui.container.querySelectorAll<HTMLDetailsElement>("details.item")].find((details) =>
        details.querySelector("summary")?.textContent?.toLowerCase().includes(name),
    )!
    await act(async () => {
        item.open = true
        fireEvent(item, new window.Event("toggle"))
    })
    return within(ui.getByRole("region", { name: new RegExp(`^${name}$`, "i") }))
}
function choose(ui: Pick<ReturnType<typeof within>, "getByRole">, name: string, query: string) {
    const input = ui.getByRole("combobox", { name })
    fireEvent.change(input, { target: { value: query } })
    fireEvent.keyDown(input, { key: "Enter" })
}
/** The ID field of a person with roles of their own */
const person = (ui: ReturnType<typeof render>, number: number) =>
    within(ui.getByRole("group", { name: `Person ${number}`, hidden: true })).getByLabelText("Member ID")
/** Saves the form that holds the roles for newcomers */
const saveJoining = (ui: ReturnType<typeof render>) =>
    act(async () => {
        const form = within(ui.getByRole("region", { name: "Newcomers get" }))
        fireEvent.submit(form.getByRole("button", { name: "Save changes" }).closest("form")!)
    })
function snapshot(): DeepMutable<DashboardRolesView> {
    return {
        serverId: "2",
        general: { prefix: "!" },
        roles: {
            revision: 4,
            settings: {
                panelsEnabled: false,
                verificationEnabled: false,
                autoroleEnabled: false,
                humansOnly: true,
                autoroleIds: [],
                revision: 1,
            },
            panels: [],
            jobs: [],
        },
    }
}

test("A removed role panel keeps its mapping draft and blocks mutation until explicitly dismissed", async () => {
    const remote = snapshot()
    remote.roles.panels = [
        {
            name: "retained",
            kind: "reaction",
            enabled: true,
            revision: 1,
            mappings: [{ emoji: "✅", roleId: "123", prerequisiteRoleIds: [], exclusionRoleIds: [] }],
            exclusive: false,
            withdrawing: false,
        },
    ]
    const props = {
        section: "reaction" as const,
        remote,
        sessionToken: "synthetic-session",
        client: {} as ConvexReactClient,
        connected: true,
    }
    dom.window.sessionStorage.clear()
    const tree = (value: typeof remote) =>
        createElement(
            DraftScopeProvider,
            { value: { userId: "10", serverId: "2", section: "roles" } },
            createElement(RoleSettings, { ...props, remote: value }),
        )
    const ui = render(tree(remote)),
        form = await openPanel(ui, "retained")
    fireEvent.change(form.getByRole("textbox", { name: "Emoji 1" }), { target: { value: "⭐" } })
    const changed = structuredClone(remote)
    changed.roles.panels = []
    changed.roles.revision++
    await act(async () => {
        ui.rerender(tree(changed))
    })
    assert.equal((form.getByRole("textbox", { name: "Emoji 1" }) as HTMLInputElement).value, "⭐")
    assert.equal(form.getByRole("button", { name: "Save changes" }).hasAttribute("disabled"), true)
    assert.ok(ui.getByText(/deleted elsewhere.*cannot be saved/))
    fireEvent.click(ui.getByRole("button", { name: "Dismiss" }))
    assert.ok(ui.queryByRole("region", { name: "retained" }) === null)
})
test("A removed role panel without a draft leaves at once, and a kept one leaves when its draft ends", async () => {
    dom.window.sessionStorage.clear()
    const remote = snapshot()
    remote.roles.panels = ["clean", "edited"].map((name) => ({
        name,
        kind: "reaction" as const,
        enabled: true,
        revision: 1,
        mappings: [{ emoji: "✅", roleId: "123", prerequisiteRoleIds: [], exclusionRoleIds: [] }],
        exclusive: false,
        withdrawing: false,
    }))
    const tree = (value: typeof remote) =>
        createElement(
            DraftScopeProvider,
            { value: { userId: "10", serverId: "2", section: "roles" } },
            createElement(RoleSettings, {
                section: "reaction",
                remote: value,
                sessionToken: "synthetic-session",
                client: {} as ConvexReactClient,
                connected: true,
            }),
        )
    const ui = render(tree(remote)),
        edited = await openPanel(ui, "edited")
    fireEvent.change(edited.getByRole("textbox", { name: "Emoji 1" }), { target: { value: "⭐" } })
    const changed = structuredClone(remote)
    changed.roles.panels = []
    changed.roles.revision++
    await act(async () => {
        ui.rerender(tree(changed))
    })
    assert.ok(ui.queryByText("Clean") === null)
    assert.ok(ui.getByRole("region", { name: "Edited" }))
    await act(async () => {
        fireEvent.change(edited.getByRole("textbox", { name: "Emoji 1" }), { target: { value: "✅" } })
    })
    assert.ok(ui.queryByRole("region", { name: "edited" }) === null)
    assert.ok(ui.queryByRole("alert") === null)
})
test("Dismissing a removed role panel discards its stored draft", async () => {
    dom.window.sessionStorage.clear()
    const scope = { userId: "10", serverId: "2", section: "roles" }
    const remote = snapshot()
    remote.roles.panels = [
        {
            name: "retained",
            kind: "reaction",
            enabled: true,
            revision: 1,
            mappings: [{ emoji: "✅", roleId: "123", prerequisiteRoleIds: [], exclusionRoleIds: [] }],
            exclusive: false,
            withdrawing: false,
        },
    ]
    const props = {
        section: "reaction" as const,
        remote,
        sessionToken: "synthetic-session",
        client: {} as ConvexReactClient,
        connected: true,
    }
    const tree = (value: typeof remote) =>
        createElement(DraftScopeProvider, { value: scope }, createElement(RoleSettings, { ...props, remote: value }))
    const ui = render(tree(remote)),
        form = await openPanel(ui, "retained")
    fireEvent.change(form.getByRole("textbox", { name: "Emoji 1" }), { target: { value: "⭐" } })
    assert.ok(hasRowDraft(scope, "panel:retained"))
    const changed = structuredClone(remote)
    changed.roles.panels = []
    changed.roles.revision++
    await act(async () => {
        ui.rerender(tree(changed))
    })
    fireEvent.click(ui.getByRole("button", { name: "Dismiss" }))
    assert.equal(hasRowDraft(scope, "panel:retained"), false)
})
test("Autorole configuration queues a concrete native request and never claims application before a bot receipt", async () => {
    const requests: unknown[] = []
    const client = {
        action: async (_: unknown, args: unknown) => {
            requests.push(args)
            return { queued: true, conflict: false, revision: 4, jobId: "job1" }
        },
    } as unknown as ConvexReactClient
    const open = () => {
        cleanup()
        return render(
            createElement(RoleSettings, {
                section: "autorole",
                remote: snapshot(),
                sessionToken: "synthetic-session",
                client,
                connected: true,
                catalog: {
                    serverId: "2",
                    channels: [],
                    roles: [
                        { id: "123", name: "Member", position: 1 },
                        { id: "456", name: "Visitor", position: 2 },
                    ],
                },
            }),
        )
    }
    const submit = (form: ReturnType<typeof within>) =>
        act(async () => {
            fireEvent.submit(form.getByRole("button", { name: "Save changes" }).closest("form")!)
        })
    const sent = (index: number) => {
        const request = requests[index] as Record<string, unknown>
        assert.match(String(request.requestId), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
        return { ...request, requestId: undefined }
    }
    const common = {
        sessionToken: "synthetic-session",
        serverId: "2",
        section: "autorole",
        expectedRevision: 4,
        requestId: undefined,
    }
    // The switch sends only itself, whatever else the section holds
    const power = within(open().getByRole("region", { name: "Roles on joining" }))
    fireEvent.click(power.getByLabelText("Roles on joining"))
    await submit(power)
    assert.deepEqual(sent(0), {
        ...common,
        operation: { type: "settings", patch: { autoroleEnabled: true } },
        expectedBase: { autoroleEnabled: false },
    })
    const form = within(open().getByRole("region", { name: "Newcomers get" }))
    const picker = form.getByRole("combobox", { name: "Roles for new members" })
    fireEvent.change(picker, { target: { value: "mbr" } })
    fireEvent.keyDown(picker, { key: "Enter" })
    fireEvent.change(picker, { target: { value: "vstr" } })
    fireEvent.keyDown(picker, { key: "Enter" })
    await submit(form)
    assert.equal(requests.length, 2)
    assert.deepEqual(sent(1), {
        ...common,
        operation: { type: "settings", patch: { autoroleIds: ["123", "456"] } },
        expectedBase: { autoroleIds: [] },
    })
    assert.ok(form.getByText("Waiting for the bot to apply this change"))
    assert.ok(form.queryByText("Change applied") === null)
})
test("Autorole saves more than twenty default roles, as many as chat may set", async () => {
    const requests: Array<{ operation: { patch: Record<string, unknown> } }> = []
    const client = {
        action: async (_: unknown, args: (typeof requests)[number]) => {
            requests.push(args)
            return { queued: true, conflict: false, revision: 4, jobId: "job1" }
        },
    } as unknown as ConvexReactClient
    const remote = snapshot(),
        roles = Array.from({ length: 30 }, (_, i) => ({ id: String(1000 + i), name: `Role ${i}`, position: 1 }))
    remote.roles.settings.autoroleEnabled = true
    remote.roles.settings.autoroleIds = roles.map((role) => role.id)
    const ui = render(
        createElement(RoleSettings, {
            section: "autorole",
            remote,
            sessionToken: "synthetic-session",
            client,
            connected: true,
            catalog: { serverId: "2", channels: [], roles },
        }),
    )
    // Turning autorole for bots on keeps the saved list of 30, which once failed the whole form
    const form = within(ui.getByRole("region", { name: "Newcomers get" }))
    fireEvent.click(form.getByLabelText("Skip bots"))
    await saveJoining(ui)
    assert.equal(ui.queryByRole("alert")?.textContent, undefined)
    assert.equal(requests.length, 1)
    assert.deepEqual(requests[0]?.operation.patch, { humansOnly: false })
})
test("Reservations queue exact absent-user IDs and preserve role names with emoji and case", async () => {
    const requests: Array<Record<string, unknown>> = []
    const client = {
        action: async (_: unknown, args: Record<string, unknown>) => {
            requests.push(args)
            return { queued: true, conflict: false, revision: 4, jobId: "job1" }
        },
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(RoleSettings, {
            section: "autorole",
            remote: snapshot(),
            sessionToken: "synthetic-session",
            client,
            connected: true,
            catalog: { serverId: "2", channels: [], roles: [{ id: "123", name: "⭐ VIP Member", position: 1 }] },
        }),
    )
    fireEvent.click(ui.getByRole("button", { name: "Add a person", hidden: true }))
    fireEvent.change(person(ui, 1), { target: { value: "789" } })
    const picker = ui.getByRole("combobox", { name: "Roles for person 1", hidden: true })
    fireEvent.change(picker, { target: { value: "⭐ vip" } })
    fireEvent.keyDown(picker, { key: "Enter" })
    assert.ok(ui.getByRole("button", { name: "Remove ⭐ VIP Member", hidden: true }))
    await saveJoining(ui)
    assert.deepEqual(requests[0]?.operation, {
        type: "settings",
        patch: { reservations: [{ userId: "789", roleIds: ["123"] }] },
    })
    assert.ok(ui.getByText("Waiting for the bot to apply this change"))
    assert.ok(ui.queryByText("Change applied") === null)
})
test("Editing and removing existing reservations queues the updated future join mapping", async () => {
    const requests: Array<Record<string, unknown>> = []
    const remote = snapshot()
    remote.roles.settings.reservations = [
        { userId: "789", roleIds: ["123"] },
        { userId: "777", roleIds: ["456"] },
    ]
    const client = {
        action: async (_: unknown, args: Record<string, unknown>) => {
            requests.push(args)
            return { queued: true, conflict: false, revision: 4, jobId: "job1" }
        },
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(RoleSettings, {
            section: "autorole",
            remote,
            sessionToken: "synthetic-session",
            client,
            connected: true,
            catalog: {
                serverId: "2",
                channels: [],
                roles: [
                    { id: "123", name: "Member", position: 1 },
                    { id: "456", name: "VIP", position: 2 },
                ],
            },
        }),
    )
    fireEvent.change(person(ui, 1), { target: { value: "888" } })
    fireEvent.click(ui.getByRole("button", { name: "Remove person 2" }))
    assert.equal(requests.length, 0)
    await saveJoining(ui)
    assert.deepEqual((requests[0]?.operation as { patch: unknown }).patch, {
        reservations: [{ userId: "888", roleIds: ["123"] }],
    })
})
test("Reservations reject duplicate users and empty roles before a request is queued", async () => {
    const requests: unknown[] = []
    const remote = snapshot()
    remote.roles.settings.reservations = [{ userId: "789", roleIds: ["123"] }]
    const client = {
        action: async (_: unknown, args: unknown) => {
            requests.push(args)
            return { queued: true, conflict: false, revision: 4, jobId: "job1" }
        },
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(RoleSettings, {
            section: "autorole",
            remote,
            sessionToken: "synthetic-session",
            client,
            connected: true,
            catalog: { serverId: "2", channels: [], roles: [{ id: "123", name: "Member", position: 1 }] },
        }),
    )
    fireEvent.click(ui.getByRole("button", { name: "Add a person", hidden: true }))
    fireEvent.change(person(ui, 2), { target: { value: "789" } })
    await saveJoining(ui)
    assert.ok(ui.getByRole("alert").textContent?.includes("Each person can be listed once"))
    fireEvent.change(person(ui, 2), { target: { value: "999" } })
    await saveJoining(ui)
    assert.ok(ui.getByRole("alert").textContent?.includes("Choose at least one role for each person"))
    assert.equal(requests.length, 0)
})
test("Remote reservation changes preserve dirty rows until reviewed and queue against the current revision", async () => {
    const requests: Array<Record<string, unknown>> = []
    const remote = snapshot()
    remote.roles.settings.reservations = [{ userId: "789", roleIds: ["123"] }]
    const client = {
        action: async (_: unknown, args: Record<string, unknown>) => {
            requests.push(args)
            return { queued: true, conflict: false, revision: 5, jobId: "job1" }
        },
    } as unknown as ConvexReactClient
    const props = { section: "autorole" as const, remote, sessionToken: "synthetic-session", client, connected: true }
    const ui = render(createElement(RoleSettings, props))
    fireEvent.change(person(ui, 1), { target: { value: "888" } })
    const changed = structuredClone(remote)
    changed.roles.revision = 5
    changed.roles.settings.reservations = [{ userId: "999", roleIds: ["456"] }]
    ui.rerender(createElement(RoleSettings, { ...props, remote: changed }))
    assert.equal((person(ui, 1) as HTMLInputElement).value, "888")
    assert.ok(ui.getByText("Changed elsewhere"))
    assert.equal(
        (
            within(ui.getByRole("region", { name: "Newcomers get" })).getByRole("button", {
                name: "Save changes",
            }) as HTMLButtonElement
        ).disabled,
        true,
    )
    fireEvent.click(ui.getByRole("button", { name: "Keep my draft after review" }))
    await saveJoining(ui)
    assert.equal(requests[0]?.expectedRevision, 5)
    assert.deepEqual((requests[0]?.operation as { patch: { reservations: unknown } }).patch.reservations, [
        { userId: "888", roleIds: ["123"] },
    ])
})
test("A panel enable switch preserves unchanged mappings and exclusive semantics in its native operation", async () => {
    const requests: Array<Record<string, unknown>> = []
    const client = {
        action: async (_: unknown, args: Record<string, unknown>) => {
            requests.push(args)
            return { queued: true, conflict: false, revision: 4, jobId: "job1" }
        },
    } as unknown as ConvexReactClient
    const remote = snapshot()
    remote.roles.panels.push({
        name: "member",
        kind: "reaction",
        enabled: true,
        revision: 7,
        mappings: [{ emoji: "✅", roleId: "123", prerequisiteRoleIds: [], exclusionRoleIds: [] }],
        exclusive: false,
        withdrawing: false,
    })
    const ui = render(
        createElement(RoleSettings, {
            section: "reaction",
            remote,
            sessionToken: "synthetic-session",
            client,
            connected: true,
        }),
    )
    const panel = await openPanel(ui, "member")
    fireEvent.click(panel.getByLabelText("Reactions give roles"))
    await act(async () => {
        fireEvent.submit(panel.getByRole("button", { name: "Save changes" }).closest("form")!)
    })
    assert.deepEqual(requests[0]?.operation, {
        type: "panel-update",
        name: "member",
        expectedRevision: 7,
        patch: { enabled: false },
    })
    assert.equal(requests[0]?.publication, undefined)
})
test("The single verification-panel limit is reflected in the controls", () => {
    const remote = snapshot()
    remote.roles.panels.push({
        name: "verify",
        kind: "verification",
        enabled: true,
        revision: 7,
        mappings: [{ emoji: "✅", roleId: "123", prerequisiteRoleIds: [], exclusionRoleIds: [] }],
        exclusive: false,
        withdrawing: false,
    })
    const ui = render(
        createElement(RoleSettings, {
            section: "verification",
            remote,
            sessionToken: "synthetic-session",
            client: {} as ConvexReactClient,
            connected: true,
        }),
    )
    assert.ok(ui.queryByRole("button", { name: /Create (without posting|and post)/ }) === null)
    // Until the message is posted and the switch is on, the page says what is missing
    const missing = ui.getByRole("list", { name: "Still to do" })
    assert.match(missing.textContent!, /Verification is off/)
    assert.match(missing.textContent!, /Post the message/)
    assert.ok(ui.getByRole("combobox", { name: "Role 1" }))
    assert.ok(ui.queryByRole("combobox", { name: "Role 2" }) === null)
    assert.ok(ui.queryByRole("button", { name: "Add another role" }) === null)
})

test("Cloudflare starts off, can be chosen only where the host set it up, and names the guide where it is not", () => {
    // site key, backend, chosen, whether the choice is on and locked, whether something is missing and whether the guide is linked
    for (const [site, backend, chosen, on, locked, missing, guide] of [
        [false, "off", undefined, false, true, false, true],
        [true, "off", true, false, true, false, true],
        [true, "ready", undefined, false, false, false, false],
        [true, "ready", true, true, false, false, false],
        [false, "ready", undefined, false, true, false, false],
        [true, "broken", true, true, false, true, false],
        [true, "broken", false, false, true, false, false],
    ] as const) {
        const remote = snapshot()
        remote.roles.turnstile = backend
        if (chosen !== undefined) remote.roles.settings.turnstileEnabled = chosen
        remote.roles.panels.push({
            name: "verify",
            kind: "verification",
            enabled: true,
            revision: 7,
            mappings: [{ emoji: "✅", roleId: "123", prerequisiteRoleIds: [], exclusionRoleIds: [] }],
            exclusive: false,
            withdrawing: false,
        })
        const name = JSON.stringify([site, backend, chosen])
        const ui = render(
            createElement(RoleSettings, {
                section: "verification",
                remote,
                sessionToken: "synthetic-session",
                client: {} as ConvexReactClient,
                connected: true,
                turnstileSiteConfigured: site,
            }),
        )
        const cloudflare = ui.getByRole("checkbox", { name: "Ask Cloudflare too" }) as HTMLInputElement
        assert.equal(cloudflare.checked, on, name)
        assert.equal(cloudflare.disabled, locked, name)
        assert.equal(Boolean(ui.queryByText(/Cloudflare is not set up completely/)), missing, name)
        assert.equal(Boolean(ui.queryByRole("link", { name: /host sets it up/ })), guide, name)
        ui.unmount()
    }
})

test("Turning Cloudflare on saves only that", async () => {
    const requests: Array<Record<string, unknown>> = []
    const client = {
        action: async (_: unknown, args: Record<string, unknown>) => {
            requests.push(args)
            return { queued: true, conflict: false, revision: 4, jobId: "job1" }
        },
    } as unknown as ConvexReactClient
    const remote = snapshot()
    remote.roles.turnstile = "ready"
    const ui = render(
        createElement(RoleSettings, {
            section: "verification",
            remote,
            sessionToken: "synthetic-session",
            client,
            connected: true,
            turnstileSiteConfigured: true,
        }),
    )
    const cloudflare = ui.getByRole("checkbox", { name: "Ask Cloudflare too" })
    fireEvent.click(cloudflare)
    await act(async () => {
        fireEvent.submit(cloudflare.closest("form")!)
    })
    assert.equal(requests.length, 1)
    assert.deepEqual(requests[0]!.operation, { type: "settings", patch: { turnstileEnabled: true } })
    assert.deepEqual(requests[0]!.expectedBase, { turnstileEnabled: false })
})

test("The kick for not verifying starts off with 24 hours filled in, and saves only what changed", async () => {
    const requests: Array<Record<string, unknown>> = []
    const client = {
        action: async (_: unknown, args: Record<string, unknown>) => {
            requests.push(args)
            return { queued: true, conflict: false, revision: 4, jobId: "job1" }
        },
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(RoleSettings, {
            section: "verification",
            remote: snapshot(),
            sessionToken: "synthetic-session",
            client,
            connected: true,
        }),
    )
    const kick = ui.getByRole("checkbox", { name: "Kick who does not verify" }) as HTMLInputElement
    assert.equal(kick.checked, false)
    assert.equal(ui.queryByRole("spinbutton", { name: "Hours to verify" }), null)
    fireEvent.click(kick)
    const hours = ui.getByRole("spinbutton", { name: "Hours to verify" }) as HTMLInputElement
    assert.equal(hours.value, "24")
    assert.ok(ui.getByText(/^Get access to/), "The page shows the direct message with the link")
    await act(async () => {
        fireEvent.submit(kick.closest("form")!)
    })
    assert.deepEqual(requests[0]!.operation, { type: "settings", patch: { verificationKickEnabled: true } })
    assert.deepEqual(requests[0]!.expectedBase, { verificationKickEnabled: false })
})

test("Dynamic role mappings and JSON embed publication queue exact structured native content", async () => {
    const requests: Array<Record<string, unknown>> = []
    const client = {
        action: async (_: unknown, args: Record<string, unknown>) => {
            requests.push(args)
            return { queued: true, conflict: false, revision: 4, jobId: "job1" }
        },
    } as unknown as ConvexReactClient
    const catalog = {
        serverId: "2",
        channels: [{ id: "999", name: "Roles", type: 0 }],
        roles: [
            { id: "123", name: "Member", position: 1 },
            { id: "456", name: "Contributor", position: 2 },
        ],
    }
    const ui = render(
        createElement(RoleSettings, {
            section: "reaction",
            remote: snapshot(),
            sessionToken: "synthetic-session",
            client,
            connected: true,
            catalog,
        }),
    )
    // A name a person would write becomes the short name chat uses
    fireEvent.change(ui.getByLabelText("Name"), { target: { value: "Our Members!" } })
    choose(ui, "Role 1", "Member")
    const required = ui.getByRole("combobox", { name: "Needs all of these roles", hidden: true })
    fireEvent.change(required, { target: { value: "cntr" } })
    fireEvent.keyDown(required, { key: "Enter" })
    fireEvent.click(ui.getByRole("button", { name: "Add another role" }))
    choose(ui, "Role 2", "Contributor")
    fireEvent.change(ui.getByRole("textbox", { name: "Emoji 2" }), { target: { value: "⭐" } })
    // The channel whose name fits is already chosen, and the message goes out with the first save
    assert.equal((ui.getByRole("combobox", { name: "Post it in" }) as HTMLInputElement).value, "Roles")
    fireEvent.click(ui.getByRole("button", { name: "Import / export JSON" }))
    fireEvent.change(ui.getByRole("textbox", { name: "Message JSON" }), {
        target: {
            value: '{"content":"Choose roles","embed":{"title":"Membership","fields":[{"name":"Info","value":"React below","inline":true}]}}',
        },
    })
    fireEvent.click(ui.getByRole("button", { name: "Import JSON" }))
    assert.equal(requests.length, 0)
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Create and post" }).closest("form")!)
    })
    assert.deepEqual(requests[0]?.operation, {
        type: "panel-create",
        name: "our-members",
        title: "Our Members!",
        kind: "reaction",
        exclusive: false,
        mappings: [
            { emoji: "✅", roleId: "123", prerequisiteRoleIds: ["456"], exclusionRoleIds: [] },
            { emoji: "⭐", roleId: "456", prerequisiteRoleIds: [], exclusionRoleIds: [] },
        ],
    })
    assert.deepEqual(requests[0]?.publication, {
        channelId: "999",
        content: {
            content: "Choose roles",
            embed: { title: "Membership", fields: [{ name: "Info", value: "React below", inline: true }] },
        },
    })
})

test("Role mappings reject a repeated emoji or role before a request is queued", async () => {
    const requests: unknown[] = []
    const client = {
        action: async (_: unknown, args: unknown) => {
            requests.push(args)
            return { queued: true, conflict: false, revision: 4, jobId: "job1" }
        },
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(RoleSettings, {
            section: "reaction",
            remote: snapshot(),
            sessionToken: "synthetic-session",
            client,
            connected: true,
            catalog: {
                serverId: "2",
                channels: [],
                roles: [
                    { id: "123", name: "Member", position: 1 },
                    { id: "456", name: "Contributor", position: 2 },
                ],
            },
        }),
    )
    fireEvent.click(ui.getByLabelText("Post it right away"))
    const submit = () =>
        act(async () => {
            fireEvent.submit(ui.getByRole("button", { name: "Create without posting" }).closest("form")!)
        })
    choose(ui, "Role 1", "Member")
    fireEvent.click(ui.getByRole("button", { name: "Add another role" }))
    choose(ui, "Role 2", "Contributor")
    // A new row starts with an emoji of its own
    const second = ui.getByRole("textbox", { name: "Emoji 2" }) as HTMLInputElement
    assert.ok(second.value && second.value !== "✅")
    fireEvent.change(second, { target: { value: "✅" } })
    await submit()
    assert.ok(ui.getByRole("alert").textContent?.includes("Each emoji can appear once"))
    fireEvent.change(ui.getByRole("textbox", { name: "Emoji 2" }), { target: { value: "⭐" } })
    choose(ui, "Role 2", "Member")
    await submit()
    assert.ok(ui.getByRole("alert").textContent?.includes("Each role can come from one emoji"))
    assert.equal(requests.length, 0)
})

test("A posted reaction panel keeps, edits or replaces its posted message", async () => {
    const mappings = [{ emoji: "🔵", roleId: "123", prerequisiteRoleIds: [], exclusionRoleIds: [] }]
    // Each choice renders its own form, since a queued request waits for the bot
    const open = async () => {
        const requests: Array<Record<string, unknown>> = []
        const client = {
            action: async (_: unknown, args: Record<string, unknown>) => {
                requests.push(args)
                return { queued: true, conflict: false, revision: 4, jobId: "job1" }
            },
        } as unknown as ConvexReactClient
        const remote = snapshot()
        remote.roles.panels.push({
            name: "colors",
            kind: "reaction",
            enabled: true,
            revision: 7,
            mappings,
            exclusive: false,
            withdrawing: false,
            published: {
                revision: 7,
                publishedAt: 0,
                postNo: 3,
                postGeneration: 1,
                channelId: "999",
                messageId: "555",
                botId: "1",
                content: { content: "Pick a color" },
                mappings,
                exclusive: false,
                pendingClear: ["🟢"],
            },
        })
        cleanup()
        const ui = render(
            createElement(RoleSettings, {
                section: "reaction",
                remote,
                sessionToken: "synthetic-session",
                client,
                connected: true,
                catalog: {
                    serverId: "2",
                    channels: [{ id: "999", name: "roles", type: 0 }],
                    roles: [
                        { id: "123", name: "Blue", position: 1 },
                        { id: "124", name: "Green", position: 2 },
                    ],
                },
            }),
        )
        const form = await openPanel(ui, "colors")
        const submit = () =>
            act(async () => {
                fireEvent.submit(form.getByRole("button", { name: "Save changes" }).closest("form")!)
            })
        const postAgain = () => fireEvent.click(form.getByLabelText("Post it again as a new message"))
        return { ui, form, requests, submit, postAgain }
    }
    const kept = await open()
    assert.ok(kept.form.getByText(/Still being updated: 🟢/))
    fireEvent.change(kept.form.getByRole("textbox", { name: "Emoji 1" }), { target: { value: "🟣" } })
    await kept.submit()
    // A changed reaction applies to the posted message and leaves its text alone
    assert.deepEqual(kept.requests[0]?.operation, {
        type: "panel-update",
        name: "colors",
        expectedRevision: 7,
        patch: { mappings: [{ ...mappings[0], emoji: "🟣" }] },
        inPlace: true,
    })
    assert.equal(kept.requests[0]?.publication, undefined)
    // A changed text edits the posted message
    const edited = await open()
    fireEvent.change(edited.form.getByRole("textbox", { name: "Message text" }), { target: { value: "Pick one" } })
    await edited.submit()
    assert.deepEqual(edited.requests[0]?.publication, {
        channelId: "999",
        content: { content: "Pick one" },
        edit: true,
    })
    assert.equal((edited.requests[0]?.operation as { inPlace?: true }).inPlace, true)
    // Posting again sends a new message, in another channel when one is chosen
    const again = await open()
    again.postAgain()
    assert.ok(again.form.getByRole("combobox", { name: "Post it in" }))
    await again.submit()
    assert.deepEqual(again.requests[0]?.publication, { channelId: "999", content: { content: "Pick a color" } })
    assert.equal((again.requests[0]?.operation as { inPlace?: true }).inPlace, undefined)
    // Allowing one role only cannot happen under the posted message, so it posts a new one unless that is switched off again
    const fresh = await open()
    fireEvent.click(fresh.form.getByRole("button", { name: "Add another role" }))
    choose(fresh.form, "Role 2", "Green")
    fireEvent.click(fresh.form.getByRole("radio", { name: "Only one" }))
    assert.ok(fresh.form.getByText(/old message stops giving roles/))
    fresh.postAgain()
    await fresh.submit()
    assert.equal(fresh.requests.length, 0)
    assert.ok(fresh.form.getAllByRole("alert").some((node) => /needs a new message/.test(node.textContent ?? "")))
    fresh.postAgain()
    await fresh.submit()
    assert.equal((fresh.requests[0]?.operation as { patch: { exclusive?: boolean } }).patch.exclusive, true)
    assert.ok(fresh.requests[0]?.publication)
})

test("The text of a posted rules message changes in place, and another emoji or role posts it again", async () => {
    const requests: Array<Record<string, unknown>> = []
    const client = {
        action: async (_: unknown, args: Record<string, unknown>) => {
            requests.push(args)
            return { queued: true, conflict: false, revision: 4, jobId: "job1" }
        },
    } as unknown as ConvexReactClient
    const remote = snapshot(),
        mappings = [{ emoji: "✅", roleId: "123", prerequisiteRoleIds: [], exclusionRoleIds: [] }]
    const panel = {
        name: "rules",
        kind: "verification" as const,
        enabled: true,
        revision: 2,
        mappings,
        exclusive: false,
        withdrawing: false,
        published: {
            revision: 2,
            publishedAt: 0,
            postNo: 3,
            postGeneration: 1,
            channelId: "999",
            messageId: "555",
            botId: "1",
            content: { content: "Read this" },
            mappings,
            exclusive: false,
        },
    }
    remote.roles.panels.push(panel)
    const catalog = {
        serverId: "2",
        channels: [{ id: "999", name: "rules", type: 0 }],
        roles: [{ id: "123", name: "Member", position: 1 }],
    }
    const props = {
        section: "verification" as const,
        sessionToken: "synthetic-session",
        client,
        connected: true,
        catalog,
    }
    const open = () => {
        cleanup()
        requests.length = 0
        const ui = render(createElement(RoleSettings, { ...props, remote }))
        return within(ui.getByRole("region", { name: "The message people react to" }))
    }
    const save = (form: ReturnType<typeof open>) =>
        act(async () => {
            fireEvent.submit(form.getByRole("button", { name: "Save changes" }).closest("form")!)
        })
    const again = (form: ReturnType<typeof open>) =>
        form.getByLabelText("Post it again as a new message") as HTMLInputElement
    const text = open()
    assert.equal(text.queryByText(/older than the last change/), null)
    fireEvent.change(text.getByRole("textbox", { name: "Message text" }), { target: { value: "Read these" } })
    assert.equal(again(text).checked, false)
    await save(text)
    assert.equal((requests[0]?.operation as { inPlace?: true }).inPlace, true)
    assert.deepEqual(requests[0]?.publication, { channelId: "999", content: { content: "Read these" }, edit: true })
    const emoji = open()
    fireEvent.change(emoji.getByRole("textbox", { name: "Emoji 1" }), { target: { value: "🟣" } })
    assert.equal(again(emoji).checked, true)
    assert.ok(emoji.getByText("Everyone NeonFlux let in accepts the rules again"))
    // The posted message cannot take another emoji
    fireEvent.click(again(emoji))
    await save(emoji)
    assert.equal(requests.length, 0)
    assert.ok(emoji.getAllByRole("alert").some((node) => /needs a new message/.test(node.textContent ?? "")))
    fireEvent.click(again(emoji))
    await save(emoji)
    assert.equal((requests[0]?.operation as { inPlace?: true }).inPlace, undefined)
    assert.deepEqual(requests[0]?.publication, { channelId: "999", content: { content: "Read this" } })
    // The same rules can be posted once more, which asks everyone again
    const same = open()
    fireEvent.click(again(same))
    await save(same)
    assert.equal((requests[0]?.operation as { inPlace?: true }).inPlace, undefined)
    assert.deepEqual(requests[0]?.publication, { channelId: "999", content: { content: "Read this" } })
    cleanup()
    // One changed in chat without posting it again says that the posted message no longer works
    const behind = structuredClone(remote)
    behind.roles.panels[0]!.revision = 3
    const stale = render(createElement(RoleSettings, { ...props, remote: behind }))
    assert.ok(stale.getByText(/older than the last change and gives no roles/))
    assert.match(stale.getByRole("list", { name: "Still to do" }).textContent!, /Post the changed message again/)
})
test("Saving again after a lost connection is the same request, and a role message posted elsewhere meanwhile is noticed", async () => {
    const seenIds: string[] = []
    let attempt = 0
    const client = {
        action: async (_: unknown, args: { requestId?: string }) => {
            if (args.requestId) seenIds.push(args.requestId)
            if (++attempt === 1) throw new Error("Network drop")
            return { queued: true, conflict: false, revision: 4, jobId: "job-retry" }
        },
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(RoleSettings, {
            section: "autorole",
            remote: snapshot(),
            sessionToken: "synthetic-session",
            client,
            connected: true,
            catalog: { serverId: "2", channels: [], roles: [{ id: "123", name: "Member", position: 1 }] },
        }),
    )
    fireEvent.click(ui.getByLabelText("Skip bots"))
    await saveJoining(ui)
    await saveJoining(ui)
    assert.equal(seenIds.length, 2)
    assert.equal(seenIds[0], seenIds[1])

    // Changing panel.revision / published while panelValues stay identical flags Changed elsewhere via context
    cleanup()
    const baseRemote = snapshot()
    baseRemote.roles.panels.push({
        name: "colors",
        kind: "reaction",
        revision: 3,
        enabled: true,
        exclusive: false,
        withdrawing: false,
        mappings: [{ emoji: "🔴", roleId: "123", prerequisiteRoleIds: [], exclusionRoleIds: [] }],
    })
    const ui2 = render(
        createElement(RoleSettings, {
            section: "reaction",
            remote: baseRemote,
            sessionToken: "synthetic-session",
            client,
            connected: true,
        }),
    )
    const panelRegion = await openPanel(ui2, "colors")
    fireEvent.click(panelRegion.getByLabelText("Reactions give roles"))
    const nextRemote = structuredClone(baseRemote)
    nextRemote.roles.revision = 5
    nextRemote.roles.panels[0]!.revision = 4
    nextRemote.roles.panels[0]!.published = {
        revision: 4,
        publishedAt: 1,
        postNo: 1,
        postGeneration: 1,
        channelId: "999",
        messageId: "555",
        botId: "1",
        content: { content: "Pick" },
        mappings: nextRemote.roles.panels[0]!.mappings,
        exclusive: false,
    }
    ui2.rerender(
        createElement(RoleSettings, {
            section: "reaction",
            remote: nextRemote,
            sessionToken: "synthetic-session",
            client,
            connected: true,
        }),
    )
    assert.ok(panelRegion.getByText("Changed elsewhere"))
})

test("Open role withdrawals can be continued and panels or autorole can be retired or deleted", async () => {
    const requests: Array<{ section: string; operation: unknown }> = []
    const client = {
        action: async (_: unknown, args: { section: string; operation: unknown }) => {
            requests.push({ section: args.section, operation: args.operation })
            return { queued: true, conflict: false, revision: 4, jobId: "job1" }
        },
    } as unknown as ConvexReactClient
    const remote = snapshot()
    remote.roles.panels.push({
        name: "colors",
        kind: "reaction",
        revision: 2,
        enabled: true,
        exclusive: false,
        withdrawing: false,
        mappings: [{ emoji: "🔴", roleId: "123", prerequisiteRoleIds: [], exclusionRoleIds: [] }],
    })
    remote.roles.withdrawals = [
        {
            withdrawalId: "w_panel",
            scope: "panel",
            panelName: "colors",
            revision: 1,
            step: 1,
            deletePanel: false,
            status: "blocked",
        },
        {
            withdrawalId: "w_auto",
            scope: "autorole",
            revision: 1,
            step: 1,
            deletePanel: false,
            status: "pending",
        },
    ]
    const ui = render(
        createElement(RoleSettings, {
            section: "reaction",
            remote,
            sessionToken: "synthetic-session",
            client,
            connected: true,
        }),
    )
    // Open withdrawal banner filters to reaction panel withdrawals and queues panel-retire on Continue
    const banner = within(ui.getByRole("status", { name: "Roles being taken back" }))
    assert.ok(banner.getByText(/Roles from Colors were not all taken back/))
    assert.equal(banner.queryByText(/on joining/), null)
    await act(async () => {
        fireEvent.click(banner.getByRole("button", { name: "Continue" }))
    })
    assert.deepEqual(requests[0], { section: "reaction", operation: { type: "panel-retire", name: "colors" } })

    // Retire roles and Delete panel forms under panel details require confirmation
    await openPanel(ui, "colors")
    const retireRegion = within(ui.getByRole("region", { name: "Take back roles: Colors", hidden: true }))
    fireEvent.click(retireRegion.getByLabelText("Take these roles from everyone and stop the message"))
    await act(async () => {
        fireEvent.submit(
            retireRegion.getByRole("button", { name: "Take back the roles", hidden: true }).closest("form")!,
        )
    })
    assert.deepEqual(requests[1], { section: "reaction", operation: { type: "panel-retire", name: "colors" } })

    const deleteRegion = within(ui.getByRole("region", { name: "Delete: Colors", hidden: true }))
    fireEvent.click(deleteRegion.getByLabelText("Take these roles from everyone and delete it"))
    await act(async () => {
        fireEvent.submit(deleteRegion.getByRole("button", { name: "Delete", hidden: true }).closest("form")!)
    })
    assert.deepEqual(requests[2], { section: "reaction", operation: { type: "panel-delete", name: "colors" } })
    cleanup()

    // Autorole section shows autorole withdrawal banner and Retire autorole (enabled once default & reserved roles are empty)
    const uiAuto = render(
        createElement(RoleSettings, {
            section: "autorole",
            remote,
            sessionToken: "synthetic-session",
            client,
            connected: true,
        }),
    )
    const autoBanner = within(uiAuto.getByRole("status", { name: "Roles being taken back" }))
    assert.ok(autoBanner.getByText(/Roles given on joining are being taken back/))
    await act(async () => {
        fireEvent.click(autoBanner.getByRole("button", { name: "Continue" }))
    })
    assert.deepEqual(requests[3], { section: "autorole", operation: { type: "autorole-retire" } })

    const autoRetire = within(uiAuto.getByRole("region", { name: "Take back joining roles", hidden: true }))
    fireEvent.click(autoRetire.getByLabelText("Take these roles from everyone"))
    await act(async () => {
        fireEvent.submit(autoRetire.getByRole("button", { name: "Take back the roles", hidden: true }).closest("form")!)
    })
    assert.deepEqual(requests[4], { section: "autorole", operation: { type: "autorole-retire" } })
})
