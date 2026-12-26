import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { ConvexError } from "convex/values"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import { DraftScopeProvider, clearAllDrafts, readDraft } from "../src/drafts.ts"
import { JobStatus } from "../src/job-status.tsx"
import { NamesContext, SettingsForm } from "../src/settings-form.tsx"
import type { SettingsFormProps } from "../src/settings-form.tsx"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
Object.defineProperty(globalThis, "window", { value: dom.window, configurable: true })
Object.defineProperty(globalThis, "document", { value: dom.window.document, configurable: true })
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true })
Object.defineProperty(globalThis, "HTMLElement", { value: dom.window.HTMLElement, configurable: true })
const { render, fireEvent, cleanup, act } = await import("@testing-library/react")
afterEach(cleanup)
function props(overrides: Partial<SettingsFormProps> = {}): SettingsFormProps {
    return {
        title: "General",
        description: "Command prefix",
        connected: true,
        snapshot: { revision: 0, values: { prefix: "!" } },
        save: async () => ({ saved: true, revision: 1 }),
        fields: (values, edit, disabled) =>
            createElement(
                "label",
                {},
                "Prefix",
                createElement("input", {
                    value: String(values.prefix),
                    disabled,
                    onChange: (event: { target: { value: string } }) => edit("prefix", event.target.value),
                }),
            ),
        ...overrides,
    }
}
test("Clean input follows live values, dirty input retains draft and blocks stale saves until explicit review", async () => {
    const saves: Array<{ values: unknown; revision: number }> = []
    const initial = props({
        save: async (values, revision) => {
            saves.push({ values, revision })
            return { saved: true, revision: revision + 1 }
        },
    })
    const ui = render(createElement(SettingsForm, initial))
    ui.rerender(createElement(SettingsForm, { ...initial, snapshot: { revision: 1, values: { prefix: "?" } } }))
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).value, "?")
    fireEvent.change(ui.getByLabelText("Prefix"), { target: { value: "$" } })
    ui.rerender(createElement(SettingsForm, { ...initial, snapshot: { revision: 2, values: { prefix: "#" } } }))
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).value, "$")
    assert.ok(ui.getByText("Changed elsewhere"))
    assert.equal((ui.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled, true)
    assert.equal(saves.length, 0)
    fireEvent.click(ui.getByRole("button", { name: "Keep my draft after review" }))
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Save changes" }).closest("form")!)
    })
    assert.deepEqual(saves, [{ values: { prefix: "$" }, revision: 2 }])
    assert.ok(ui.getByText("Settings saved"))
})
test("Reload discards only the local draft and save failure keeps its value", async () => {
    const initial = props({
            save: async () => {
                throw new Error("network")
            },
        }),
        ui = render(createElement(SettingsForm, initial))
    fireEvent.change(ui.getByLabelText("Prefix"), { target: { value: "$" } })
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Save changes" }).closest("form")!)
    })
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).value, "$")
    assert.match(ui.getByRole("alert").textContent!, /Your draft has been kept/)
    ui.rerender(createElement(SettingsForm, { ...initial, snapshot: { revision: 1, values: { prefix: "?" } } }))
    fireEvent.click(ui.getByRole("button", { name: "Reload current settings" }))
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).value, "?")
})
test("A save the backend refuses shows the backend's reason instead of the connection advice", async () => {
    const initial = props({
            save: async () => {
                throw new ConvexError({ status: 409, error: "A role configuration change is still pending" })
            },
        }),
        ui = render(createElement(SettingsForm, initial))
    fireEvent.change(ui.getByLabelText("Prefix"), { target: { value: "$" } })
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Save changes" }).closest("form")!)
    })
    assert.equal(ui.getByRole("alert").textContent, "A role configuration change is still pending")
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).value, "$")
})
test("Offline blocks saves and CAS conflict preserves the draft for live review", async () => {
    const initial = props({ connected: false, save: async () => ({ saved: false, conflict: true, revision: 2 }) }),
        ui = render(createElement(SettingsForm, initial))
    fireEvent.change(ui.getByLabelText("Prefix"), { target: { value: "$" } })
    assert.equal((ui.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled, true)
    ui.rerender(createElement(SettingsForm, { ...initial, connected: true }))
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Save changes" }).closest("form")!)
    })
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).value, "$")
    assert.match(ui.getByRole("alert").textContent!, /Settings changed before your save/)
})
test("A queued role change waits for real applied confirmation and failure preserves its draft", async () => {
    const initial = props({ jobs: [], save: async () => ({ queued: true, jobId: "job1", revision: 0 }) }),
        ui = render(createElement(SettingsForm, initial))
    fireEvent.change(ui.getByLabelText("Prefix"), { target: { value: "$" } })
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Save changes" }).closest("form")!)
    })
    assert.ok(ui.getByText("Waiting for the bot to apply this change"))
    assert.ok(ui.queryByText("Settings saved") === null)
    assert.equal((ui.getByRole("button", { name: "Waiting for bot…" }) as HTMLButtonElement).disabled, true)
    const job = {
        id: "job1",
        actorId: "1",
        section: "reaction" as const,
        expectedRevision: 0,
        operation: { type: "settings" as const, patch: { panelsEnabled: true } },
        createdAt: 0,
        expiresAt: 120000,
        state: "applied" as const,
    }
    ui.rerender(
        createElement(SettingsForm, { ...initial, snapshot: { revision: 1, values: { prefix: "$" } }, jobs: [job] }),
    )
    assert.ok(ui.getByText("Change applied"))
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).value, "$")
    cleanup()
    const failed = render(createElement(SettingsForm, initial))
    fireEvent.change(failed.getByLabelText("Prefix"), { target: { value: "%" } })
    await act(async () => {
        fireEvent.submit(failed.getByRole("button", { name: "Save changes" }).closest("form")!)
    })
    failed.rerender(
        createElement(SettingsForm, {
            ...initial,
            jobs: [{ ...job, state: "failed", error: "Native permission unavailable" }],
        }),
    )
    assert.equal((failed.getByLabelText("Prefix") as HTMLInputElement).value, "%")
    assert.match(failed.getByRole("alert").textContent!, /Native permission unavailable/)
    assert.equal(failed.queryByText("Waiting for the bot to apply this change"), null)
})
test("The reason of a refused change shows channels and roles by name", async () => {
    const names = new Map([
            ["41", "@Admin"],
            ["31", "#news"],
        ]),
        error = "Move the NeonFlux role above <@&41> and allow it in <#31> and <#32>",
        shown = "Move the NeonFlux role above @Admin and allow it in #news and #unknown-channel",
        initial = props({ jobs: [], save: async () => ({ queued: true, jobId: "job1", revision: 0 }) }),
        page = (jobs: SettingsFormProps["jobs"]) =>
            createElement(
                NamesContext.Provider,
                { value: names },
                createElement(SettingsForm, { ...initial, ...(jobs ? { jobs } : {}) }),
                createElement(JobStatus, { state: "failed", error }),
            ),
        ui = render(page([]))
    fireEvent.change(ui.getByLabelText("Prefix"), { target: { value: "%" } })
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Save changes" }).closest("form")!)
    })
    ui.rerender(page([{ id: "job1", state: "failed", error }]))
    assert.ok(ui.getByRole("alert").textContent!.includes(shown))
    assert.ok(ui.getByText(shown))
})
test("A failed job whose settings were saved clears the draft and says the save stands", async () => {
    const initial = props({ jobs: [], save: async () => ({ queued: true, jobId: "job1", revision: 0 }) }),
        ui = render(createElement(SettingsForm, initial))
    fireEvent.change(ui.getByLabelText("Prefix"), { target: { value: "$" } })
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Save changes" }).closest("form")!)
    })
    ui.rerender(
        createElement(SettingsForm, {
            ...initial,
            snapshot: { revision: 1, values: { prefix: "$" } },
            jobs: [{ id: "job1", state: "failed", saved: true, error: "The panel was not published" }],
        }),
    )
    assert.match(ui.getByRole("alert").textContent!, /^Saved, but not finished: The panel was not published$/)
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).value, "$")
    assert.ok(!ui.getByRole("alert").textContent!.includes("Not applied"))
})
// The per-form conflict rule. Every form of a section shares the section revision, so a revision change alone says nothing about one form
test("A save elsewhere in the section that leaves this form's fields alone keeps the draft and saves against the newer revision", async () => {
    const saves: number[] = []
    const initial = props({
            save: async (_, revision) => {
                saves.push(revision)
                return { saved: true, revision: revision + 1 }
            },
        }),
        ui = render(createElement(SettingsForm, initial))
    fireEvent.change(ui.getByLabelText("Prefix"), { target: { value: "$" } })
    ui.rerender(createElement(SettingsForm, { ...initial, snapshot: { revision: 4, values: { prefix: "!" } } }))
    assert.ok(!ui.queryByText("Changed elsewhere"), "an unrelated save is no conflict")
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).value, "$")
    assert.equal((ui.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled, false)
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Save changes" }).closest("form")!)
    })
    assert.deepEqual(saves, [4])
})
test("A change to the item a form applies to is a conflict even when the form's own fields are unchanged", async () => {
    const saves: number[] = []
    const confirm = props({
        snapshot: { revision: 0, values: { confirm: false }, context: 3 },
        save: async (_, revision) => {
            saves.push(revision)
            return { saved: true, revision: revision + 1 }
        },
        fields: (values, edit, disabled) =>
            createElement(
                "label",
                {},
                "Confirm removal",
                createElement("input", {
                    type: "checkbox",
                    checked: Boolean(values.confirm),
                    disabled,
                    onChange: (event: { target: { checked: boolean } }) => edit("confirm", event.target.checked),
                }),
            ),
    })
    const ui = render(createElement(SettingsForm, confirm))
    fireEvent.click(ui.getByLabelText("Confirm removal"))
    ui.rerender(
        createElement(SettingsForm, { ...confirm, snapshot: { revision: 1, values: { confirm: false }, context: 3 } }),
    )
    assert.ok(!ui.queryByText("Changed elsewhere"), "an unrelated save keeps the confirmation")
    ui.rerender(
        createElement(SettingsForm, { ...confirm, snapshot: { revision: 2, values: { confirm: false }, context: 4 } }),
    )
    assert.ok(ui.getByText("Changed elsewhere"))
    assert.ok(ui.getByText(/The item this form applies to changed after you started/))
    assert.equal((ui.getByLabelText("Confirm removal") as HTMLInputElement).checked, true)
    assert.equal((ui.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled, true)
    fireEvent.click(ui.getByRole("button", { name: "Keep my draft after review" }))
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Save changes" }).closest("form")!)
    })
    assert.deepEqual(saves, [2])
})
test("A draft the server now matches is up to date instead of conflicting", () => {
    const initial = props(),
        ui = render(createElement(SettingsForm, initial))
    fireEvent.change(ui.getByLabelText("Prefix"), { target: { value: "$" } })
    ui.rerender(createElement(SettingsForm, { ...initial, snapshot: { revision: 3, values: { prefix: "$" } } }))
    assert.ok(!ui.queryByText("Changed elsewhere"), "a matching server value is no conflict")
    assert.equal(ui.container.querySelector("[data-dirty]"), null, "nothing is left to save")
})
test("Destructive confirmation forms style their submit button as danger-button while Apply preset stays primary", () => {
    const confirmForm = (submitLabel: string) =>
        props({
            submitLabel,
            snapshot: { revision: 0, values: { confirm: false } },
            fields: (values, edit, disabled) =>
                createElement(
                    "label",
                    {},
                    "Confirm",
                    createElement("input", {
                        type: "checkbox",
                        checked: Boolean(values.confirm),
                        disabled,
                        onChange: (event: { target: { checked: boolean } }) => edit("confirm", event.target.checked),
                    }),
                ),
        })
    const remove = render(createElement(SettingsForm, confirmForm("Remove sticky")))
    assert.equal(remove.getByRole("button", { name: "Remove sticky" }).classList.contains("danger-button"), true)
    cleanup()
    const apply = render(createElement(SettingsForm, confirmForm("Apply preset")))
    assert.equal(apply.getByRole("button", { name: "Apply preset" }).classList.contains("danger-button"), false)
})
test("Changes to different fields come together, the same field asks whose value stays, and keeping the own draft leaves the other fields alone", async () => {
    const saves: Array<{ values: unknown; revision: number; dirtyKeys: string[]; baseValues: unknown }> = []
    const multi = (snapshot: SettingsFormProps["snapshot"]): SettingsFormProps => ({
        title: "General",
        description: "Prefix and style",
        connected: true,
        fieldLabels: { prefix: "Command prefix", replyStyle: "Reply style" },
        snapshot,
        save: async (values, revision, meta) => {
            saves.push({
                values,
                revision,
                dirtyKeys: [...meta.dirtyKeys],
                baseValues: meta.baseValues,
            })
            return { saved: true, revision: revision + 1 }
        },
        fields: (values, edit, disabled) =>
            createElement(
                "div",
                {},
                createElement(
                    "label",
                    {},
                    "Prefix",
                    createElement("input", {
                        value: String(values.prefix),
                        disabled,
                        onChange: (event: { target: { value: string } }) => edit("prefix", event.target.value),
                    }),
                ),
                createElement(
                    "label",
                    {},
                    "Reply style",
                    createElement("input", {
                        value: String(values.replyStyle),
                        disabled,
                        onChange: (event: { target: { value: string } }) => edit("replyStyle", event.target.value),
                    }),
                ),
            ),
    })

    // Part A: Disjoint remote edit auto-merges with status notice and keeps Save enabled
    const ui = render(createElement(SettingsForm, multi({ revision: 1, values: { prefix: "!", replyStyle: "embed" } })))
    fireEvent.change(ui.getByLabelText("Prefix"), { target: { value: "$" } })
    ui.rerender(createElement(SettingsForm, multi({ revision: 2, values: { prefix: "!", replyStyle: "text" } })))
    assert.equal(ui.queryByText("Changed elsewhere"), null)
    assert.ok(ui.getByText(/Updated reply style from another change while keeping your draft/i))
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).value, "$")
    assert.equal((ui.getByLabelText("Reply style") as HTMLInputElement).value, "text")
    assert.equal((ui.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled, false)
    await act(async () => {
        fireEvent.submit(ui.getByRole("button", { name: "Save changes" }).closest("form")!)
    })
    assert.deepEqual(saves, [
        {
            values: { prefix: "$", replyStyle: "text" },
            revision: 2,
            dirtyKeys: ["prefix"],
            baseValues: { prefix: "!", replyStyle: "text" },
        },
    ])

    // Part B: Same-field collision alongside disjoint remote change: Keep my draft after review preserves untouched remote field!
    cleanup()
    saves.length = 0
    const ui2 = render(
        createElement(SettingsForm, multi({ revision: 1, values: { prefix: "!", replyStyle: "embed" } })),
    )
    fireEvent.change(ui2.getByLabelText("Prefix"), { target: { value: "$" } })
    ui2.rerender(createElement(SettingsForm, multi({ revision: 2, values: { prefix: "?", replyStyle: "text" } })))
    assert.ok(ui2.getByText("Changed elsewhere"))
    assert.ok(ui2.getByRole("button", { name: /^Keep mine/ }))
    assert.ok(ui2.getByRole("button", { name: /^Use current/ }))
    fireEvent.click(ui2.getByRole("button", { name: "Keep my draft after review" }))
    assert.equal((ui2.getByLabelText("Prefix") as HTMLInputElement).value, "$")
    assert.equal((ui2.getByLabelText("Reply style") as HTMLInputElement).value, "text")
    await act(async () => {
        fireEvent.submit(ui2.getByRole("button", { name: "Save changes" }).closest("form")!)
    })
    assert.deepEqual(saves[0]?.values, { prefix: "$", replyStyle: "text" })

    // Part C: Resolving per-field collision with "Use current" clears conflict cleanly
    cleanup()
    const ui3 = render(
        createElement(SettingsForm, multi({ revision: 1, values: { prefix: "!", replyStyle: "embed" } })),
    )
    fireEvent.change(ui3.getByLabelText("Prefix"), { target: { value: "$" } })
    ui3.rerender(createElement(SettingsForm, multi({ revision: 2, values: { prefix: "?", replyStyle: "embed" } })))
    fireEvent.click(ui3.getByRole("button", { name: /^Use current/ }))
    assert.equal(ui3.queryByText("Changed elsewhere"), null)
    assert.equal((ui3.getByLabelText("Prefix") as HTMLInputElement).value, "?")
})
test("Settings from the last visit show at once but cannot be edited, until the current ones arrive", () => {
    const initial = props({ fresh: false, snapshot: { revision: 1, values: { prefix: "!" } } })
    const ui = render(createElement(SettingsForm, initial))
    assert.ok(ui.getByText("Syncing latest settings…"))
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).disabled, true)
    assert.equal((ui.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled, true)
    ui.rerender(
        createElement(SettingsForm, { ...initial, fresh: true, snapshot: { revision: 4, values: { prefix: "?" } } }),
    )
    assert.equal(ui.queryByText("Syncing latest settings…"), null)
    assert.equal(ui.queryByText("Changed elsewhere"), null)
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).disabled, false)
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).value, "?")
})
test("A value that was changed and set back elsewhere is still pointed out, with who did it and where", async () => {
    const initial = props({
        fieldLabels: { prefix: "Command prefix" },
        snapshot: {
            revision: 1,
            values: { prefix: "!" },
            fieldMeta: { prefix: { rev: 1, actorId: "10", actorName: "Owner", source: "dashboard", at: 100 } },
        },
    })
    const ui = render(createElement(SettingsForm, initial))
    fireEvent.change(ui.getByLabelText("Prefix"), { target: { value: "$" } })

    // Remote toggles "!" -> "?" -> "!" (ABA at rev 3 via chat): value equals base, but fieldMeta.rev (3) > baseFieldRev (1)
    ui.rerender(
        createElement(SettingsForm, {
            ...initial,
            snapshot: {
                revision: 3,
                values: { prefix: "!" },
                fieldMeta: { prefix: { rev: 3, actorId: "42", actorName: "Alice", source: "chat", at: 300 } },
            },
        }),
    )
    assert.ok(ui.getByText("Changed elsewhere"))
    assert.ok(ui.getByText("Changed and reverted by @Alice via chat"))
    assert.equal((ui.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled, true)

    // Resolving via "Keep mine" clears conflict and re-enables save
    fireEvent.click(ui.getByRole("button", { name: /^Keep mine/ }))
    assert.equal(ui.queryByText("Changed elsewhere"), null)
    assert.equal((ui.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled, false)

    // Non-ABA remote conflict from MCP shows exact attribution
    ui.rerender(
        createElement(SettingsForm, {
            ...initial,
            snapshot: {
                revision: 4,
                values: { prefix: "?" },
                fieldMeta: { prefix: { rev: 4, actorId: "55", actorName: "Bob", source: "mcp", at: 400 } },
            },
        }),
    )
    assert.ok(ui.getByText("Changed elsewhere"))
    assert.ok(ui.getByText("Changed by @Bob via AI access"))
})
test("The same change made elsewhere leaves nothing to save and asks nothing", () => {
    const initial = props({
        fieldLabels: { prefix: "Command prefix" },
        snapshot: {
            revision: 1,
            values: { prefix: "!" },
            fieldMeta: { prefix: { rev: 1, actorId: "10", actorName: "Owner", source: "dashboard", at: 100 } },
        },
    })
    const ui = render(createElement(SettingsForm, initial))
    // Local admin changes "!" -> "?"
    fireEvent.change(ui.getByLabelText("Prefix"), { target: { value: "?" } })
    assert.ok(ui.container.querySelector("[data-dirty]"))

    // Remote admin makes the identical edit "!" -> "?" at rev 2 (with fieldMeta present)
    ui.rerender(
        createElement(SettingsForm, {
            ...initial,
            snapshot: {
                revision: 2,
                values: { prefix: "?" },
                fieldMeta: { prefix: { rev: 2, actorId: "42", actorName: "Alice", source: "dashboard", at: 200 } },
            },
        }),
    )
    assert.equal(ui.queryByText("Changed elsewhere"), null)
    assert.equal(ui.container.querySelector("[data-dirty]"), null, "nothing is left to save")
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).value, "?")
})

