import assert from "node:assert/strict"
import { MemberDraftScopeProvider } from "../src/drafts.ts"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import { getFunctionName } from "convex/server"
import { ConvexError } from "convex/values"
import type { ConvexReactClient } from "convex/react"
import type {
    DashboardConfigurationOperationMap,
    DashboardProfileMember,
    DashboardShowcaseMember,
} from "@neonflux/backend/dashboard-contracts"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import type { WebSession } from "../src/dashboard-api.ts"
import { ServerDashboard } from "../src/dashboard.tsx"
import { preloadMemberViews } from "../src/dashboard-sections.tsx"
import { ShowcaseMember } from "../src/showcase-member.tsx"
import { ProfileMember } from "../src/profile-member.tsx"
import { LoadAgainContext } from "../src/load-problem.tsx"
import { ProfileSettings, ShowcaseSettings } from "../src/showcase-settings.tsx"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
const { render, fireEvent, cleanup, act, within } = await import("@testing-library/react")
await preloadMemberViews()
afterEach(cleanup)

const showcases = (overrides: Partial<DashboardShowcaseMember> = {}): DashboardShowcaseMember => ({
    serverId: "5",
    settings: { enabled: true, channelId: "40", maxPerMember: 3, intervalMinutes: null },
    requests: [],
    nextCursor: null,
    showcases: [
        {
            showcaseNo: 1,
            authorId: "1",
            title: "My game",
            text: "Built it",
            links: ["https://example.org/"],
            channelId: "40",
            postNo: 1,
            messageId: "500",
            status: "posted",
            createdAt: 1,
            updatedAt: 1,
        },
    ],
    ...overrides,
})
const profile: DashboardProfileMember = { serverId: "5", profile: null, birthday: null, requests: [] }
// A live client that answers member queries by function name and records every request
function liveClient(profileView = profile) {
    const watched: string[] = [],
        requests: Array<{ name: string; operation?: unknown; show?: boolean }> = []
    const results: Record<string, unknown> = { "showcases:member": showcases(), "profiles:member": profileView },
        listeners = new Set<() => void>(),
        looks: unknown[] = []
    let nextJob = 0,
        refusal = "",
        holdNext = false,
        releasePending: (() => void) | null = null
    const client = {
        connectionState: () => ({ isWebSocketConnected: true }),
        subscribeToConnectionState: () => () => {},
        watchQuery: (ref: unknown) => {
            const name = getFunctionName(ref as never)
            watched.push(name)
            return {
                localQueryResult: () => results[name],
                onUpdate: (listener: () => void) => {
                    listeners.add(listener)
                    return () => listeners.delete(listener)
                },
            }
        },
        action: async () => {
            throw new Error("Unexpected action")
        },
        mutation: async (ref: unknown, args: { operation?: unknown; show?: boolean }) => {
            if (getFunctionName(ref as never) === "showcases:look") {
                looks.push(args)
                return null
            }
            requests.push({
                name: getFunctionName(ref as never),
                ...(args.operation ? { operation: args.operation } : {}),
                ...(args.show !== undefined ? { show: args.show } : {}),
            })
            if (holdNext) {
                holdNext = false
                await new Promise<void>((resolve) => {
                    releasePending = resolve
                })
            }
            if (refusal) throw new ConvexError({ error: refusal })
            return { jobId: `job${++nextJob}` }
        },
    } as unknown as ConvexReactClient
    const refuse = (error: string) => {
        refusal = error
    }
    // Publishes a new live result to the mounted page, as a Convex subscription update does
    const publish = (name: string, value: unknown) => {
        results[name] = value
        listeners.forEach((listener) => listener())
    }
    const holdNextMutation = () => {
        holdNext = true
        return () => {
            const release = releasePending
            releasePending = null
            release?.()
        }
    }
    return { client, watched, requests, looks, publish, refuse, holdNextMutation }
}

