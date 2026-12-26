import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { getFunctionName } from "convex/server"
import { ConvexError } from "convex/values"
import type { ConvexReactClient } from "convex/react"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import type { DashboardVoiceMember } from "@neonflux/backend/dashboard-contracts"
import type { VoiceMemberOperation } from "@neonflux/contracts/voice"
import { VoiceRoomMember } from "../src/voice-room-member.tsx"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
const { render, fireEvent, cleanup, act } = await import("@testing-library/react")
afterEach(() => {
    cleanup()
    window.localStorage.clear()
})

const view = {
    name: "Study hall",
    userLimit: 4,
    hidden: false,
    locked: false,
    region: null,
    observedAt: Date.now(),
}
const room = (fields: Partial<DashboardVoiceMember["rooms"][number]> = {}) => ({
    channelId: "100",
    ownerId: "20",
    generatorChannelId: "50",
    createdAt: 1,
    view,
    ...fields,
})
function open(initial: DashboardVoiceMember, connected = true) {
    let current = initial,
        nextJob = 0,
        refusal = "",
        failed = false
    const requests: VoiceMemberOperation[] = [],
        listeners = new Set<() => void>()
    const publish = (next: DashboardVoiceMember) => {
        current = next
        listeners.forEach((listener) => listener())
    }
    /** The bot's answer to a request, the last one unless it is named by its number */
    const settle = async (error?: string, number = nextJob, view?: DashboardVoiceMember["rooms"][number]["view"]) => {
        const id = `job${number}`
        await act(async () => {
            publish({
                ...current,
                ...(view ? { rooms: [room({ view })] } : {}),
                requests: [
                    {
                        id,
                        actorId: "20",
                        operation: requests[number - 1]!,
                        state: error ? "failed" : "applied",
                        createdAt: 1,
                        expiresAt: 2,
                        ...(error ? { error } : {}),
                    },
                    ...current.requests.filter((row) => row.id !== id),
                ],
            })
        })
    }
    const client = {
        connectionState: () => ({ isWebSocketConnected: true }),
        subscribeToConnectionState: () => () => {},
        watchQuery: (ref: unknown) => {
            assert.equal(getFunctionName(ref as never), "voice:member")
            return {
                localQueryResult: () => {
                    if (failed) throw new Error("Synthetic refusal")
                    return current
                },
                onUpdate: (listener: () => void) => {
                    listeners.add(listener)
                    return () => listeners.delete(listener)
                },
            }
        },
        mutation: async (ref: unknown, args: { operation: VoiceMemberOperation }) => {
            assert.equal(getFunctionName(ref as never), "voice:request")
            if (refusal) throw new ConvexError({ error: refusal })
            requests.push(args.operation)
            return { jobId: `job${++nextJob}` }
        },
    } as unknown as ConvexReactClient
    const ui = render(createElement(VoiceRoomMember, { client, sessionToken: "token", serverId: "5", connected }))
    return {
        ui,
        requests,
        settle,
        refuse: (error: string) => {
            refusal = error
        },
        fail: () =>
            act(async () => {
                failed = true
                listeners.forEach((listener) => listener())
            }),
    }
}
const flip = async (ui: ReturnType<typeof render>, name: RegExp) => {
    await act(async () => {
        fireEvent.click(ui.getByLabelText(name))
    })
}
const click = async (ui: ReturnType<typeof render>, name: string) => {
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name }))
    })
}

test("A member without a room is told how to get one and sends nothing", async () => {
    const { ui, requests } = open({ serverId: "5", rooms: [], requests: [] })
    assert.ok(ui.getByText(/You have no room right now/))
    assert.equal(ui.queryByLabelText(/^Locked/) === null, true)
    await act(async () => {})
    assert.deepEqual(requests, [])
})

test("A room the bot has not read yet asks for one read when the page opens, and a recent read asks for none", async () => {
    const unread = open({ serverId: "5", rooms: [room({ view: undefined as never })], requests: [] })
    await act(async () => {})
    assert.deepEqual(unread.requests, [{ type: "lookup" }])
    cleanup()
    const recent = open({ serverId: "5", rooms: [room()], requests: [] })
    await act(async () => {})
    assert.deepEqual(recent.requests, [])
    // The controls show the room as it was last read
    const { ui } = recent
    assert.equal((ui.getByLabelText(/^Locked/) as HTMLInputElement).checked, false)
    assert.equal((ui.getByLabelText(/^Hidden/) as HTMLInputElement).checked, false)
    assert.equal((ui.getByLabelText(/^How many people fit/) as HTMLInputElement).value, "4")
})