test("Same-revision context change while dirty raises contextConflict instead of accepting stale confirmation", () => {
    const confirm = props({
        snapshot: { revision: 4, values: { confirm: false }, context: "token-a" },
        fields: (values, edit, disabled) =>
            createElement(
                "label",
                {},
                "Confirm",
                createElement("input", {
                    type: "checkbox",
                    checked: Boolean(values.confirm),
                    disabled,
                    onChange: (event: { target: { checked: boolean } }) => edit("confirm", event.target.checked),
                }),
            ),
    })
    const ui = render(createElement(SettingsForm, confirm))
    fireEvent.click(ui.getByLabelText("Confirm"))
    ui.rerender(
        createElement(SettingsForm, {
            ...confirm,
            snapshot: { revision: 4, values: { confirm: false }, context: "token-b" },
        }),
    )
    assert.ok(ui.getByText("Changed elsewhere"))
    assert.equal((ui.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled, true)
})

test("Destructive confirmation keys never persist to sessionStorage, Reset labels style as danger, persistDraft=false opts out, and idle forms stay muted", () => {
    clearAllDrafts()
    const scope = { userId: "1", serverId: "99", section: "leveling" }
    const makeDestructive = () =>
        props({
            title: "Reset server XP",
            submitLabel: "Reset server XP",
            snapshot: { revision: 1, values: { reason: "", confirm: false, confirmText: "" } },
            fields: (values, edit, disabled) =>
                createElement(
                    "div",
                    {},
                    createElement(
                        "label",
                        {},
                        "Reason",
                        createElement("input", {
                            value: String(values.reason),
                            disabled,
                            onChange: (event: { target: { value: string } }) => edit("reason", event.target.value),
                        }),
                    ),
                    createElement(
                        "label",
                        {},
                        "Confirm box",
                        createElement("input", {
                            type: "checkbox",
                            checked: Boolean(values.confirm),
                            disabled,
                            onChange: (event: { target: { checked: boolean } }) =>
                                edit("confirm", event.target.checked),
                        }),
                    ),
                    createElement(
                        "label",
                        {},
                        "Confirm text",
                        createElement("input", {
                            value: String(values.confirmText),
                            disabled,
                            onChange: (event: { target: { value: string } }) => edit("confirmText", event.target.value),
                        }),
                    ),
                ),
        })
    const ui = render(
        createElement(DraftScopeProvider, { value: scope }, createElement(SettingsForm, makeDestructive())),
    )
    assert.equal(ui.getByRole("button", { name: "Reset server XP" }).classList.contains("danger-button"), true)
    fireEvent.change(ui.getByLabelText("Reason"), { target: { value: "Season reset" } })
    fireEvent.click(ui.getByLabelText("Confirm box"))
    fireEvent.change(ui.getByLabelText("Confirm text"), { target: { value: "RESET" } })
    const raw = readDraft(scope, "Reset server XP") as { values: Record<string, unknown> } | undefined
    assert.ok(raw)
    assert.equal(raw.values.reason, "Season reset")
    assert.equal("confirm" in raw.values, false)
    assert.equal("confirmText" in raw.values, false)
    cleanup()

    // Restoring keeps reason while keeping confirm and confirmText unarmed
    const restored = render(
        createElement(DraftScopeProvider, { value: scope }, createElement(SettingsForm, makeDestructive())),
    )
    assert.equal((restored.getByLabelText("Reason") as HTMLInputElement).value, "Season reset")
    assert.equal((restored.getByLabelText("Confirm box") as HTMLInputElement).checked, false)
    assert.equal((restored.getByLabelText("Confirm text") as HTMLInputElement).value, "")
    cleanup()

    // persistDraft=false opts out of sessionStorage writes and idle status uses idle tone
    clearAllDrafts()
    const noPersist = render(
        createElement(
            DraftScopeProvider,
            { value: scope },
            createElement(
                SettingsForm,
                props({ title: "Invites", submitLabel: "Refresh invite list", persistDraft: false }),
            ),
        ),
    )
    assert.equal(
        noPersist.getByRole("button", { name: "Refresh invite list" }).classList.contains("danger-button"),
        false,
    )
    fireEvent.change(noPersist.getByLabelText("Prefix"), { target: { value: "?" } })
    assert.equal(readDraft(scope, "Invites"), undefined)
    clearAllDrafts()
})

test("SettingsForm marks syncing forms with data-syncing and hydrates stored drafts immediately while fresh=false", () => {
    clearAllDrafts()
    const scope = { userId: "1", serverId: "44", section: "general" }
    const first = render(
        createElement(
            DraftScopeProvider,
            { value: scope },
            createElement(SettingsForm, props({ snapshot: { revision: 1, values: { prefix: "!" } } })),
        ),
    )
    fireEvent.change(first.getByLabelText("Prefix"), { target: { value: "$" } })
    first.unmount()

    // Reopening from warm cache (fresh=false) shows the draft immediately with data-syncing="true" and keeps inputs read-only
    const baseProps = props({ fresh: false, snapshot: { revision: 1, values: { prefix: "!" } } })
    const ui = render(createElement(DraftScopeProvider, { value: scope }, createElement(SettingsForm, baseProps)))
    const form = ui.container.querySelector("form")!
    assert.equal(form.getAttribute("data-syncing"), "true")
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).value, "$")
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).disabled, true)
    assert.ok(ui.getByText("Syncing latest settings…"))
    assert.equal(ui.queryByText("Changed elsewhere"), null)
    // Stored draft stays untouched in sessionStorage while stale
    assert.equal((readDraft(scope, "General") as { values: { prefix: string } } | undefined)?.values.prefix, "$")

    // Once fresh arrives with a conflicting server revision, form unlocks and reconciles the draft cleanly
    ui.rerender(
        createElement(
            DraftScopeProvider,
            { value: scope },
            createElement(SettingsForm, {
                ...baseProps,
                fresh: true,
                snapshot: { revision: 2, values: { prefix: "?" } },
            }),
        ),
    )
    assert.equal(form.getAttribute("data-syncing"), null)
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).value, "$")
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).disabled, false)
    assert.ok(ui.getByText("Changed elsewhere"))
    clearAllDrafts()
})