test("A member server with showcases and profiles opens a member page for each and no manager section", async () => {
    const live = liveClient()
    const session: WebSession = {
        sessionToken: "synthetic-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: 1,
        user: { id: "1", name: "Synthetic member" },
        mode: "multi",
        servers: [],
        memberServers: [{ id: "5", name: "Member server", icon: null, features: ["showcase", "profile"] }],
    }
    const ui = render(createElement(ServerDashboard, { session, client: live.client, accessAvailable: true }))
    assert.ok(ui.getByText("Open showcases and profile"))
    await act(async () => {
        fireEvent.click(ui.getByRole("link", { name: "Open member features in Member server" }))
    })
    assert.ok(ui.getByRole("region", { name: "Your showcases" }))
    assert.ok(ui.queryByRole("navigation", { name: "Configuration sections" }) === null)
    await act(async () => {
        fireEvent.click(within(ui.getByRole("navigation", { name: "Your pages" })).getByText("Your profile"))
    })
    assert.ok(ui.getByRole("region", { name: "Your profile" }))
    assert.deepEqual(live.watched, ["showcases:member", "profiles:member"])
})

test("Members post, edit and delete their showcases, each as a request for the bot", async () => {
    const live = liveClient()
    const ui = render(
        createElement(ShowcaseMember, {
            client: live.client,
            sessionToken: "synthetic-session",
            serverId: "5",
            connected: true,
        }),
    )
    const post = within(ui.getByRole("region", { name: "Post a showcase", hidden: true }))
    fireEvent.change(post.getByLabelText("Title"), { target: { value: " New game " } })
    fireEvent.change(post.getByLabelText("Text"), { target: { value: "Text" } })
    fireEvent.change(post.getByLabelText(/^Links, one per line/), {
        target: { value: "https://example.org/a.png\n\nhttps://example.org/b" },
    })
    await act(async () => {
        fireEvent.click(post.getByRole("button", { name: "Post showcase" }))
    })
    const mine = within(ui.getByRole("region", { name: "Your showcases" }))
    await act(async () => {
        fireEvent.click(mine.getByRole("button", { name: "Edit" }))
    })
    fireEvent.change(mine.getByLabelText("Title"), { target: { value: "Renamed" } })
    await act(async () => {
        fireEvent.click(mine.getByRole("button", { name: "Save changes" }))
    })
    // Optimistic pending-job latch holds Delete disabled until the edit request settles in remote.requests
    const deleteButton = () => mine.getByRole("button", { name: "Delete My game" }) as HTMLButtonElement
    assert.equal(mine.queryByRole("button", { name: "Delete My game" }), null)
    const save = mine.getByRole("button", { name: "Save changes" }) as HTMLButtonElement
    assert.equal(save.disabled, true)
    await act(async () => {
        fireEvent.click(save)
    })
    assert.equal(live.requests.length, 2)
    await act(async () => {
        live.publish(
            "showcases:member",
            showcases({
                requests: [
                    {
                        id: "job2",
                        actorId: "1",
                        operation: {
                            type: "edit",
                            showcaseNo: 1,
                            title: "Renamed",
                            text: "Built it",
                            links: ["https://example.org/"],
                        },
                        state: "applied",
                        createdAt: 1,
                        expiresAt: 2,
                    },
                ],
            }),
        )
    })
    assert.equal(deleteButton().disabled, false)
    await act(async () => {
        fireEvent.click(deleteButton())
    })
    assert.equal(live.requests.length, 2, "it asks once more first")
    await act(async () => {
        fireEvent.click(mine.getByRole("button", { name: "Delete both" }))
    })
    assert.deepEqual(
        live.requests.map((row) => row.operation),
        [
            {
                type: "create",
                title: "New game",
                text: "Text",
                links: ["https://example.org/a.png", "https://example.org/b"],
            },
            { type: "edit", showcaseNo: 1, title: "Renamed", text: "Built it", links: ["https://example.org/"] },
            { type: "delete", showcaseNo: 1 },
        ],
    )
    assert.equal(ui.queryByText(/at once/), null, "a limit shows only once it is reached")
})

