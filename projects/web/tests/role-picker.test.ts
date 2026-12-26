import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import { getFunctionName } from "convex/server"
import { ConvexError } from "convex/values"
import type { ConvexReactClient } from "convex/react"
import type { RolePickerJob, RolePickerRoleDisplay } from "@neonflux/contracts/role-picker"
import type {
    DashboardConfigurationOperationMap,
    DashboardRolePickerMember,
} from "@neonflux/backend/dashboard-contracts"
import type { WebSession } from "../src/dashboard-api.ts"
import { ServerDashboard } from "../src/dashboard.tsx"
import { RolePickerMember } from "../src/role-picker-member.tsx"
import { RolePickerSettings } from "../src/role-picker-settings.tsx"
import { SearchPicker } from "../src/search-picker.tsx"
import { ConfigurationSection, preloadForms } from "../src/configuration-section.tsx"
import { DraftScopeProvider } from "../src/drafts.ts"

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
await preloadForms()

// The names stored with the menu at its last save, which the member view falls back to
const member = (overrides: Partial<DashboardRolePickerMember> = {}): DashboardRolePickerMember => ({
    serverId: "5",
    snapshot: null,
    requests: [],
    menus: [
        {
            name: "colors",
            description: "One colour",
            mode: "single",
            roleIds: ["40", "41"],
            display: [
                { roleId: "40", name: "Red", color: 0xff0000 },
                { roleId: "41", name: "Blue", color: 0x0000ff },
            ],
        },
    ],
    ...overrides,
})
// A lookup's fresher read renamed role 40. The backend never sends roles outside menus, and the view would not show them either
const fresh: RolePickerRoleDisplay[] = [
    { roleId: "40", name: "Crimson", color: 0xdc143c },
    { roleId: "90", name: "Hidden staff", color: 0 },
]
const snapshot = (
    roleIds: string[],
    allowed = true,
    roles = fresh,
): NonNullable<DashboardRolePickerMember["snapshot"]> => ({ roleIds, roles, allowed, observedAt: 1, expiresAt: 600001 })
const request = (
    id: string,
    state: RolePickerJob["state"],
    operation: RolePickerJob["operation"],
    error?: string,
): RolePickerJob => ({ id, actorId: "1", operation, state, createdAt: 1, expiresAt: 2, ...(error ? { error } : {}) })
// A live client whose member query result the test replaces, with every request and query recorded. Member views send no actions
function liveClient(initial: DashboardRolePickerMember, reject?: unknown) {
    let current = initial
    const listeners = new Set<() => void>(),
        watched: string[] = [],
        requests: unknown[] = [],
        actions: unknown[] = []
    const client = {
        connectionState: () => ({ isWebSocketConnected: true }),
        subscribeToConnectionState: () => () => {},
        watchQuery: (ref: unknown, args: { serverId: string }) => {
            const name = getFunctionName(ref as never)
            watched.push(`${name}:${args.serverId}`)
            return {
                localQueryResult: () => current,
                onUpdate: (listener: () => void) => {
                    listeners.add(listener)
                    return () => listeners.delete(listener)
                },
            }
        },
        action: async (ref: unknown) => {
            actions.push(getFunctionName(ref as never))
            throw new Error("Unexpected action")
        },
        mutation: async (_: unknown, args: { operation: unknown }) => {
            requests.push(args.operation)
            if (reject) throw reject
            return { jobId: `job${requests.length}` }
        },
    } as unknown as ConvexReactClient
    return {
        client,
        watched,
        requests,
        actions,
        publish: async (next: DashboardRolePickerMember) => {
            current = next
            await act(async () => {
                listeners.forEach((listener) => listener())
            })
        },
    }
}

