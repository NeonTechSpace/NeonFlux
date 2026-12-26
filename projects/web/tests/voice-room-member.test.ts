import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { getFunctionName } from "convex/server"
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
afterEach(cleanup)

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
        nextJob = 0
    const requests: VoiceMemberOperation[] = [],
        listeners = new Set<() => void>()
    const publish = (next: DashboardVoiceMember) => {
        current = next
        listeners.forEach((listener) => listener())
    }
    const settle = async () => {
        const operation = requests.at(-1)
        if (!operation) return
        await act(async () => {
            publish({
                ...current,
                requests: [
                    {
                        id: `job${nextJob}`,
                        actorId: "20",
                        operation,
                        state: "applied",
                        createdAt: 1,
                        expiresAt: 2,
                    },
                    ...current.requests,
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
                localQueryResult: () => current,
                onUpdate: (listener: () => void) => {
                    listeners.add(listener)
                    return () => listeners.delete(listener)
                },
            }
        },
        mutation: async (ref: unknown, args: { operation: VoiceMemberOperation }) => {
            assert.equal(getFunctionName(ref as never), "voice:request")
            requests.push(args.operation)
            return { jobId: `job${++nextJob}` }
        },
    } as unknown as ConvexReactClient
    const ui = render(createElement(VoiceRoomMember, { client, sessionToken: "token", serverId: "5", connected }))
    return { ui, requests, publish, settle }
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

test("Every control sends its request, and the bot decides the rest", async () => {
    const { ui, requests, settle } = open({ serverId: "5", rooms: [room()], requests: [] })
    const hidden = () => ui.getByLabelText(/^Hidden/) as HTMLInputElement
    await flip(ui, /^Locked/)
    // Pending-job latch disables follow-up controls until remote.requests settles the queued job
    assert.equal(hidden().disabled, true)
    await flip(ui, /^Hidden/)
    assert.equal(requests.length, 1)
    await settle()
    assert.equal(hidden().disabled, false)
    await flip(ui, /^Hidden/)
    await settle()
    fireEvent.change(ui.getByLabelText("Room name"), { target: { value: " Late night " } })
    await click(ui, "Rename")
    await settle()
    fireEvent.change(ui.getByLabelText(/^How many people fit/), { target: { value: "0" } })
    await click(ui, "Set limit")
    await settle()
    fireEvent.change(ui.getByLabelText(/^Voice region/), { target: { value: "eu-west" } })
    await click(ui, "Set region")
    await settle()
    fireEvent.change(ui.getByLabelText(/^Member ID/), { target: { value: "<@100000000000002>" } })
    await click(ui, "Allow")
    await settle()
    assert.ok(ui.getByText(/^Member 100000000000002 can join/))
    // The field empties once the bot has the request, so the next member is never the last one by mistake
    const member = () => ui.getByLabelText(/^Member ID/) as HTMLInputElement
    assert.equal(member().value, "")
    fireEvent.change(member(), { target: { value: "100000000000002" } })
    await click(ui, "Block")
    await settle()
    fireEvent.change(member(), { target: { value: "100000000000002" } })
    await click(ui, "Give room")
    assert.equal(requests.at(-1)?.type, "block", "giving the room away asks once more")
    await click(ui, "Give it away")
    await settle()
    const roomId = "100",
        userId = "100000000000002"
    assert.deepEqual(requests, [
        { type: "lock", roomId },
        { type: "hide", roomId },
        { type: "rename", roomId, name: "Late night" },
        { type: "limit", roomId, limit: 0 },
        { type: "region", roomId, region: "eu-west" },
        { type: "allow", roomId, userId },
        { type: "block", roomId, userId },
        { type: "transfer", roomId, userId },
    ])
})

test("A locked and hidden room offers unlock and show, and bad values send nothing", async () => {
    const { ui, requests, settle } = open({
        serverId: "5",
        rooms: [room({ view: { ...view, locked: true, hidden: true, region: "eu-west" } })],
        requests: [],
    })
    const hidden = () => ui.getByLabelText(/^Hidden/) as HTMLInputElement
    assert.equal((ui.getByLabelText(/^Locked/) as HTMLInputElement).checked, true)
    assert.equal(hidden().checked, true)
    assert.equal((ui.getByLabelText(/^Voice region/) as HTMLInputElement).value, "eu-west")
    await flip(ui, /^Locked/)
    assert.equal(hidden().disabled, true)
    await settle()
    assert.equal(hidden().disabled, false)
    await flip(ui, /^Hidden/)
    await settle()
    assert.deepEqual(requests, [
        { type: "unlock", roomId: "100" },
        { type: "show", roomId: "100" },
    ])
    fireEvent.change(ui.getByLabelText(/^Member ID/), { target: { value: "someone" } })
    assert.equal((ui.getByRole("button", { name: "Allow" }) as HTMLButtonElement).disabled, true)
    fireEvent.change(ui.getByLabelText(/^How many people fit/), { target: { value: "abc" } })
    assert.equal((ui.getByRole("button", { name: "Set limit" }) as HTMLButtonElement).disabled, true)
    fireEvent.change(ui.getByLabelText(/^Voice region/), { target: { value: "not*valid" } })
    assert.equal((ui.getByRole("button", { name: "Set region" }) as HTMLButtonElement).disabled, true)
})

test("A pending request holds the controls and a refusal shows with its reason", async () => {
    const { ui } = open({
        serverId: "5",
        rooms: [room()],
        requests: [
            {
                id: "job2",
                actorId: "20",
                operation: { type: "lock", roomId: "100" },
                state: "failed",
                createdAt: 1,
                expiresAt: 2,
                error: "They must be in your room",
            },
            {
                id: "job3",
                actorId: "20",
                operation: { type: "hide", roomId: "100" },
                state: "queued",
                createdAt: 1,
                expiresAt: 2,
            },
        ],
    })
    assert.equal((ui.getByLabelText(/^Locked/) as HTMLInputElement).disabled, true)
    assert.ok(ui.getByText("They must be in your room"))
    const listed = ui.getByRole("list", { name: "Not done yet" }).textContent!
    assert.match(listed, /Lock.*Did not work/)
    assert.match(listed, /Hide.*Waiting for the bot/)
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