test("The page asks for the channel's tags once, and an author chooses them for a new showcase and changes them later", async () => {
    const live = liveClient()
    const channel = {
        id: "40",
        forum: true,
        tagRequired: true,
        tags: [
            { id: "71", name: "Bot" },
            { id: "72", name: "Art" },
        ],
    }
    const ui = render(
        createElement(ShowcaseMember, {
            client: live.client,
            sessionToken: "synthetic-session",
            serverId: "5",
            connected: true,
        }),
    )
    const post = within(ui.getByRole("region", { name: "Post a showcase", hidden: true }))
    assert.equal(post.queryByRole("checkbox", { name: "Bot", hidden: true }), null)
    const first = showcases().showcases[0]!
    await act(async () => {
        live.publish(
            "showcases:member",
            showcases({
                channel,
                showcases: [
                    { ...first, tagIds: ["72"] },
                    { ...first, showcaseNo: 2, title: "Old" },
                ],
            }),
        )
    })
    assert.equal(live.looks.length, 1)
    fireEvent.change(post.getByLabelText("Title"), { target: { value: "New game" } })
    fireEvent.change(post.getByLabelText("Text"), { target: { value: "Text" } })
    const send = () => post.getByRole("button", { name: "Post showcase", hidden: true }) as HTMLButtonElement
    assert.equal(send().disabled, true, "the channel wants a tag")
    fireEvent.click(post.getByRole("checkbox", { name: "Bot", hidden: true }))
    await act(async () => {
        fireEvent.click(send())
    })
    const mine = within(ui.getByRole("region", { name: "Your showcases" }))
    assert.ok(mine.getByText("Art"))
    await act(async () => {
        fireEvent.click(mine.getAllByRole("button", { name: "Edit" })[0]!)
    })
    assert.equal((mine.getByRole("checkbox", { name: "Art" }) as HTMLInputElement).checked, true)
    fireEvent.click(mine.getByRole("checkbox", { name: "Bot" }))
    await act(async () => {
        fireEvent.click(mine.getByRole("button", { name: "Save changes" }))
    })
    assert.deepEqual(
        live.requests.map((row) => (row.operation as { tagIds?: string[] }).tagIds),
        [["71"], ["71", "72"]],
    )
})

test("Members page through older showcases, each with its edit and delete controls", async () => {
    const live = liveClient(),
        cursors: Array<string | null | undefined> = []
    const newest = showcases({ nextCursor: "page-2" }),
        older = showcases({ showcases: [{ ...newest.showcases[0]!, showcaseNo: 2, title: "Old game" }] })
    const client = {
        ...live.client,
        watchQuery: (_ref: unknown, args: { cursor?: string | null }) => {
            cursors.push(args.cursor)
            return {
                localQueryResult: () => (args.cursor === "page-2" ? older : newest),
                onUpdate: () => () => {},
            }
        },
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(ShowcaseMember, { client, sessionToken: "synthetic-session", serverId: "5", connected: true }),
    )
    const list = within(ui.getByRole("region", { name: "Your showcases" }))
    assert.equal((list.getByRole("button", { name: "Newer" }) as HTMLButtonElement).disabled, true)
    await act(async () => {
        fireEvent.click(list.getByRole("button", { name: "Older" }))
    })
    assert.ok(list.getByRole("button", { name: "Delete Old game" }))
    assert.equal((list.getByRole("button", { name: "Older" }) as HTMLButtonElement).disabled, true)
    await act(async () => {
        fireEvent.click(list.getByRole("button", { name: "Newer" }))
    })
    assert.ok(list.getByRole("button", { name: "Delete My game" }))
    assert.deepEqual(cursors, [null, "page-2", null])
})