test("A member who manages nothing gets only the role picker, never a manager section", async () => {
    const live = liveClient(member())
    const session: WebSession = {
        sessionToken: "synthetic-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: 1,
        user: { id: "1", name: "Synthetic member" },
        mode: "multi",
        servers: [],
        memberServers: [{ id: "5", name: "Member server", icon: null, features: ["rolepicker"] }],
    }
    const ui = render(createElement(ServerDashboard, { session, client: live.client, accessAvailable: true }))
    assert.ok(ui.queryByRole("heading", { name: "Choose a server" }) === null)
    assert.ok(ui.queryByRole("heading", { name: "No manageable servers" }) === null)
    await act(async () => {
        fireEvent.click(ui.getByRole("link", { name: "Choose roles in Member server" }))
    })
    assert.ok(ui.getByRole("button", { name: /Member server/ }))
    assert.ok(ui.getByRole("region", { name: "Role picker" }))
    // The areas and features of a manager are not there
    assert.deepEqual(ui.queryAllByRole("navigation"), [])
    assert.deepEqual(live.watched, ["rolePicker:member:5"])
    assert.deepEqual(live.actions, [])
    cleanup()
    // Single-server mode opens straight on the member view, and a manager still gets the full dashboard
    const single = render(
        createElement(ServerDashboard, {
            session: { ...session, mode: "single" },
            client: liveClient(member()).client,
            accessAvailable: true,
        }),
    )
    assert.ok(single.getByRole("region", { name: "Role picker" }))
    assert.ok(single.queryByRole("button", { name: /Switch server/ }) === null)
})

test("The member view looks up roles once, then shows selections and pending, applied or failed requests as they change", async () => {
    const live = liveClient(member())
    const ui = render(
        createElement(RolePickerMember, {
            client: live.client,
            sessionToken: "synthetic-session",
            serverId: "5",
            connected: true,
        }),
    )
    await act(async () => {})
    assert.deepEqual(live.requests, [{ type: "lookup" }])
    // Shows Checking immediately once a connected lookup is in flight (no "not loaded yet" -> "Checking" double flash)
    assert.match(ui.getByRole("status").textContent!, /Checking your current roles/)
    await live.publish(member({ requests: [request("job1", "queued", { type: "lookup" })] }))
    assert.match(ui.getByRole("status").textContent!, /Checking your current roles/)
    // Before a lookup the stored menu names render
    assert.equal((ui.getByRole("button", { name: "Claim Red" }) as HTMLButtonElement).disabled, true)
    await live.publish(
        member({ snapshot: snapshot(["40"]), requests: [request("job1", "applied", { type: "lookup" })] }),
    )
    assert.ok(ui.getByText("One colour"))
    assert.ok(ui.getByText(/replaces Crimson/))
    // The lookup's fresher name wins, the stored name stays for roles it did not cover, and roles outside menus never render
    assert.equal((ui.getByRole("button", { name: "Drop Crimson" }) as HTMLButtonElement).disabled, false)
    assert.ok(ui.queryByRole("button", { name: "Drop Red" }) === null)
    assert.ok(ui.queryByText(/Hidden staff/) === null)
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Claim Blue" }))
    })
    assert.deepEqual(live.requests.at(-1), { type: "claim", menu: "colors", roleId: "41" })
    // The choice shows at once, and so does that it replaces the other one
    assert.equal(ui.getByRole("button", { name: "Drop Blue" }).dataset.held, "true")
    assert.ok(ui.getByRole("button", { name: "Claim Crimson" }))
    const claim = request("job2", "queued", { type: "claim", menu: "colors", roleId: "41" })
    await live.publish(
        member({ snapshot: snapshot(["40"]), requests: [claim, request("job1", "applied", { type: "lookup" })] }),
    )
    // A role that is on its way can be clicked again, and nothing reads as a problem
    assert.equal(ui.getByRole("button", { name: "Drop Blue" }).dataset.unsaved, "true")
    assert.equal((ui.getByRole("button", { name: "Drop Blue" }) as HTMLButtonElement).disabled, false)
    assert.ok(ui.queryByRole("alert") === null)
    await live.publish(
        member({
            snapshot: snapshot(["41"]),
            requests: [{ ...claim, state: "applied" }, request("job1", "applied", { type: "lookup" })],
        }),
    )
    assert.equal(ui.getByRole("button", { name: "Drop Blue" }).dataset.unsaved, undefined)
    assert.ok(ui.queryByRole("alert") === null)
    await live.publish(
        member({
            snapshot: snapshot(["41"]),
            requests: [
                request(
                    "job3",
                    "failed",
                    { type: "drop", menu: "colors", roleId: "41" },
                    "Fluxer refused the role change. Ask a moderator to check the bot's role position",
                ),
            ],
        }),
    )
    assert.equal(
        ui.getByRole("alert").firstChild?.textContent,
        "Blue was not removedFluxer refused the role change. Ask a moderator to check the bot's role position",
    )
    // A later request that worked replaces the problem of the earlier one
    await live.publish(
        member({
            snapshot: snapshot([]),
            requests: [
                request("job4", "applied", { type: "drop", menu: "colors", roleId: "41" }),
                request("job3", "failed", { type: "drop", menu: "colors", roleId: "41" }, "Fluxer refused"),
            ],
        }),
    )
    assert.ok(ui.queryByRole("alert") === null)
    // A blocked member sees why and cannot send claims or drops
    await live.publish(member({ snapshot: snapshot(["41"], false) }))
    assert.equal(ui.getByRole("alert").textContent, "You cannot use the role picker in this server")
    assert.equal((ui.getByRole("button", { name: "Drop Blue" }) as HTMLButtonElement).disabled, true)
    assert.equal((ui.getByRole("button", { name: "Claim Crimson" }) as HTMLButtonElement).disabled, true)
    // No request reads roles with the member's own sign-in
    assert.deepEqual(live.actions, [])
})

