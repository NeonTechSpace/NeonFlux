import assert from "node:assert/strict"
import { afterEach, mock, test } from "node:test"
import { JSDOM } from "jsdom"
import { ConvexError } from "convex/values"
import { getFunctionName } from "convex/server"
import type { ConvexReactClient } from "convex/react"
import type { DashboardVerificationDesk } from "@neonflux/backend/dashboard-contracts"
import { createElement } from "react"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
const { render, fireEvent, cleanup, act, within } = await import("@testing-library/react")
const { VerificationMembers } = await import("../src/verification-members.tsx")
afterEach(() => {
    cleanup()
    mock.timers.reset()
})

type List = NonNullable<DashboardVerificationDesk["list"]>
const person = (id: string, name: string, standing: List["members"][number]["standing"]) => ({
    id,
    name,
    username: name.toLowerCase(),
    standing,
})
function mounted(refusal?: string) {
    let data: DashboardVerificationDesk = { list: null, changes: [] },
        asked = 0
    const listeners = new Set<() => void>(),
        requests: Array<Record<string, unknown>> = []
    const client = {
        watchQuery: () => ({
            localQueryResult: () => data,
            onUpdate: (listener: () => void) => {
                listeners.add(listener)
                return () => listeners.delete(listener)
            },
        }),
        mutation: async (ref: unknown, { sessionToken: _, serverId: __, ...args }: Record<string, unknown>) => {
            const name = getFunctionName(ref as never)
            requests.push({ name, ...args })
            if (name.endsWith(":change") && refusal) throw new ConvexError({ error: refusal })
            return { requestedAt: ++asked }
        },
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(VerificationMembers, {
            client,
            sessionToken: "synthetic-session",
            serverId: "5",
            connected: true,
        }),
    )
    return {
        ui,
        requests,
        /** The bot answers the last request */
        answer: (
            members: List["members"],
            more: Partial<List> = {},
            changes: DashboardVerificationDesk["changes"] = [],
        ) =>
            act(async () => {
                data = {
                    list: {
                        requestedAt: asked,
                        state: "done",
                        filter: "waiting",
                        text: "",
                        offset: 0,
                        members,
                        ...more,
                    },
                    changes,
                }
                listeners.forEach((listener) => listener())
            }),
    }
}
const click = (element: Element) =>
    act(async () => {
        fireEvent.click(element)
    })

test("Someone who still has to verify is let in with one press, and taking it back asks first", async () => {
    const { ui, requests, answer } = mounted()
    await act(async () => {})
    assert.deepEqual(requests, [{ name: "verificationDesk:list", filter: "waiting", text: "", offset: 0 }])
    await answer([person("20", "Mara", "none"), person("21", "Otto", "staff"), person("22", "Kit", "earlier")])
    assert.ok(ui.getByText("Never has to verify"))
    assert.equal(ui.queryByRole("button", { name: "Mark Otto as verified" }), null)
    await click(ui.getByRole("button", { name: "Mark Mara as verified" }))
    assert.deepEqual(requests.at(-1), { name: "verificationDesk:change", memberId: "20", kind: "grant" })
    await answer([person("20", "Mara", "none")], {}, [{ memberId: "20", kind: "grant", state: "queued", createdAt: 1 }])
    assert.ok(ui.getByText("Letting them in…"))
    assert.equal(ui.queryByRole("button", { name: "Mark Mara as verified" }), null)
    await answer([person("20", "Mara", "verified")], {}, [
        { memberId: "20", kind: "grant", state: "done", createdAt: 1 },
    ])
    await click(ui.getByRole("button", { name: "Revoke Mara" }))
    assert.equal(requests.length, 2, "nothing happens before the question is answered")
    await click(within(ui.getByRole("group", { name: /Mara loses access/ })).getByRole("button", { name: "Revoke" }))
    assert.deepEqual(requests.at(-1), { name: "verificationDesk:change", memberId: "20", kind: "revoke" })
})

test("A change that did not work says why beside its member, and one that was refused above the list", async () => {
    const { ui, answer } = mounted("Someone is changing this member right now")
    await act(async () => {})
    await answer([person("20", "Mara", "none")], {}, [
        { memberId: "20", kind: "grant", state: "failed", createdAt: 1, error: "Fluxer kept the role" },
    ])
    const row = within(ui.getByRole("listitem"))
    assert.equal(row.getByRole("alert").textContent, "Fluxer kept the role")
    await click(row.getByRole("button", { name: "Mark Mara as verified" }))
    assert.ok(ui.getByText("Someone is changing this member right now"))
})

test("A typed name is looked for among everyone, and longer lists have more pages", async () => {
    mock.timers.enable({ apis: ["setTimeout"] })
    const { ui, requests, answer } = mounted()
    await act(async () => {})
    await answer([person("20", "Mara", "none")], { next: 27 })
    await click(ui.getByRole("button", { name: "More" }))
    assert.equal(requests.at(-1)!.offset, 27)
    await answer([person("30", "Ada", "none")], { offset: 27 })
    await click(ui.getByRole("button", { name: "Back" }))
    assert.equal(requests.at(-1)!.offset, 0)
    fireEvent.change(ui.getByRole("searchbox"), { target: { value: " Ot " } })
    await act(async () => mock.timers.tick(400))
    assert.deepEqual(requests.at(-1), { name: "verificationDesk:list", filter: "all", text: "Ot", offset: 0 })
    await answer([], { filter: "all", text: "Ot" })
    assert.ok(ui.getByText("Nobody has this name"))
})