test("Members save and delete their profile, with the accent color optional", async () => {
    const live = liveClient()
    const ui = render(
        createElement(ProfileMember, {
            client: live.client,
            sessionToken: "synthetic-session",
            serverId: "5",
            connected: true,
        }),
    )
    fireEvent.change(ui.getByLabelText("Bio"), { target: { value: "Hi" } })
    fireEvent.click(ui.getByLabelText("Use an accent color"))
    fireEvent.change(ui.getByLabelText("Accent color"), { target: { value: "#ff0000" } })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Save profile" }))
    })
    assert.deepEqual(live.requests, [
        {
            name: "profiles:request",
            operation: { type: "save", bio: "Hi", links: [], color: 0xff0000 },
        },
    ])
})

test("A profile that is typed but not saved is there again after leaving the page, and deleting one asks first", async () => {
    const live = liveClient({
        ...profile,
        profile: { bio: "Old", links: [], color: null, updatedAt: 1 },
    } as unknown as DashboardProfileMember)
    const scope = { userId: "1", serverId: "5", section: "profile" }
    const open = () =>
        render(
            createElement(
                MemberDraftScopeProvider,
                { value: scope },
                createElement(ProfileMember, {
                    client: live.client,
                    sessionToken: "synthetic-session",
                    serverId: "5",
                    connected: true,
                }),
            ),
        )
    const first = open()
    fireEvent.change(first.getByLabelText("Bio"), { target: { value: "A long text about me" } })
    cleanup()
    const again = open()
    assert.equal((again.getByLabelText("Bio") as HTMLTextAreaElement).value, "A long text about me")
    await act(async () => {
        fireEvent.click(again.getByRole("button", { name: "Delete profile" }))
    })
    assert.equal(live.requests.length, 0)
    await act(async () => {
        fireEvent.click(again.getByRole("button", { name: "Delete it" }))
    })
    assert.deepEqual(
        live.requests.map((row) => row.name),
        ["profiles:remove"],
    )
    window.sessionStorage.clear()
})

test("The birthday choice shows only with a birthday sign-up, follows its saved state and saves on its own", async () => {
    const open = (view: DashboardProfileMember) => {
        const live = liveClient(view)
        const ui = render(
            createElement(ProfileMember, {
                client: live.client,
                sessionToken: "synthetic-session",
                serverId: "5",
                connected: true,
            }),
        )
        return { live, ui, box: () => ui.queryByLabelText(/^Show my birthday \(month and day\) on my profile/) }
    }
    const none = open(profile)
    assert.ok(!none.box(), "No birthday choice without a birthday sign-up")
    assert.ok(none.ui.getByText(/save it with !milestone in a direct message/))
    cleanup()
    const off = open({ ...profile, birthday: { show: false } })
    const box = off.box() as HTMLInputElement
    assert.equal(box.checked, false)
    // Without a saved profile there is nothing to show it on yet, which the choice says
    assert.ok(off.ui.getByLabelText(/once it is saved/))
    const releaseBirthday = off.live.holdNextMutation()
    fireEvent.click(box)
    assert.deepEqual(off.live.requests, [{ name: "profiles:birthday", show: true }])
    // The box optimistically latches to checked and stays disabled while the save is in flight
    assert.equal(box.checked, true)
    assert.equal(box.disabled, true)
    await act(async () => {
        releaseBirthday()
    })
    assert.equal(box.checked, true)
    assert.equal(box.disabled, false)
    // Live query confirmation keeps the checked state and releases the optimistic latch
    await act(async () => {
        off.live.publish("profiles:member", { ...profile, birthday: { show: true } })
    })
    assert.equal(box.checked, true)
    assert.equal(box.disabled, false)
    await act(async () => {
        off.live.publish("profiles:member", { ...profile, birthday: { show: false } })
    })
    assert.equal(box.checked, false)
    cleanup()
    const on = open({ ...profile, birthday: { show: true } })
    assert.equal((on.box() as HTMLInputElement).checked, true)
    // A profile save leaves the choice out
    await act(async () => {
        fireEvent.click(on.ui.getByRole("button", { name: "Save profile" }))
    })
    assert.deepEqual(on.live.requests, [
        { name: "profiles:request", operation: { type: "save", bio: "", links: [], color: null } },
    ])
    // Removing the birthday elsewhere takes the box off the open page
    await act(async () => {
        on.live.publish("profiles:member", profile)
    })
    assert.ok(!on.box(), "No birthday choice once the sign-up is gone")
})