test("Roles that ran out while the page was open stay usable, and are read again when the member comes back", async () => {
    const live = liveClient(member({ snapshot: snapshot(["40"]) }))
    const ui = render(
        createElement(RolePickerMember, {
            client: live.client,
            sessionToken: "synthetic-session",
            serverId: "5",
            connected: true,
        }),
    )
    await act(async () => {})
    assert.deepEqual(live.requests, [])
    // The server drops the roles it read after ten minutes
    await live.publish(member())
    assert.equal((ui.getByRole("button", { name: "Claim Blue" }) as HTMLButtonElement).disabled, false)
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true })
    await act(async () => {
        document.dispatchEvent(new window.Event("visibilitychange"))
    })
    assert.deepEqual(live.requests, [{ type: "lookup" }])
})

test("Rate limit and other refusals reach the member as clear errors", async () => {
    // A snapshot without names falls back to the names stored with the menu
    const live = liveClient(
        member({ snapshot: snapshot([], true, []) }),
        new ConvexError({ status: 429, error: "Too many role requests. Wait a minute and try again" }),
    )
    const ui = render(
        createElement(RolePickerMember, {
            client: live.client,
            sessionToken: "synthetic-session",
            serverId: "5",
            connected: true,
        }),
    )
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Claim Red" }))
    })
    assert.deepEqual(live.requests, [{ type: "claim", menu: "colors", roleId: "40" }])
    assert.equal(ui.getByRole("alert").textContent, "Too many role requests. Wait a minute and try again")
    // Nothing was changed, so the choice goes back
    assert.ok(ui.getByRole("button", { name: "Claim Red" }))
})