test("Changes made in a row show at once and go out beside each other, each control on its own", async () => {
    const { ui, requests, settle } = open({ serverId: "5", rooms: [room()], requests: [] })
    const box = (name: RegExp) => ui.getByLabelText(name) as HTMLInputElement
    await flip(ui, /^Locked/)
    assert.deepEqual([box(/^Locked/).checked, box(/^Hidden/).disabled], [true, false])
    await flip(ui, /^Hidden/)
    fireEvent.change(ui.getByLabelText("Room name"), { target: { value: " Late night " } })
    await click(ui, "Rename")
    assert.ok(ui.getByRole("heading", { name: "Late night" }))
    assert.equal((ui.getByRole("button", { name: "Rename" }) as HTMLButtonElement).disabled, true)
    fireEvent.change(ui.getByLabelText(/^How many people fit/), { target: { value: "0" } })
    await click(ui, "Set limit")
    fireEvent.change(ui.getByLabelText(/^Voice region/), { target: { value: "eu-west" } })
    await click(ui, "Set region")
    const member = () => ui.getByLabelText(/^Member ID/) as HTMLInputElement
    fireEvent.change(member(), { target: { value: "<@100000000000002>" } })
    await click(ui, "Allow")
    // The field is free for the next friend, and each one stands below it until the bot answered
    assert.equal(member().value, "")
    fireEvent.change(member(), { target: { value: "100000000000003" } })
    await click(ui, "Allow")
    const waiting = () => ui.getByRole("list", { name: "Not done yet" }).textContent!
    assert.match(waiting(), /Allow member 100000000000003.*Waiting.*Allow member 100000000000002.*Waiting/)
    await settle(undefined, 6)
    assert.doesNotMatch(waiting(), /100000000000002/)
    fireEvent.change(member(), { target: { value: "100000000000002" } })
    await click(ui, "Give room")
    assert.equal(requests.at(-1)?.type, "allow", "giving the room away asks once more")
    await click(ui, "Give it away")
    const roomId = "100"
    assert.deepEqual(requests, [
        { type: "lock", roomId },
        { type: "hide", roomId },
        { type: "rename", roomId, name: "Late night" },
        { type: "limit", roomId, limit: 0 },
        { type: "region", roomId, region: "eu-west" },
        { type: "allow", roomId, userId: "100000000000002" },
        { type: "allow", roomId, userId: "100000000000003" },
        { type: "transfer", roomId, userId: "100000000000002" },
    ])
})

test("What the bot did stays, and what it refused goes back with the reason until that is closed", async () => {
    const { ui, settle } = open({ serverId: "5", rooms: [room()], requests: [] })
    const checked = (name: RegExp) => (ui.getByLabelText(name) as HTMLInputElement).checked
    await flip(ui, /^Locked/)
    await flip(ui, /^Hidden/)
    // The room's state comes with the bot's answer
    await settle(undefined, 1, { ...view, locked: true })
    await settle("Fluxer refused the channel change", 2)
    assert.deepEqual([checked(/^Locked/), checked(/^Hidden/)], [true, false])
    assert.match(ui.getByRole("alert").textContent!, /^Fluxer refused the channel change/)
    await click(ui, "Close")
    assert.equal(ui.queryByRole("alert") === null, true)
    // A name that was refused stays in the field, to be corrected
    fireEvent.change(ui.getByLabelText("Room name"), { target: { value: "Bad words" } })
    await click(ui, "Rename")
    await settle("Choose another name")
    assert.ok(ui.getByRole("heading", { name: "Study hall" }))
    assert.equal((ui.getByLabelText("Room name") as HTMLInputElement).value, "Bad words")
    fireEvent.change(ui.getByLabelText("Room name"), { target: { value: "Good words" } })
    await click(ui, "Rename")
    assert.equal(ui.queryByRole("alert") === null, true)
    await settle()
    assert.equal(ui.queryByText("Choose another name") === null, true, "a later name that worked speaks for it")
})

test("A change the website could not send goes back at once with the reason, and the others go on", async () => {
    const { ui, refuse } = open({ serverId: "5", rooms: [room()], requests: [] })
    const checked = (name: RegExp) => (ui.getByLabelText(name) as HTMLInputElement).checked
    await flip(ui, /^Locked/)
    refuse("Too many requests. Wait a minute and try again")
    await flip(ui, /^Hidden/)
    assert.deepEqual([checked(/^Locked/), checked(/^Hidden/)], [true, false])
    assert.match(ui.getByRole("alert").textContent!, /^Too many requests/)
})