test("The profile page names roles and members blocked by both saved lists", () => {
    const access = { allowRoleIds: ["88"], blockRoleIds: ["88"], allowUserIds: ["99"], blockUserIds: ["99"] }
    const ui = render(
        createElement(ProfileSettings, {
            remote: {
                family: "profile",
                serverId: "2",
                configRevision: 1,
                jobs: [],
                data: { settings: { enabled: true, cooldownSeconds: 30 }, access },
            },
            connected: true,
            catalog: { serverId: "2", roles: [{ id: "88", name: "Guests", position: 1 }], channels: [] },
            queue: async () => {
                throw new Error("The preview should not save")
            },
        }),
    )
    assert.ok(ui.getByRole("region", { name: "Message preview" }))
    assert.ok(ui.getByText(/On both lists, so blocked.*Guests.*99/))
})

test("The showcase section saves the channel, limits and access lists", async () => {
    const calls: Array<DashboardConfigurationOperationMap["showcase"]> = []
    const access = { allowRoleIds: [], blockRoleIds: [], allowUserIds: [], blockUserIds: [] }
    const props = {
        remote: {
            family: "showcase",
            serverId: "2",
            configRevision: 1,
            jobs: [],
            data: { settings: { enabled: false, channelId: null, maxPerMember: null, intervalMinutes: null }, access },
        },
        connected: true,
        catalog: { serverId: "2", roles: [], channels: [{ id: "40", name: "showcase", type: 0 }] },
        queue: async (operation: DashboardConfigurationOperationMap["showcase"], revision: number) => {
            calls.push(operation)
            return { queued: true, conflict: false, revision, jobId: "job1" }
        },
    } as unknown as ConfigSectionProps<"showcase">
    const ui = render(createElement(ShowcaseSettings, props))
    const power = within(ui.getByRole("region", { name: "Showcases", hidden: true }))
    fireEvent.click(power.getByRole("checkbox", { name: "Showcases", hidden: true }))
    await act(async () => {
        fireEvent.click(power.getByRole("button", { name: "Save changes", hidden: true }))
    })
    // The switch carries the other settings as they are saved
    assert.deepEqual(calls.splice(0), [
        { type: "settings", enabled: true, channelId: null, maxPerMember: null, intervalMinutes: null },
    ])
    const form = within(ui.getByRole("region", { name: "Posting", hidden: true }))
    const picker = form.getByRole("combobox", { name: "Channel", hidden: true })
    fireEvent.change(picker, { target: { value: "show" } })
    fireEvent.keyDown(picker, { key: "Enter" })
    fireEvent.click(
        within(form.getByRole("group", { name: "Showcases per member", hidden: true })).getByRole("radio", {
            name: "Other",
            hidden: true,
        }),
    )
    fireEvent.change(form.getByLabelText("Most showcases"), { target: { value: "2" } })
    await act(async () => {
        fireEvent.submit(form.getByRole("combobox", { name: "Channel", hidden: true }).closest("form")!)
    })
    assert.deepEqual(calls, [
        { type: "settings", enabled: false, channelId: "40", maxPerMember: 2, intervalMinutes: null },
    ])
})