test("Quick clicks on many roles all show and go out at once, a refused one goes back with its reason, and the last click on a role counts", async () => {
    const ids = Array.from({ length: 12 }, (_, index) => String(50 + index)),
        menus = [
            {
                name: "games",
                mode: "multi" as const,
                roleIds: ids,
                display: ids.map((roleId) => ({ roleId, name: `Game ${roleId}`, color: 0 })),
            },
        ],
        live = liveClient(member({ menus, snapshot: snapshot([]) }))
    const ui = render(
        createElement(RolePickerMember, {
            client: live.client,
            sessionToken: "synthetic-session",
            serverId: "5",
            connected: true,
        }),
    )
    const button = (roleId: string) => ui.getByRole("button", { name: new RegExp(`Game ${roleId}$`) })
    const held = () => ids.filter((roleId) => button(roleId).dataset.held)
    await act(async () => {
        for (const roleId of ids) fireEvent.click(button(roleId))
    })
    assert.deepEqual(held(), ids)
    assert.deepEqual(
        live.requests,
        ids.map((roleId) => ({ type: "claim", menu: "games", roleId })),
    )
    // A second click while the first is on its way waits for it instead of getting lost
    await act(async () => {
        fireEvent.click(button("50"))
    })
    assert.equal(live.requests.length, 12)
    assert.deepEqual(held(), ids.slice(1))
    const rows = (state: (roleId: string) => RolePickerJob["state"]) =>
        ids
            .map((roleId, index) =>
                request(
                    `job${index + 1}`,
                    state(roleId),
                    { type: "claim", menu: "games", roleId },
                    state(roleId) === "failed" ? "Fluxer refused" : undefined,
                ),
            )
            .reverse()
    await live.publish(
        member({
            menus,
            snapshot: snapshot(["50"]),
            requests: rows((roleId) => (roleId === "50" ? "applied" : roleId === "51" ? "failed" : "queued")),
        }),
    )
    assert.deepEqual(live.requests.at(-1), { type: "drop", menu: "games", roleId: "50" })
    assert.equal(ui.getByRole("alert").firstChild?.textContent, "Game 51 was not addedFluxer refused")
    assert.deepEqual(held(), ids.slice(2))
    // Everything the bot confirmed is settled, and nothing is asked for twice
    const dropped = request("job13", "applied", { type: "drop", menu: "games", roleId: "50" })
    await live.publish(
        member({
            menus,
            snapshot: snapshot(ids.slice(2)),
            requests: [dropped, ...rows((roleId) => (roleId === "51" ? "failed" : "applied"))],
        }),
    )
    assert.deepEqual(held(), ids.slice(2))
    assert.ok(ids.every((roleId) => button(roleId).dataset.unsaved === undefined))
    assert.equal(live.requests.length, 13)
})

test("In a menu with one choice, taking back a choice that did not arrive yet returns to the one before it", async () => {
    const ids = ["50", "51", "52"],
        menus = [
            {
                name: "color",
                mode: "single" as const,
                roleIds: ids,
                display: ids.map((roleId) => ({ roleId, name: `Color ${roleId}`, color: 0 })),
            },
        ],
        live = liveClient(member({ menus, snapshot: snapshot(["50"]) }))
    const ui = render(
        createElement(RolePickerMember, {
            client: live.client,
            sessionToken: "synthetic-session",
            serverId: "5",
            connected: true,
        }),
    )
    const button = (roleId: string) => ui.getByRole("button", { name: new RegExp(`Color ${roleId}$`) })
    const held = () => ids.filter((roleId) => button(roleId).dataset.held)
    const click = (roleId: string) =>
        act(async () => {
            fireEvent.click(button(roleId))
        })
    const claim = (roleId: string) => ({ type: "claim" as const, menu: "color", roleId })
    await click("51")
    assert.deepEqual(held(), ["51"])
    // A third color that is taken back returns to the second, which is on its way
    await click("52")
    await click("52")
    assert.deepEqual(held(), ["51"])
    // The second one taken back returns to the first, which the member still has
    await click("51")
    assert.deepEqual(held(), ["50"])
    assert.deepEqual(live.requests, [claim("51")])
    // The change that was on its way still arrives, so the first one is asked for again
    const first = request("job1", "applied", claim("51"))
    await live.publish(member({ menus, snapshot: snapshot(["51"]), requests: [first] }))
    assert.deepEqual(held(), ["50"])
    assert.deepEqual(live.requests, [claim("51"), claim("50")])
    await live.publish(
        member({ menus, snapshot: snapshot(["50"]), requests: [request("job2", "applied", claim("50")), first] }),
    )
    assert.deepEqual(held(), ["50"])
    assert.equal(live.requests.length, 2)
})