test("Transient fresh=true -> false -> true blip preserves in-memory unsaved edits even with persistDraft=false and gates auto-merge notices", async () => {
    clearAllDrafts()
    const saves: Array<{ values: unknown; revision: number }> = []
    const makeProps = (overrides: Partial<SettingsFormProps> = {}): SettingsFormProps => ({
        title: "General",
        description: "Prefix and style",
        connected: true,
        persistDraft: false,
        fieldLabels: { prefix: "Command prefix", replyStyle: "Reply style" },
        snapshot: { revision: 1, values: { prefix: "!", replyStyle: "embed" } },
        save: async (values, revision) => {
            saves.push({ values, revision })
            return { saved: true, revision: revision + 1 }
        },
        fields: (values, edit, disabled) =>
            createElement(
                "div",
                {},
                createElement(
                    "label",
                    {},
                    "Prefix",
                    createElement("input", {
                        value: String(values.prefix),
                        disabled,
                        onChange: (event: { target: { value: string } }) => edit("prefix", event.target.value),
                    }),
                ),
                createElement(
                    "label",
                    {},
                    "Reply style",
                    createElement("input", {
                        value: String(values.replyStyle),
                        disabled,
                        onChange: (event: { target: { value: string } }) => edit("replyStyle", event.target.value),
                    }),
                ),
            ),
        ...overrides,
    })

    const ui = render(createElement(SettingsForm, makeProps({ fresh: true })))
    fireEvent.change(ui.getByLabelText("Prefix"), { target: { value: "$" } })
    // Disjoint remote change creates an auto-merge notice while hydrated
    ui.rerender(
        createElement(
            SettingsForm,
            makeProps({ fresh: true, snapshot: { revision: 2, values: { prefix: "!", replyStyle: "text" } } }),
        ),
    )
    assert.ok(ui.getByText(/Updated reply style from another change while keeping your draft/i))

    // Transient drop to fresh=false (e.g. query error): keeps in-memory edit untouched, locks inputs/submit, hides auto-merge flash, never flips restored
    ui.rerender(
        createElement(
            SettingsForm,
            makeProps({ fresh: false, snapshot: { revision: 2, values: { prefix: "!", replyStyle: "text" } } }),
        ),
    )
    const form = ui.container.querySelector("form")!
    assert.equal(form.getAttribute("data-syncing"), "true")
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).value, "$")
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).disabled, true)
    assert.equal((ui.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled, true)
    assert.ok(ui.getByText("Syncing latest settings…"))
    assert.equal(ui.queryByText(/Your earlier changes to this form were restored/), null)
    assert.equal(ui.queryByText(/Updated reply style from another change/), null)

    // Recovering to fresh=true unlocks and preserves the user's unsaved edit for submission
    ui.rerender(
        createElement(
            SettingsForm,
            makeProps({ fresh: true, snapshot: { revision: 2, values: { prefix: "!", replyStyle: "text" } } }),
        ),
    )
    assert.equal(form.getAttribute("data-syncing"), null)
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).value, "$")
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).disabled, false)
    assert.equal((ui.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled, false)
    assert.equal(ui.queryByText(/Your earlier changes to this form were restored/), null)
    await act(async () => {
        fireEvent.submit(form)
    })
    assert.deepEqual(saves, [{ values: { prefix: "$", replyStyle: "text" }, revision: 2 }])
})