test("The showcase channel picker offers forum and media channels alongside text and announcement channels", async () => {
    const calls: Array<DashboardConfigurationOperationMap["showcase"]> = []
    const access = { allowRoleIds: [], blockRoleIds: [], allowUserIds: [], blockUserIds: [] }
    const props = {
        remote: {
            family: "showcase",
            serverId: "2",
            configRevision: 1,
            jobs: [],
            data: { settings: { enabled: true, channelId: null, maxPerMember: null, intervalMinutes: null }, access },
        },
        connected: true,
        catalog: {
            serverId: "2",
            roles: [],
            channels: [
                { id: "40", name: "showcase-text", type: 0 },
                { id: "41", name: "showcase-forum", type: 15 },
                { id: "42", name: "showcase-media", type: 16 },
                { id: "43", name: "showcase-voice", type: 2 },
            ],
        },
        queue: async (operation: DashboardConfigurationOperationMap["showcase"], revision: number) => {
            calls.push(operation)
            return { queued: true, conflict: false, revision, jobId: "job1" }
        },
    } as unknown as ConfigSectionProps<"showcase">
    const ui = render(createElement(ShowcaseSettings, props))
    const form = within(ui.getByRole("region", { name: "Posting", hidden: true }))
    const picker = form.getByRole("combobox", { name: "Channel", hidden: true })
    fireEvent.change(picker, { target: { value: "showcase-voice" } })
    assert.ok(form.queryByRole("option", { name: /showcase-voice/, hidden: true }) === null)
    fireEvent.change(picker, { target: { value: "showcase-media" } })
    assert.ok(form.getByRole("option", { name: /showcase-media/, hidden: true }))
    fireEvent.change(picker, { target: { value: "showcase-forum" } })
    fireEvent.keyDown(picker, { key: "Enter" })
    await act(async () => {
        fireEvent.submit(form.getByRole("combobox", { name: "Channel", hidden: true }).closest("form")!)
    })
    assert.deepEqual(calls, [
        { type: "settings", enabled: true, channelId: "41", maxPerMember: null, intervalMinutes: null },
    ])
})

test("Showcase requests keep the draft until confirmed and restore rejected changes only in the same server", async () => {
    const live = liveClient()
    const page = (serverId = "5", connected = true) =>
        createElement(ShowcaseMember, {
            client: live.client,
            sessionToken: "synthetic-session",
            serverId,
            connected,
        })
    const ui = render(page())
    const form = () => within(ui.getByRole("region", { name: "Post a showcase", hidden: true }))
    const title = () => form().getByLabelText("Title") as HTMLInputElement
    const post = () => form().getByRole("button", { name: "Post showcase" }) as HTMLButtonElement
    fireEvent.change(title(), { target: { value: "Arcade" } })
    fireEvent.change(form().getByLabelText("Text"), { target: { value: "Original" } })
    await act(async () => {
        fireEvent.click(post())
    })
    assert.equal(title().value, "Arcade")
    assert.equal(post().disabled, true)
    const request = {
        id: "job1",
        actorId: "1",
        createdAt: 1,
        expiresAt: 2,
        operation: { type: "create" as const, title: "Arcade", text: "Original", links: [] },
    }
    const publish = (requests: DashboardShowcaseMember["requests"], serverId = "5") =>
        act(() => live.publish("showcases:member", showcases({ serverId, requests })))
    publish([{ ...request, state: "queued" }])
    ui.rerender(page("5", false))
    assert.equal(post().disabled, true)
    ui.rerender(page("6"))
    publish([], "6")
    assert.equal(title().value, "")
    ui.rerender(page())
    publish([{ ...request, state: "failed", error: "Edit the link" }])
    assert.equal(title().value, "Arcade")
    assert.match(form().getByRole("alert").textContent!, /^Edit the link/)
    assert.equal(post().disabled, false)
    fireEvent.change(title(), { target: { value: "Revised" } })
    await act(async () => {
        fireEvent.click(post())
    })
    const retry = { ...request, id: "job2", operation: { ...request.operation, title: "Revised" } }
    publish([{ ...retry, state: "failed", unconfirmed: true, error: "Waiting for staff" }])
    assert.equal(post().disabled, true)
    assert.equal(title().value, "Revised")
    fireEvent.click(post())
    assert.equal(live.requests.length, 2)
    publish([{ ...retry, state: "applied" }])
    assert.equal(title().value, "")
    assert.equal(post().disabled, false)
})