test("Managers open their own role picker from the settings only when it is on, and it mounts only when opened", async () => {
    const snapshot = (enabled: boolean) => ({
        family: "rolepicker" as const,
        serverId: "5",
        configRevision: 7,
        jobs: [],
        data: {
            settings: { enabled, menus: [{ name: "colors", mode: "single" as const, roleIds: ["40", "41"] }] },
            access: { allowRoleIds: [], blockRoleIds: [], allowUserIds: [], blockUserIds: [] },
        },
    })
    const mounted = async (enabled: boolean) => {
        const watched: string[] = [],
            requests: unknown[] = []
        const client = {
            connectionState: () => ({ isWebSocketConnected: true }),
            subscribeToConnectionState: () => () => {},
            watchQuery: (ref: unknown) => {
                const name = getFunctionName(ref as never)
                watched.push(name)
                return {
                    localQueryResult: () => (name === "rolePicker:member" ? member() : snapshot(enabled)),
                    onUpdate: () => () => {},
                }
            },
            mutation: async (_: unknown, args: { operation: unknown }) => {
                requests.push(args.operation)
                return { jobId: "job1" }
            },
        } as unknown as ConvexReactClient
        const ui = render(
            createElement(
                DraftScopeProvider,
                { value: { userId: "1", serverId: "5", section: "rolepicker" } },
                createElement(ConfigurationSection, {
                    client,
                    sessionToken: "synthetic-session",
                    serverId: "5",
                    section: "rolepicker",
                    connected: true,
                    catalogLoading: false,
                    catalogError: false,
                }),
            ),
        )
        await act(async () => {})
        return { ui, watched, requests }
    }
    // Off: no disclosure
    const off = await mounted(false)
    assert.ok(off.ui.queryByText("Choose my roles") === null)
    cleanup()
    // On: a closed disclosure that reads and queues nothing
    const on = await mounted(true)
    const summary = on.ui.getByText("Choose my roles")
    const details = summary.closest("details")!
    assert.equal(details.open, false)
    assert.ok(on.ui.queryByRole("region", { name: "Choose my roles" }) === null)
    assert.ok(!on.watched.includes("rolePicker:member"))
    assert.deepEqual(on.requests, [])
    await act(async () => {
        details.open = true
        fireEvent(details, new window.Event("toggle"))
    })
    const picker = within(on.ui.getByRole("region", { name: "Choose my roles" }))
    assert.ok(picker.getByRole("heading", { name: "Choose my roles" }))
    assert.ok(on.watched.includes("rolePicker:member"))
    // Opening it asks for the one role check the member page makes when none is recent
    assert.deepEqual(on.requests, [{ type: "lookup" }])
})

test("Managers add menus and set access lists through queued role picker saves", async () => {
    const calls: Array<{ operation: DashboardConfigurationOperationMap["rolepicker"]; revision: number }> = []
    const queue = async (operation: DashboardConfigurationOperationMap["rolepicker"], revision: number) => {
        calls.push({ operation, revision })
        return { queued: true, conflict: false, revision, jobId: `job${calls.length}` }
    }
    const ui = render(
        createElement(RolePickerSettings, {
            connected: true,
            queue,
            catalog: {
                serverId: "2",
                channels: [],
                roles: [
                    { id: "2", name: "@everyone", position: 0 },
                    { id: "40", name: "Red", position: 2 },
                    { id: "41", name: "Blue", position: 3 },
                ],
            },
            remote: {
                family: "rolepicker",
                serverId: "2",
                configRevision: 7,
                jobs: [],
                data: {
                    settings: { enabled: true, menus: [{ name: "games", mode: "multi", roleIds: [] }] },
                    access: { allowRoleIds: [], blockRoleIds: [], allowUserIds: [], blockUserIds: [] },
                },
            },
        }),
    )
    const add = within(ui.getByRole("region", { name: "Add menu", hidden: true }))
    const save = () =>
        act(async () => {
            fireEvent.submit(add.getByLabelText("Name").closest("form")!)
        })
    fireEvent.change(add.getByLabelText("Name"), { target: { value: "Pick Colors" } })
    fireEvent.change(add.getByLabelText(/^Description/), { target: { value: "One colour" } })
    fireEvent.click(add.getByRole("radio", { name: "Only one", hidden: true }))
    const roles = add.getByRole("combobox", { name: "Roles", hidden: true })
    for (const query of ["red", "blue"]) {
        fireEvent.change(roles, { target: { value: query } })
        fireEvent.keyDown(roles, { key: "Enter" })
    }
    const preview = within(add.getByRole("group", { name: "What members see", hidden: true }))
    assert.ok(preview.getByText("One colour"))
    assert.ok(preview.getByText("Red") && preview.getByText("Blue"))
    await save()
    assert.deepEqual(calls.at(-1), {
        operation: {
            type: "menu-set",
            name: "pick-colors",
            title: "Pick Colors",
            mode: "single",
            roleIds: ["40", "41"],
            description: "One colour",
        },
        revision: 7,
    })
    // A name that is taken never reaches the queue
    fireEvent.change(add.getByLabelText("Name"), { target: { value: "games" } })
    await save()
    assert.equal(calls.length, 1)
    const access = within(ui.getByRole("region", { name: "Who may use the role picker", hidden: true }))
    const blocked = access.getByRole("combobox", { name: "Never these roles", hidden: true })
    fireEvent.change(blocked, { target: { value: "red" } })
    fireEvent.keyDown(blocked, { key: "Enter" })
    await act(async () => {
        fireEvent.submit(blocked.closest("form")!)
    })
    assert.deepEqual(calls.at(-1), {
        operation: { type: "access-set", allowRoleIds: [], blockRoleIds: ["40"], allowUserIds: [], blockUserIds: [] },
        revision: 7,
    })
})