test("A locked and hidden room offers unlock and show, and bad values send nothing", async () => {
    const { ui, requests } = open({
        serverId: "5",
        rooms: [room({ view: { ...view, locked: true, hidden: true, region: "eu-west" } })],
        requests: [],
    })
    assert.equal((ui.getByLabelText(/^Locked/) as HTMLInputElement).checked, true)
    assert.equal((ui.getByLabelText(/^Hidden/) as HTMLInputElement).checked, true)
    assert.equal((ui.getByLabelText(/^Voice region/) as HTMLInputElement).value, "eu-west")
    await flip(ui, /^Locked/)
    await flip(ui, /^Hidden/)
    // Another click while the first is on its way follows it, so the last choice counts
    await flip(ui, /^Hidden/)
    assert.equal((ui.getByLabelText(/^Hidden/) as HTMLInputElement).checked, true)
    assert.deepEqual(requests, [
        { type: "unlock", roomId: "100" },
        { type: "show", roomId: "100" },
        { type: "hide", roomId: "100" },
    ])
    fireEvent.change(ui.getByLabelText(/^Member ID/), { target: { value: "someone" } })
    assert.equal((ui.getByRole("button", { name: "Allow" }) as HTMLButtonElement).disabled, true)
    fireEvent.change(ui.getByLabelText(/^How many people fit/), { target: { value: "abc" } })
    assert.equal((ui.getByRole("button", { name: "Set limit" }) as HTMLButtonElement).disabled, true)
    fireEvent.change(ui.getByLabelText(/^Voice region/), { target: { value: "not*valid" } })
    assert.equal((ui.getByRole("button", { name: "Set region" }) as HTMLButtonElement).disabled, true)
})

test("Requests of an earlier visit show as they stand, and those about an earlier room stay out of this one", async () => {
    const earlier = (id: string, operation: VoiceMemberOperation, error?: string) => ({
        id,
        actorId: "20",
        operation,
        state: error ? ("failed" as const) : ("queued" as const),
        createdAt: 1,
        expiresAt: 2,
        ...(error ? { error } : {}),
    })
    const { ui } = open({
        serverId: "5",
        rooms: [room()],
        requests: [
            earlier("job4", { type: "hide", roomId: "100" }),
            earlier("job3", { type: "lock", roomId: "100" }, "They must be in your room"),
            earlier("job2", { type: "limit", roomId: "99", limit: 7 }),
            earlier("job1", { type: "rename", roomId: "99", name: "Old room" }, "Another room's reason"),
        ],
    })
    assert.equal((ui.getByLabelText(/^Hidden/) as HTMLInputElement).checked, true)
    // It is no news, so nothing announces it
    assert.equal(ui.queryByRole("alert") === null, true)
    assert.ok(ui.getByText("They must be in your room"))
    assert.equal(ui.queryByText("Another room's reason") === null, true)
    assert.equal((ui.getByRole("button", { name: "Set limit" }) as HTMLButtonElement).disabled, true)
})

test("A sign-in that ran out keeps what was typed, and the page says what is wrong", async () => {
    const live = open({ serverId: "5", rooms: [room()], requests: [] })
    fireEvent.change(live.ui.getByLabelText("Room name"), { target: { value: "Half typed" } })
    await live.fail()
    assert.match(live.ui.getByRole("alert").textContent!, /not available in this server right now/)
    const name = live.ui.getByLabelText("Room name") as HTMLInputElement
    assert.deepEqual([name.value, name.disabled], ["Half typed", true])
})

test("Background observedAt refresh preserves typed fields while syncing unmodified room values", async () => {
    let current: DashboardVoiceMember = {
        serverId: "5",
        rooms: [room()],
        requests: [],
    }
    const listeners = new Set<() => void>()
    const client = {
        watchQuery: () => ({
            localQueryResult: () => current,
            onUpdate: (listener: () => void) => {
                listeners.add(listener)
                return () => listeners.delete(listener)
            },
        }),
        mutation: async () => ({ jobId: "job1" }),
    } as unknown as ConvexReactClient
    const ui = render(createElement(VoiceRoomMember, { client, sessionToken: "token", serverId: "5", connected: true }))

    const nameInput = ui.getByLabelText("Room name") as HTMLInputElement
    const memberInput = ui.getByLabelText(/^Member ID/) as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: "Typing draft" } })
    fireEvent.change(memberInput, { target: { value: "100000000000099" } })

    // Background refresh updates observedAt and userLimit
    await act(async () => {
        current = {
            serverId: "5",
            rooms: [room({ view: { ...view, userLimit: 8, observedAt: view.observedAt + 5000 } })],
            requests: [],
        }
        listeners.forEach((listener) => listener())
    })

    // Typed fields stay intact while untouched Member limit updates cleanly
    assert.equal((ui.getByLabelText("Room name") as HTMLInputElement).value, "Typing draft")
    assert.equal((ui.getByLabelText(/^Member ID/) as HTMLInputElement).value, "100000000000099")
    assert.equal((ui.getByLabelText(/^How many people fit/) as HTMLInputElement).value, "8")
})