test("A rejected showcase edit stays open and can be corrected beside its error", async () => {
    const live = liveClient()
    const ui = render(
        createElement(ShowcaseMember, {
            client: live.client,
            sessionToken: "synthetic-session",
            serverId: "5",
            connected: true,
        }),
    )
    const mine = within(ui.getByRole("region", { name: "Your showcases" }))
    fireEvent.click(mine.getByRole("button", { name: "Edit" }))
    const text = mine.getByLabelText("Text") as HTMLTextAreaElement
    fireEvent.change(text, { target: { value: "Updated" } })
    const save = mine.getByRole("button", { name: "Save changes" }) as HTMLButtonElement
    await act(async () => {
        fireEvent.click(save)
    })
    assert.equal(save.disabled, true)
    act(() =>
        live.publish(
            "showcases:member",
            showcases({
                requests: [
                    {
                        id: "job1",
                        actorId: "1",
                        state: "failed",
                        error: "Change the text",
                        createdAt: 1,
                        expiresAt: 2,
                        operation: { type: "edit", showcaseNo: 1, title: "My game", text: "Updated", links: [] },
                    },
                ],
            }),
        ),
    )
    assert.match(mine.getByRole("alert").textContent!, /^Change the text/)
    assert.equal(text.value, "Updated")
    assert.equal(save.disabled, false)
    fireEvent.change(text, { target: { value: "Corrected" } })
    await act(async () => {
        fireEvent.click(save)
    })
    assert.equal(live.requests.length, 2)
    assert.equal((live.requests[1]!.operation as { text: string }).text, "Corrected")
})

const three = showcases({
    showcases: ["First", "Second", "Third"].map((title, index) => ({
        ...showcases().showcases[0]!,
        showcaseNo: index + 1,
        title,
    })),
})
const remove = async (ui: ReturnType<typeof render>, title: string) => {
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: `Delete ${title}` }))
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Delete both" }))
    })
}

test("Several showcases are deleted in a row, and one that is refused says why in its own row", async () => {
    const live = liveClient()
    live.publish("showcases:member", three)
    const ui = render(
        createElement(ShowcaseMember, {
            client: live.client,
            sessionToken: "synthetic-session",
            serverId: "5",
            connected: true,
        }),
    )
    const row = (title: string) => ui.getByRole("heading", { name: title }).closest("article")!
    await remove(ui, "First")
    await remove(ui, "Second")
    live.refuse("Wait for your earlier requests to finish")
    await remove(ui, "Third")
    assert.deepEqual(
        live.requests.map((request) => request.operation),
        [1, 2, 3].map((showcaseNo) => ({ type: "delete", showcaseNo })),
    )
    assert.match(row("First").textContent!, /Deleting…/)
    assert.match(row("Second").textContent!, /Deleting…/)
    assert.equal(ui.getAllByRole("alert").length, 1)
    assert.match(within(row("Third")).getByRole("alert").textContent!, /^Wait for your earlier requests to finish/)
    await act(async () => {
        fireEvent.click(within(row("Third")).getByRole("button", { name: "Close" }))
    })
    assert.equal(ui.queryByRole("alert") === null, true)
    window.localStorage.clear()
})

test("An old failure goes once a newer request about the same worked, and one without a place on the page can be closed", async () => {
    const live = liveClient()
    const request = (id: string, showcaseNo: number, state: "applied" | "failed") => ({
        id,
        actorId: "1",
        state,
        ...(state === "failed" ? { error: `Reason of ${id}` } : {}),
        createdAt: 1,
        expiresAt: 2,
        operation: { type: "edit" as const, showcaseNo, title: `Title ${id}`, text: "Text", links: [] },
    })
    // Showcase 9 is on another page of the list
    live.publish(
        "showcases:member",
        showcases({ requests: [request("c", 1, "applied"), request("b", 9, "failed"), request("a", 1, "failed")] }),
    )
    const ui = render(
        createElement(ShowcaseMember, {
            client: live.client,
            sessionToken: "synthetic-session",
            serverId: "5",
            connected: true,
        }),
    )
    assert.equal(ui.queryByText("Reason of a") === null, true)
    const list = ui.getByRole("list", { name: "Not done yet" })
    assert.match(list.textContent!, /Reason of b/)
    fireEvent.click(within(list).getByRole("button", { name: "Close" }))
    assert.equal(ui.queryByText("Reason of b") === null, true)
    window.localStorage.clear()
})