test("Saving the on switch elsewhere keeps an access draft without a false conflict, and a menu removal follows a changed menu and removes it on the first click", async () => {
    const calls: Array<{ operation: DashboardConfigurationOperationMap["rolepicker"]; revision: number }> = []
    const queue = async (operation: DashboardConfigurationOperationMap["rolepicker"], revision: number) => {
        calls.push({ operation, revision })
        return { queued: true, conflict: false, revision, jobId: `job${calls.length}` }
    }
    const catalog = {
        serverId: "2",
        channels: [],
        roles: [
            { id: "40", name: "Red", position: 2 },
            { id: "41", name: "Blue", position: 3 },
        ],
    }
    const remote = (revision: number, enabled: boolean, roleIds: string[]) => ({
        family: "rolepicker" as const,
        serverId: "2",
        configRevision: revision,
        jobs: [],
        data: {
            settings: { enabled, menus: [{ name: "games", mode: "multi" as const, roleIds }] },
            access: { allowRoleIds: [], blockRoleIds: [], allowUserIds: [], blockUserIds: [] },
        },
    })
    const ui = render(
        createElement(RolePickerSettings, { connected: true, queue, catalog, remote: remote(7, false, ["40"]) }),
    )
    const access = within(ui.getByRole("region", { name: "Who may use the role picker", hidden: true })),
        blocked = access.getByRole("combobox", { name: "Never these roles", hidden: true })
    fireEvent.change(blocked, { target: { value: "red" } })
    fireEvent.keyDown(blocked, { key: "Enter" })
    const item = ui.container.querySelector<HTMLDetailsElement>("details.item")!
    await act(async () => {
        item.open = true
        fireEvent(item, new window.Event("toggle"))
    })
    const removal = within(ui.getByRole("region", { name: "Remove Games", hidden: true }))
    // Another manager turns the role picker on, which moves the shared revision
    ui.rerender(createElement(RolePickerSettings, { connected: true, queue, catalog, remote: remote(8, true, ["40"]) }))
    assert.ok(!access.queryByText("Changed elsewhere"), "the access draft is not flagged by an unrelated save")
    assert.ok(!removal.queryByText("Changed elsewhere"), "the removal is not flagged while its menu is unchanged")
    await act(async () => {
        fireEvent.submit(blocked.closest("form")!)
    })
    assert.deepEqual(calls.at(-1), {
        operation: { type: "access-set", allowRoleIds: [], blockRoleIds: ["40"], allowUserIds: [], blockUserIds: [] },
        revision: 8,
    })
    // The removal asks for no tick, so a change to the menu itself leaves nothing to review and it removes the current menu
    ui.rerender(
        createElement(RolePickerSettings, { connected: true, queue, catalog, remote: remote(9, true, ["40", "41"]) }),
    )
    assert.ok(!removal.queryByText("Changed elsewhere"))
    assert.equal(removal.queryAllByRole("checkbox", { hidden: true }).length, 0)
    const button = removal.getByRole("button", { name: "Remove menu", hidden: true }) as HTMLButtonElement
    assert.equal(button.disabled, false)
    await act(async () => {
        fireEvent.click(button)
    })
    assert.deepEqual(calls.at(-1), { operation: { type: "menu-remove", name: "games" }, revision: 9 })
})