test("Fields stay open while a save runs, and what is typed meanwhile is a new change", async () => {
    const saves: Array<{ prefix: unknown; revision: number; before: unknown }> = []
    let answer: (result: { saved: true; revision: number }) => void = () => {}
    const initial = props({
        save: (values, revision, meta) => {
            saves.push({ prefix: values.prefix, revision, before: meta.baseValues.prefix })
            return new Promise((resolve) => {
                answer = resolve
            })
        },
    })
    const page = (revision: number, prefix: string) =>
        createElement(SettingsForm, { ...initial, snapshot: { revision, values: { prefix } } })
    const ui = render(page(0, "!")),
        field = () => ui.getByLabelText("Prefix") as HTMLInputElement,
        write = (value: string) => fireEvent.change(field(), { target: { value } }),
        save = () => act(async () => void fireEvent.submit(ui.container.querySelector("form")!))
    write("$")
    await save()
    assert.equal(field().disabled, false)
    // The page hears of the save before its answer comes
    write("$$")
    ui.rerender(page(1, "$"))
    assert.equal(ui.queryByText("Changed elsewhere"), null)
    await act(async () => answer({ saved: true, revision: 1 }))
    assert.equal(field().value, "$$")
    await save()
    // The answer comes first, and the text goes back to what it was before
    write("$")
    await act(async () => answer({ saved: true, revision: 2 }))
    ui.rerender(page(2, "$$"))
    assert.equal(field().value, "$")
    assert.equal(ui.queryByText("Changed elsewhere"), null)
    await save()
    await act(async () => answer({ saved: true, revision: 3 }))
    assert.deepEqual(saves, [
        { prefix: "$", revision: 0, before: "!" },
        { prefix: "$$", revision: 1, before: "$" },
        { prefix: "$", revision: 2, before: "$$" },
    ])
    assert.equal(ui.container.querySelector("[data-dirty]"), null, "nothing is left to save")
})
test("Someone else's change to the same field still asks when it lands during a save", async () => {
    let refuse: () => void = () => {}
    const initial = props({
        save: () =>
            new Promise((resolve) => {
                refuse = () => resolve({ saved: false, conflict: true, revision: 1 })
            }),
    })
    const ui = render(createElement(SettingsForm, initial))
    fireEvent.change(ui.getByLabelText("Prefix"), { target: { value: "$" } })
    await act(async () => void fireEvent.submit(ui.container.querySelector("form")!))
    ui.rerender(createElement(SettingsForm, { ...initial, snapshot: { revision: 1, values: { prefix: "?" } } }))
    await act(async () => refuse())
    assert.ok(ui.getByText("Changed elsewhere"))
    assert.ok(ui.getByRole("button", { name: /^Keep mine/ }))
    assert.equal((ui.getByLabelText("Prefix") as HTMLInputElement).value, "$")
})