test("A profile text the bot refused is still there after a reload, and goes once a profile with it is saved", async () => {
    const live = liveClient({
        ...profile,
        profile: { bio: "Old", links: [], color: null, updatedAt: 1 },
    } as unknown as DashboardProfileMember)
    const scope = { userId: "1", serverId: "5", section: "profile" }
    const open = () =>
        render(
            createElement(
                MemberDraftScopeProvider,
                { value: scope },
                createElement(ProfileMember, {
                    client: live.client,
                    sessionToken: "synthetic-session",
                    serverId: "5",
                    connected: true,
                }),
            ),
        )
    const operation = { type: "save" as const, bio: "A long text", links: ["https://example.org/"], color: null }
    const saved = (state: "applied" | "failed", bio: string, links: string[], updatedAt: number) => ({
        ...profile,
        profile: { userId: "1", bio, links, color: null, updatedAt },
        requests: [
            {
                id: "job1",
                actorId: "1",
                operation,
                state,
                createdAt: 1,
                expiresAt: 2,
                ...(state === "failed" ? { error: "A filter blocked this text" } : {}),
            },
        ],
    })
    let ui = open()
    const bio = () => (ui.getByLabelText("Bio") as HTMLTextAreaElement).value
    fireEvent.change(ui.getByLabelText("Bio"), { target: { value: "A long text" } })
    // The backend stores the address in its full form, which counts as the same
    fireEvent.change(ui.getByLabelText(/^Links/), { target: { value: "https://example.org" } })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Save profile" }))
    })
    await act(async () => live.publish("profiles:member", saved("failed", "Old", [], 1)))
    assert.match(ui.getByRole("alert").textContent!, /^A filter blocked this text/)
    cleanup()
    ui = open()
    assert.equal(bio(), "A long text")
    await act(async () => live.publish("profiles:member", saved("applied", "A long text", operation.links, 2)))
    assert.equal(bio(), "A long text")
    assert.equal(window.sessionStorage.length, 0, "a saved text is no draft anymore")
    window.sessionStorage.clear()
})

test("A page that could not be loaded offers another try", async () => {
    for (const View of [ShowcaseMember, ProfileMember]) {
        let tries = 0
        const client = {
            watchQuery: () => ({
                localQueryResult: () => {
                    throw new Error("Synthetic refusal")
                },
                onUpdate: () => () => {},
            }),
        } as unknown as ConvexReactClient
        const ui = render(
            createElement(
                LoadAgainContext,
                { value: { retry: () => tries++, busy: false } },
                createElement(View, { client, sessionToken: "synthetic-session", serverId: "5", connected: true }),
            ),
        )
        fireEvent.click(ui.getByRole("button", { name: "Try again" }))
        assert.equal(tries, 1)
        cleanup()
    }
})

test("A reached limit says when or how the next showcase can go out", async () => {
    const day = 1440
    for (const [settings, createdAt, told] of [
        [{ maxPerMember: 1, intervalMinutes: null }, 1, /Only 1 showcase at once/],
        [{ maxPerMember: 3, intervalMinutes: day }, Date.now(), /The next one can go out/],
        [{ maxPerMember: 3, intervalMinutes: day }, 1, null],
    ] as const) {
        const live = liveClient()
        const view = showcases()
        live.publish("showcases:member", {
            ...view,
            settings: { ...view.settings, ...settings },
            showcases: view.showcases.map((row) => ({ ...row, createdAt })),
        })
        const ui = render(
            createElement(ShowcaseMember, {
                client: live.client,
                sessionToken: "synthetic-session",
                serverId: "5",
                connected: true,
            }),
        )
        assert.equal(
            ui.queryByText(/Only 1 showcase at once|The next one can go out/)?.textContent !== undefined,
            told !== null,
        )
        if (told) assert.ok(ui.getByText(told))
        cleanup()
    }
})