test("Access lists take pasted member IDs at once, are cleared whole, and refuse entries that are not IDs or past 5000", async () => {
    const calls: Array<{ operation: DashboardConfigurationOperationMap["rolepicker"]; revision: number }> = []
    const queue = async (operation: DashboardConfigurationOperationMap["rolepicker"], revision: number) => {
        calls.push({ operation, revision })
        return { queued: true, conflict: false, revision, jobId: `job${calls.length}` }
    }
    const settings = (configRevision: number, allowUserIds: string[], blockUserIds: string[]) =>
        createElement(RolePickerSettings, {
            connected: true,
            queue,
            catalog: { serverId: "2", channels: [], roles: [] },
            remote: {
                family: "rolepicker",
                serverId: "2",
                configRevision,
                jobs: calls.map((call, index) => ({
                    family: "rolepicker" as const,
                    id: `job${index + 1}`,
                    actorId: "999",
                    expectedConfigRevision: call.revision,
                    operation: call.operation,
                    state: "applied" as const,
                    createdAt: 0,
                    expiresAt: 120000,
                })),
                data: {
                    settings: { enabled: true, menus: [] },
                    access: { allowRoleIds: [], blockRoleIds: [], allowUserIds, blockUserIds },
                },
            },
        })
    const ui = render(settings(7, ["500"], ["600"]))
    const access = within(ui.getByRole("region", { name: "Who may use the role picker", hidden: true }))
    const box = (label: string) => access.getByLabelText(new RegExp(`^${label}`)) as HTMLTextAreaElement
    const write = (label: string, value: string) => fireEvent.change(box(label), { target: { value } })
    // Each save comes back as the stored lists at the next revision, as the backend applies the job
    const save = async () => {
        const before = calls.length
        await act(async () => {
            fireEvent.submit(box("Only these people").closest("form")!)
        })
        if (calls.length === before) return undefined
        const saved = calls.at(-1)!
        const operation = saved.operation as Extract<typeof saved.operation, { type: "access-set" }>
        ui.rerender(settings(saved.revision + 1, operation.allowUserIds, operation.blockUserIds))
        return operation
    }
    assert.equal(box("Only these people").value, "500")
    // Spaces, commas, lines and mentions split the pasted IDs. Text that is no ID stays in the box, is named and stops the save
    write("Only these people", "500 501, 502\n<@503> <@!504>\n501 500 not-an-id")
    assert.ok(access.getByText(/“not-an-id” is not an ID/))
    assert.equal(box("Only these people").validity.valid, false)
    assert.equal(await save(), undefined)
    write("Only these people", "500 501, 502\n<@503> <@!504>\n501 500")
    write("Never these people", "700 701")
    // A repeated ID counts once
    assert.deepEqual(await save(), {
        type: "access-set",
        allowRoleIds: [],
        blockRoleIds: [],
        allowUserIds: ["500", "501", "502", "503", "504"],
        blockUserIds: ["700", "701"],
    })
    write("Only these people", "")
    write("Never these people", "")
    assert.deepEqual(await save(), {
        type: "access-set",
        allowRoleIds: [],
        blockRoleIds: [],
        allowUserIds: [],
        blockUserIds: [],
    })
    const many = Array.from({ length: 5002 }, (_, index) => String(10000 + index))
    write("Only these people", many.join(" "))
    assert.ok(access.getByText("5002 entries, and 5000 fit"))
    assert.equal(await save(), undefined)
    write("Only these people", many.slice(0, 5000).join(" "))
    assert.deepEqual((await save())?.allowUserIds, many.slice(0, 5000))
})

