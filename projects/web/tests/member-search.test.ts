import assert from "node:assert/strict"
import { test } from "node:test"
import type { ConvexReactClient } from "convex/react"
import { getFunctionName } from "convex/server"
import type { DashboardMemberSearch, DashboardMemberSearchResult } from "@neonflux/backend/dashboard-contracts"
import { createElement, useState } from "react"
import { act, fireEvent, render } from "./play-harness.ts"
import { IdList, MemberField } from "../src/configuration-fields.tsx"
import { MemberSearchProvider } from "../src/member-search.tsx"

type Found = DashboardMemberSearch["members"]
/** A dashboard whose searches the test answers, with a pause between keys that passes at once */
function page(field: typeof MemberField | typeof IdList, props: Record<string, unknown> = {}) {
    let row: DashboardMemberSearch | null = null,
        now = 1000,
        refusal: DashboardMemberSearchResult | undefined
    const asked: string[] = [],
        saved: string[] = [],
        listeners = new Set<() => void>()
    const client = {
        watchQuery: () => ({
            localQueryResult: () => row,
            onUpdate: (callback: () => void) => {
                listeners.add(callback)
                return () => listeners.delete(callback)
            },
        }),
        mutation: async (reference: Parameters<typeof getFunctionName>[0], { text }: { text: string }) => {
            assert.equal(getFunctionName(reference), "memberSearch:request")
            asked.push(text)
            if (refusal) return refusal
            row = { text, requestedAt: ++now, state: "queued", members: [] }
            return { status: "queued", requestedAt: now }
        },
    } as unknown as ConvexReactClient
    function Page() {
        const [value, setValue] = useState(String(props.value ?? ""))
        return createElement(
            MemberSearchProvider,
            { value: { client, sessionToken: "a.b", serverId: "2" } },
            createElement(
                "form",
                null,
                createElement(field as typeof MemberField, {
                    ...props,
                    value,
                    onChange: (next: string) => {
                        saved.push(next)
                        setValue(next)
                    },
                }),
                createElement("button", { type: "submit" }, "Save"),
            ),
        )
    }
    const ui = render(createElement(Page)),
        input = () => ui.getByRole("combobox") as HTMLInputElement
    return {
        ui,
        asked,
        saved,
        input,
        refuse: (next: DashboardMemberSearchResult) => {
            refusal = next
        },
        type: async (text: string, wait = 400) => {
            await act(async () => {
                fireEvent.focus(input())
                fireEvent.change(input(), { target: { value: text } })
            })
            await act(() => new Promise((resolve) => setTimeout(resolve, wait)))
        },
        answer: (members: Found, failure?: NonNullable<DashboardMemberSearch["failure"]>) =>
            act(async () => {
                row = { ...row!, state: failure ? "failed" : "done", members, ...(failure ? { failure } : {}) }
                for (const update of listeners) update()
            }),
        /** Another tab of the same person asks for someone else */
        elsewhere: () =>
            act(async () => {
                row = { text: "someone", requestedAt: ++now, state: "queued", members: [] }
                for (const update of listeners) update()
                await new Promise((resolve) => setTimeout(resolve, 800))
            }),
        choices: () => ui.queryAllByRole("option").map((option) => option.textContent),
        status: () => ui.queryByRole("status")?.textContent,
    }
}
const mara = { id: "300", name: "Mara", username: "mara_99" }

test("A member is found by name, chosen by it and shown with it, and the form gets the ID", async () => {
    const f = page(MemberField, { required: true })
    assert.ok(f.ui.getByLabelText("Member"))
    assert.equal(f.input().validity.valid, false)
    await f.type("m")
    assert.deepEqual(f.asked, [])
    assert.equal(f.status(), "Type part of a name, or an ID")

    // Only what stands there after a pause is searched, not every letter
    await f.type("ma", 0)
    await f.type("mar")
    assert.deepEqual(f.asked, ["mar"])
    assert.equal(f.status(), "Searching…")
    await f.answer([mara, { id: "301", name: "Marko", username: "marko", bot: true }])
    assert.deepEqual(f.choices(), ["Maramara_99", "MarkoBot"])
    await act(async () => fireEvent.click(f.ui.getAllByRole("option")[0]!))
    assert.deepEqual(f.saved, ["300"])
    assert.equal(f.input().value, "Mara")
    assert.equal(f.input().validity.valid, true)

    // A search in another tab ends this one, which then asks again by itself
    await f.type("nobody")
    await f.elsewhere()
    assert.deepEqual(f.asked.slice(-2), ["nobody", "nobody"])
    assert.equal(f.status(), "Searching…")
    await f.answer([])
    assert.equal(f.status(), "Nobody has that name")
    // Leaving the field with a name that was never chosen keeps the person who was
    await act(async () => fireEvent.blur(f.input()))
    assert.equal(f.input().value, "Mara")
})

test("An ID or a pasted mention counts without a search, and a search that cannot run says what to do", async () => {
    const f = page(MemberField)
    await f.type("<@4001>", 0)
    await act(async () => fireEvent.blur(f.input()))
    assert.deepEqual(f.saved, ["4001"])
    await f.type("kit")
    await f.answer([], "indexing")
    assert.match(f.status()!, /in a minute/)
    f.refuse({ status: "cooldown", retryAfterMs: 1000 })
    await f.type("kitt")
    assert.match(f.status()!, /Wait a minute, or enter an ID/)
})

test("A list of people takes them by name and shows the names of those it already held", async () => {
    const f = page(IdList, { label: "Trusted accounts", max: 3, value: '["77","78"]' })
    // Both are asked for at once, and someone who left keeps their ID
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    assert.deepEqual(f.asked, ["77 78"])
    await f.answer([{ id: "77", name: "Kit", username: "kit" }])
    assert.ok(f.ui.getByRole("button", { name: "Remove Kit" }))
    assert.ok(f.ui.getByRole("button", { name: "Remove 78" }))

    await f.type("mar")
    await f.answer([mara])
    await act(async () => fireEvent.click(f.ui.getAllByRole("option")[0]!))
    assert.deepEqual(f.saved, ['["77","78","300"]'])
    await f.type("jo", 0)
    assert.equal(f.status(), "3 fit here")
    await act(async () => fireEvent.click(f.ui.getByRole("button", { name: "Remove Mara" })))
    assert.equal(f.saved.at(-1), '["77","78"]')
})

test("More than 50 people stay a list of IDs, which can be pasted and read at once", async () => {
    const many = Array.from({ length: 51 }, (_, index) => String(100 + index)),
        f = page(IdList, { label: "Only these people", max: 5000, value: JSON.stringify(many) })
    assert.equal((f.ui.getByLabelText("Only these people") as HTMLTextAreaElement).value, many.join("\n"))
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    assert.deepEqual(f.asked, [])
})