test("A multi-select role list empties in one click, which an access save sends, and a single choice offers no such control", async () => {
    const calls: Array<DashboardConfigurationOperationMap["rolepicker"]> = []
    const queue = async (operation: DashboardConfigurationOperationMap["rolepicker"], revision: number) => {
        calls.push(operation)
        return { queued: true, conflict: false, revision, jobId: `job${calls.length}` }
    }
    const ui = render(
        createElement(RolePickerSettings, {
            connected: true,
            queue,
            catalog: {
                serverId: "2",
                channels: [],
                roles: [
                    { id: "40", name: "Red", position: 2 },
                    { id: "41", name: "Blue", position: 3 },
                ],
            },
            remote: {
                family: "rolepicker",
                serverId: "2",
                configRevision: 7,
                jobs: [],
                data: {
                    settings: { enabled: true, menus: [] },
                    access: { allowRoleIds: [], blockRoleIds: ["40", "41"], allowUserIds: [], blockUserIds: [] },
                },
            },
        }),
    )
    const access = within(ui.getByRole("region", { name: "Who may use the role picker", hidden: true }))
    // Only a list that holds roles offers it
    assert.equal(access.queryAllByRole("button", { name: "Clear Only these roles", hidden: true }).length, 0)
    fireEvent.click(access.getByRole("button", { name: "Clear Never these roles", hidden: true }))
    assert.equal(access.queryAllByRole("button", { name: "Clear Never these roles", hidden: true }).length, 0)
    await act(async () => {
        fireEvent.submit(access.getByRole("combobox", { name: "Never these roles", hidden: true }).closest("form")!)
    })
    assert.deepEqual(calls, [
        { type: "access-set", allowRoleIds: [], blockRoleIds: [], allowUserIds: [], blockUserIds: [] },
    ])
    cleanup()
    // A single-choice picker that holds its choice has only its ×
    const single = render(
        createElement(SearchPicker, {
            label: "Log channel",
            options: [{ id: "50", name: "logs" }],
            value: ["50"],
            onChange: () => {},
        }),
    )
    assert.equal(single.queryAllByRole("button", { name: /^Clear/, hidden: true }).length, 0)
    assert.ok(single.getByRole("button", { name: "Remove logs", hidden: true }))
})

test("Offline RolePickerMember shows unloaded notice without queuing a lookup", async () => {
    const live = liveClient(member())
    const ui = render(
        createElement(RolePickerMember, {
            client: live.client,
            sessionToken: "synthetic-session",
            serverId: "5",
            connected: false,
        }),
    )
    await act(async () => {})
    assert.deepEqual(live.requests, [])
    assert.match(ui.getByRole("status").textContent!, /Your current roles are not loaded yet/)
})

test("Failed role lookup clears Checking indicator cleanly for both queued-then-failed and directly failed lookups", async () => {
    // 1. Lookup goes queued -> failed without producing a snapshot
    const live = liveClient(member())
    const ui = render(
        createElement(RolePickerMember, {
            client: live.client,
            sessionToken: "synthetic-session",
            serverId: "5",
            connected: true,
        }),
    )
    await act(async () => {})
    assert.match(ui.getByRole("status").textContent!, /Checking your current roles…/)

    await live.publish(member({ requests: [request("job1", "queued", { type: "lookup" })] }))
    assert.match(ui.getByRole("status").textContent!, /Checking your current roles…/)

    await live.publish(member({ requests: [request("job1", "failed", { type: "lookup" }, "The bot was offline")] }))
    assert.equal(ui.getByRole("status").textContent, "Your current roles are not loaded yet")

    // 2. Clicking Refresh my roles after a prior failed lookup shows Checking until the new lookup fails directly
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Check my roles again" }))
    })
    assert.match(ui.getByRole("status").textContent!, /Checking your current roles…/)

    await live.publish(
        member({
            requests: [
                request("job2", "failed", { type: "lookup" }, "Timed out"),
                request("job1", "failed", { type: "lookup" }, "The bot was offline"),
            ],
        }),
    )
    assert.equal(ui.getByRole("status").textContent, "Your current roles are not loaded yet")
})
