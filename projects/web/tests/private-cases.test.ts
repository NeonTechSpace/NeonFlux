import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import { getFunctionName } from "convex/server"
import type { ConvexReactClient } from "convex/react"
import type { Appeal } from "@neonflux/contracts/appeal"
import type { ModerationCase } from "@neonflux/contracts/moderation"
import type { PrivateDataActionOperation } from "@neonflux/contracts/private-data"
import type {
    DashboardPrivateAccess,
    DashboardPrivateResult,
    DashboardPrivateView,
} from "@neonflux/backend/dashboard-contracts"
import type { WebSession } from "../src/dashboard-api.ts"
import { ServerDashboard } from "../src/dashboard.tsx"
import { preloadMemberViews } from "../src/dashboard-sections.tsx"
import { PrivateCasesSection } from "../src/private-cases.tsx"
import { auditFeatures } from "../src/audit-log.tsx"
import { SignInCoverContext } from "../src/sign-in-cover.ts"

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

const record = (caseNo: number, extra: Partial<ModerationCase> = {}): ModerationCase => ({
    caseNo,
    actionId: `case${caseNo}`,
    sourceId: String(1000 + caseNo),
    action: "warn",
    origin: "manual",
    actorId: "99",
    targetId: "21",
    reason: `Synthetic reason ${caseNo}`,
    createdAt: 1,
    expiresAt: 2,
    outcome: "succeeded",
    logOutcome: "none",
    notificationOutcome: "none",
    erased: false,
    voided: false,
    correctionCount: 0,
    ...extra,
})
// A live client whose access check the test publishes. Each view the section asks for is recorded and answered by the test
function liveClient(answer: (view: DashboardPrivateView, access: DashboardPrivateAccess) => DashboardPrivateResult) {
    let access: DashboardPrivateAccess = { serverId: "2", roleConfigured: true, check: null }
    const listeners = new Set<() => void>(),
        watched: string[] = [],
        views: DashboardPrivateView[] = []
    const client = {
        connectionState: () => ({ isWebSocketConnected: true }),
        subscribeToConnectionState: () => () => {},
        watchQuery: (ref: unknown, args: { serverId: string }) => {
            const name = getFunctionName(ref as never)
            watched.push(`${name}:${args.serverId}`)
            // The role picker's member view, for servers that offer both member features
            const result = () =>
                name === "rolePicker:member"
                    ? { serverId: args.serverId, menus: [], snapshot: null, requests: [] }
                    : access
            return {
                localQueryResult: result,
                onUpdate: (listener: () => void) => {
                    listeners.add(listener)
                    return () => listeners.delete(listener)
                },
            }
        },
        action: async () => {
            throw new Error("Private views never read with the viewer's sign-in")
        },
        mutation: async (ref: unknown, args: { view: DashboardPrivateView }) => {
            if (getFunctionName(ref as never) !== "privateData:view") return { jobId: "synthetic-job" }
            views.push(args.view)
            return answer(args.view, access)
        },
    } as unknown as ConvexReactClient
    return {
        client,
        watched,
        views,
        publish: async (next: DashboardPrivateAccess["check"], prefix?: string) => {
            access = { ...access, check: next, ...(prefix ? { prefix } : {}) }
            await act(async () => {
                listeners.forEach((listener) => listener())
            })
        },
    }
}
const passed = { state: "passed" as const, requestedAt: 1, checkedAt: 2, validUntil: 120002 }

test("Private cases wait for the live check, then list cases newest first, open a case and page without showing erased text", async () => {
    const live = liveClient((view, access) => {
        if (access.check?.state !== "passed") return { status: "checking" }
        if (view.type === "case")
            return {
                status: "ok",
                data: {
                    type: "case",
                    case: record(view.caseNo, { correctionCount: 3 }),
                    // The first page continues after the creation time of its last correction
                    ...(view.correctionsAfter === undefined
                        ? {
                              corrections: [
                                  {
                                      actorId: "99",
                                      createdAt: 2,
                                      previousReason: "",
                                      reason: "First reason",
                                      type: "reason" as const,
                                  },
                                  {
                                      actorId: "99",
                                      createdAt: 3,
                                      previousReason: "First reason",
                                      reason: "Corrected reason",
                                      type: "reason" as const,
                                  },
                              ],
                              nextCorrectionsAfter: 3.5,
                          }
                        : {
                              corrections: [
                                  {
                                      actorId: "98",
                                      createdAt: 5,
                                      previousReason: "Corrected reason",
                                      reason: "Last reason",
                                      type: "reason" as const,
                                  },
                              ],
                          }),
                    appeals: [
                        {
                            appealNo: 7,
                            caseNo: view.caseNo,
                            userId: "21",
                            text: "Synthetic appeal",
                            createdAt: 4,
                            status: "open",
                            erased: false,
                        },
                    ],
                },
            }
        if (view.type === "cases" && view.beforeCaseNo)
            return { status: "ok", data: { type: "cases", cases: [record(1)] } }
        return {
            status: "ok",
            data: {
                type: "cases",
                cases: [record(3), record(2, { erased: true, reason: "[Erased by owner]" })],
                nextBeforeCaseNo: 2,
            },
        }
    })
    const ui = render(
        createElement(PrivateCasesSection, { client: live.client, sessionToken: "synthetic-session", serverId: "2" }),
    )
    await act(async () => {})
    assert.deepEqual(live.views, [{ type: "cases" }])
    assert.equal(ui.getByRole("status").textContent, "Checking your access with NeonFlux…")
    // The bot's answer reloads the same view once
    await live.publish({ state: "queued", requestedAt: 1 })
    await live.publish(passed)
    assert.equal(live.views.length, 2)
    const files = () =>
        within(ui.getByRole("list", { name: "Cases" }))
            .getAllByRole("listitem")
            .map((file) => file.textContent!)
    assert.match(files()[0]!, /^Warning, case 3.*Synthetic reason 3/)
    assert.match(files()[1]!, /case 2.*Erased by the server owner/)
    assert.ok(ui.queryByText(/\[Erased by owner\]/) === null)
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Case 3" }))
    })
    assert.ok(ui.getByRole("heading", { name: /case 3/ }))
    // The story starts with who opened the case and goes on with each correction, oldest first
    const story = () =>
        within(ui.getByRole("list", { name: "What happened" }))
            .getAllByRole("listitem")
            .map((step) => step.textContent!)
    assert.match(story()[0]!, /Opened by staff member 99/)
    assert.match(story()[1]!, /Reason corrected by staff member 99.*No reason given.*First reason/)
    assert.match(story()[2]!, /Reason corrected by staff member 99.*First reason.*Corrected reason/)
    assert.ok(ui.getByText("Synthetic appeal"))
    // Corrections past the first page open from their own button, and Back returns to the first page
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Later corrections" }))
    })
    assert.match(story()[1]!, /Reason corrected by staff member 98.*Corrected reason.*Last reason/)
    assert.ok(ui.queryByText("First reason") === null)
    assert.ok(ui.queryByRole("button", { name: "Later corrections" }) === null)
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Back" }))
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Back" }))
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Older cases" }))
    })
    assert.equal(files().length, 1)
    assert.match(files()[0]!, /case 1/)
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "History of member 21" }))
    })
    assert.deepEqual(live.views.slice(2), [
        { type: "case", caseNo: 3 },
        { type: "case", caseNo: 3, correctionsAfter: 3.5 },
        { type: "case", caseNo: 3 },
        { type: "cases" },
        { type: "cases", beforeCaseNo: 2 },
        { type: "history", userId: "21" },
    ])
})

const appealOf = (appealNo: number, caseNo: number, status: Appeal["status"] = "open"): Appeal => ({
    appealNo,
    caseNo,
    userId: "21",
    text: `Synthetic appeal ${appealNo}`,
    createdAt: 4,
    status,
    erased: false,
})

test("Waiting appeals open from their own button and page forward with More", async () => {
    const live = liveClient((view) =>
        view.type === "open-appeals"
            ? {
                  status: "ok",
                  data: view.afterAppealNo
                      ? { type: "open-appeals", appeals: [appealOf(9, 2)] }
                      : { type: "open-appeals", appeals: [appealOf(4, 1)], nextAfterAppealNo: 4 },
              }
            : { status: "ok", data: { type: "cases", cases: [] } },
    )
    await live.publish(passed)
    const ui = render(
        createElement(PrivateCasesSection, { client: live.client, sessionToken: "synthetic-session", serverId: "2" }),
    )
    await act(async () => {})
    assert.ok(ui.queryByRole("button", { name: "More" }) === null)
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Waiting appeals" }))
    })
    assert.ok(ui.getByText("Synthetic appeal 4"))
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "More" }))
    })
    assert.ok(ui.getByText("Synthetic appeal 9"))
    assert.ok(ui.queryByRole("button", { name: "More" }) === null)
    assert.deepEqual(live.views, [
        { type: "cases" },
        { type: "open-appeals" },
        { type: "open-appeals", afterAppealNo: 4 },
    ])
})

test("A case taken without a reason reads No reason given in the list and in its details", async () => {
    const live = liveClient((view) => ({
        status: "ok",
        data:
            view.type === "case"
                ? { type: "case", case: record(7, { reason: "" }), corrections: [], appeals: [] }
                : { type: "cases", cases: [record(7, { reason: "" })] },
    }))
    await live.publish(passed)
    const ui = render(
        createElement(PrivateCasesSection, { client: live.client, sessionToken: "synthetic-session", serverId: "2" }),
    )
    await act(async () => {})
    assert.equal(ui.getAllByText("No reason given").length, 1)
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Case 7" }))
    })
    assert.ok(ui.getByRole("article"))
    assert.equal(within(ui.getByRole("article")).getAllByText("No reason given").length, 1)
})

test("A case opened by replying to a message links to that message in Fluxer, and any other case has no link", async () => {
    const live = liveClient((view) => ({
        status: "ok",
        data:
            view.type === "case"
                ? {
                      type: "case",
                      case: record(
                          view.caseNo,
                          view.caseNo === 7 ? { message: { channelId: "30", messageId: "40" } } : {},
                      ),
                      corrections: [],
                      appeals: [],
                  }
                : { type: "cases", cases: [record(7), record(6)] },
    }))
    await live.publish(passed)
    const ui = render(
        createElement(PrivateCasesSection, { client: live.client, sessionToken: "synthetic-session", serverId: "2" }),
    )
    await act(async () => {})
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Case 7" }))
    })
    assert.match(ui.getByRole("link", { name: "See the message" }).getAttribute("href")!, /\/channels\/2\/30\/40$/)
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Back" }))
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Case 6" }))
    })
    assert.equal(ui.queryByRole("link", { name: "See the message" }) === null, true)
})

test("An accepted appeal shows the command that reverses its case, and nothing when the case is voided, the appeal is not accepted or nothing can be reversed", async () => {
    const reverse = async (extra: Partial<ModerationCase>, status: Appeal["status"] = "accepted", prefix?: string) => {
        const live = liveClient((view) => ({
            status: "ok",
            data:
                view.type === "case"
                    ? { type: "case", case: record(7, extra), corrections: [], appeals: [appealOf(3, 7, status)] }
                    : { type: "cases", cases: [record(7, extra)] },
        }))
        await live.publish(passed, prefix)
        const ui = render(
            createElement(PrivateCasesSection, {
                client: live.client,
                sessionToken: "synthetic-session",
                serverId: "2",
            }),
        )
        await act(async () => {})
        await act(async () => {
            fireEvent.click(ui.getByRole("button", { name: "Case 7" }))
        })
        const block = ui.queryByRole("heading", { name: /^It still stands/ })
        const text = block ? ui.container.querySelector("section")!.textContent! : ""
        const commands = [...ui.container.querySelectorAll("code")].map((code) => code.textContent)
        cleanup()
        return { block: block !== null, text, commands }
    }
    assert.deepEqual((await reverse({ action: "ban" })).commands, ["!mod unban 21 case 7"])
    assert.deepEqual((await reverse({ action: "timeout" })).commands, ["!mod untimeout 21 case 7"])
    // A copied command has to work on this server, so it starts with the prefix the server set
    assert.deepEqual((await reverse({ action: "ban" }, "accepted", "?")).commands, ["?mod unban 21 case 7"])
    assert.deepEqual((await reverse({ action: "quarantine" })).commands, ["!security release 21 case 7"])
    const warned = await reverse({ action: "warn" })
    assert.deepEqual(warned.commands, ["!mod void 7"])
    // A kick cannot be undone, so there is nothing to offer
    assert.equal((await reverse({ action: "kick" })).block, false)
    assert.equal((await reverse({ action: "delete" })).block, false)
    assert.equal((await reverse({ action: "ban", voided: true })).block, false)
    assert.equal((await reverse({ action: "ban" }, "rejected")).block, false)
    assert.equal((await reverse({ action: "ban" }, "open")).block, false)
})

test("An idle tab does not ask for its view again when the answered check row is deleted", async () => {
    const live = liveClient(() => ({ status: "ok", data: { type: "cases", cases: [record(3)] } }))
    const ui = render(
        createElement(PrivateCasesSection, { client: live.client, sessionToken: "synthetic-session", serverId: "2" }),
    )
    await act(async () => {})
    await live.publish({ state: "queued", requestedAt: 1 })
    await live.publish(passed)
    assert.equal(live.views.length, 2)
    await live.publish(null)
    assert.equal(live.views.length, 2)
    assert.ok(ui.getByRole("list", { name: "Cases" }))
})

test("Opening the section while a passed check still stands asks for its view once", async () => {
    const live = liveClient(() => ({ status: "ok", data: { type: "cases", cases: [record(3)] } }))
    await live.publish(passed)
    render(
        createElement(PrivateCasesSection, { client: live.client, sessionToken: "synthetic-session", serverId: "2" }),
    )
    await act(async () => {})
    assert.equal(live.views.length, 1)
})

test("A refused check says what grants access, and Check again asks once more", async () => {
    const live = liveClient(() => ({ status: "refused" }))
    const ui = render(
        createElement(PrivateCasesSection, { client: live.client, sessionToken: "synthetic-session", serverId: "2" }),
    )
    await act(async () => {})
    assert.match(
        ui.getByRole("alert").textContent!,
        /^You need this server's private data role to view private cases\. Administrator permission alone is not enough/,
    )
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Check again" }))
    })
    assert.deepEqual(live.views, [{ type: "cases" }, { type: "cases" }])
    assert.equal(auditFeatures["private-data"], "Cases")
})

test("A member without Manage community reaches private cases only through the member view, never a manager section", async () => {
    const live = liveClient(() => ({ status: "checking" }))
    const session: WebSession = {
        sessionToken: "synthetic-session",
        convexUrl: "https://synthetic.invalid",
        expiresAt: 1,
        user: { id: "1", name: "Synthetic member" },
        mode: "multi",
        servers: [],
        memberServers: [{ id: "5", name: "Member server", icon: null, features: ["private"] }],
    }
    const ui = render(createElement(ServerDashboard, { session, client: live.client, accessAvailable: true }))
    await act(async () => {
        fireEvent.click(ui.getByRole("link", { name: "View private cases in Member server" }))
    })
    assert.ok(ui.getByRole("heading", { name: "Private cases" }))
    assert.ok(ui.queryByRole("navigation", { name: "Configuration sections" }) === null)
    assert.ok(ui.queryByRole("navigation", { name: "Member features" }) === null)
    assert.deepEqual(live.watched, ["privateData:access:5"])
    cleanup()
    // A server with both member features offers both, starting on the role picker
    const both = liveClient(() => ({ status: "checking" }))
    const shared = render(
        createElement(ServerDashboard, {
            session: {
                ...session,
                mode: "single",
                memberServers: [{ id: "5", name: "Member server", icon: null, features: ["rolepicker", "private"] }],
            },
            client: both.client,
            accessAvailable: true,
        }),
    )
    const tabs = within(shared.getByRole("navigation", { name: "Member features" }))
    assert.equal(tabs.getByRole("link", { name: "Choose your roles" }).getAttribute("aria-current"), "page")
    await act(async () => {
        fireEvent.click(tabs.getByRole("link", { name: "Private cases" }))
    })
    assert.ok(shared.getByRole("heading", { name: "Private cases" }))
    assert.ok(shared.queryByRole("navigation", { name: "Configuration sections" }) === null)
})

test("Pressing the button of the view already open loads it again instead of waiting forever", async () => {
    const live = liveClient(() => ({ status: "ok", data: { type: "cases", cases: [] } }))
    const ui = render(
        createElement(PrivateCasesSection, { client: live.client, sessionToken: "synthetic-session", serverId: "2" }),
    )
    await act(async () => {})
    assert.equal(live.views.length, 1)
    assert.ok(ui.getByText("No cases"))
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Cases" }))
    })
    assert.equal(live.views.length, 2)
    assert.ok(ui.getByText("No cases"))
    assert.equal(ui.queryByText("Loading…") === null, true)
})

test("Pressing the member whose history is open stays on that history", async () => {
    const live = liveClient(() => ({
        status: "ok",
        data: { type: "cases", cases: [record(3, { targetId: "21" })] },
    }))
    const ui = render(
        createElement(PrivateCasesSection, { client: live.client, sessionToken: "synthetic-session", serverId: "2" }),
    )
    await act(async () => {})
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "History of member 21" }))
    })
    assert.deepEqual(live.views.at(-1), { type: "history", userId: "21" })
    const asked = live.views.length
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "History of member 21" }))
    })
    assert.equal(live.views.length, asked)
    assert.equal(ui.queryByText("Loading…") === null, true)
})

test("Private case actions queue edit, void, owner-only erase and appeal decisions, and reload when applied", async () => {
    let access: DashboardPrivateAccess = { serverId: "2", roleConfigured: true, check: passed, actions: [] }
    const listeners = new Set<() => void>()
    const views: DashboardPrivateView[] = []
    const queuedActions: unknown[] = []
    let nextJob = 1
    const client = {
        connectionState: () => ({ isWebSocketConnected: true }),
        subscribeToConnectionState: () => () => {},
        watchQuery: () => ({
            localQueryResult: () => access,
            onUpdate: (listener: () => void) => {
                listeners.add(listener)
                return () => listeners.delete(listener)
            },
        }),
        mutation: async (ref: unknown, args: Record<string, unknown>) => {
            const name = getFunctionName(ref as never)
            if (name === "privateData:queueAction") {
                queuedActions.push(args.operation)
                return { status: "queued", jobId: `job-${nextJob++}` }
            }
            views.push(args.view as DashboardPrivateView)
            if ((args.view as DashboardPrivateView).type === "case") {
                return {
                    status: "ok",
                    data: {
                        type: "case",
                        case: record(3, { action: "warn", voided: false }),
                        corrections: [],
                        appeals: [appealOf(7, 3, "open")],
                    },
                }
            }
            return { status: "ok", data: { type: "cases", cases: [record(3)] } }
        },
    } as unknown as ConvexReactClient
    const publish = async (next: Partial<DashboardPrivateAccess>) => {
        access = { ...access, ...next }
        await act(async () => {
            listeners.forEach((listener) => listener())
        })
    }
    const ui = render(createElement(PrivateCasesSection, { client, sessionToken: "synthetic-session", serverId: "2" }))
    await act(async () => {})
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Case 3" }))
    })
    // Non-owner does not see Erase case
    assert.equal(ui.queryByRole("button", { name: "Erase case" }), null)

    // Edit reason
    fireEvent.change(ui.getByLabelText("New reason"), { target: { value: "Clarified reason" } })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Save reason" }))
    })
    assert.deepEqual(queuedActions[0], { type: "case-reason", caseNo: 3, reason: "Clarified reason" })

    // When job-1 transitions to applied in live access.actions, view reloads automatically
    const viewsBeforeApplied = views.length
    await publish({
        actions: [
            {
                id: "job-1",
                actorId: "99",
                operation: { type: "case-reason", caseNo: 3, reason: "Clarified reason" },
                state: "applied",
                createdAt: 10,
                expiresAt: 1000,
            },
        ],
    })
    assert.equal(views.length, viewsBeforeApplied + 1)

    // The case waits for its action, while the answer to its appeal goes on
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Void warning" }))
    })
    assert.deepEqual(queuedActions[1], { type: "case-void", caseNo: 3 })
    assert.equal((ui.getByRole("button", { name: "Void warning" }) as HTMLButtonElement).disabled, true)
    assert.equal((ui.getByLabelText("New reason") as HTMLInputElement).disabled, false)
    assert.equal((ui.getByLabelText("Answer to appeal 7") as HTMLInputElement).disabled, false)
    await publish({
        actions: [
            {
                id: "job-2",
                actorId: "99",
                operation: { type: "case-void", caseNo: 3 },
                state: "applied",
                createdAt: 20,
                expiresAt: 1000,
            },
        ],
    })

    // Appeal decision requires reason and queues accept/reject
    const acceptBtn = ui.getByRole("button", { name: "Accept appeal 7" }) as HTMLButtonElement
    assert.equal(acceptBtn.disabled, true)
    fireEvent.change(ui.getByLabelText("Answer to appeal 7"), { target: { value: "Reviewed evidence" } })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Accept appeal 7" }))
    })
    assert.deepEqual(queuedActions[2], {
        type: "appeal-approve",
        appealNo: 7,
        reason: "Reviewed evidence",
    })

    // The owner sees Erase case, which asks for ERASE
    await publish({ check: { ...passed, owner: true } })
    const eraseBtn = ui.getByRole("button", { name: "Erase case" }) as HTMLButtonElement
    await publish({
        actions: [
            {
                id: "job-3",
                actorId: "99",
                operation: { type: "appeal-approve", appealNo: 7, reason: "Reviewed evidence" },
                state: "applied",
                createdAt: 30,
                expiresAt: 1000,
            },
        ],
    })
    assert.equal(eraseBtn.disabled, true)
    fireEvent.change(ui.getByLabelText("Type ERASE to confirm"), { target: { value: "ERASE" } })
    assert.equal(eraseBtn.disabled, false)
    await act(async () => {
        fireEvent.click(eraseBtn)
    })
    assert.deepEqual(queuedActions[3], { type: "case-erase", caseNo: 3, confirm: "erase" })
    await publish({
        actions: [
            {
                id: "job-4",
                actorId: "99",
                operation: { type: "case-erase", caseNo: 3, confirm: "erase" },
                state: "applied",
                createdAt: 40,
                expiresAt: 1000,
            },
        ],
    })

    // Disconnected state disables destructive and mutation controls
    ui.rerender(
        createElement(PrivateCasesSection, {
            client,
            sessionToken: "synthetic-session",
            serverId: "2",
            connected: false,
        }),
    )
    assert.equal((ui.getByRole("button", { name: "Void warning" }) as HTMLButtonElement).disabled, true)
    assert.equal((ui.getByRole("button", { name: "Erase case" }) as HTMLButtonElement).disabled, true)
})

test("Switching tabs in PrivateCasesSection keeps previous rows visible and debounces inline Updating status past 150ms instead of flashing Loading", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] })
    let resolveAppeals: ((value: DashboardPrivateResult) => void) | undefined
    const client = {
        watchQuery: () => ({
            localQueryResult: () => ({ serverId: "2", roleConfigured: true, check: passed, actions: [] }),
            onUpdate: () => () => {},
        }),
        mutation: async (_ref: unknown, args: { view: DashboardPrivateView }) => {
            if (args.view.type === "cases") {
                return { status: "ok", data: { type: "cases", cases: [record(10)] } } satisfies DashboardPrivateResult
            }
            return new Promise<DashboardPrivateResult>((resolve) => {
                resolveAppeals = resolve
            })
        },
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(PrivateCasesSection, {
            client,
            sessionToken: "synthetic-session",
            serverId: "2",
            connected: true,
        }),
    )
    await act(async () => {})
    assert.ok(ui.getByRole("button", { name: "Case 10" }))

    fireEvent.click(ui.getByRole("button", { name: "All appeals" }))
    // Previous table stays visible at 0ms without flashing Loading… or Updating… before the 150ms debounce
    assert.ok(ui.getByRole("button", { name: "Case 10" }))
    assert.equal(ui.container.querySelector(".panel-heading .panel-heading-status"), null)
    assert.equal(ui.queryByText("Loading…"), null)

    await act(async () => {
        context.mock.timers.tick(149)
    })
    assert.equal(ui.container.querySelector(".panel-heading .panel-heading-status"), null)

    await act(async () => {
        context.mock.timers.tick(1)
    })
    assert.equal(ui.container.querySelector(".panel-heading .panel-heading-status")?.textContent, "Updating…")
    assert.equal(ui.container.querySelector(".private-view-stage")?.getAttribute("data-stale"), "true")
    assert.equal(ui.queryByText("Loading…"), null)

    await act(async () => {
        resolveAppeals?.({ status: "ok", data: { type: "appeals", appeals: [appealOf(4, 10, "open")] } })
    })
    assert.equal(ui.container.querySelector(".panel-heading .panel-heading-status"), null)
    assert.ok(ui.getByText(/Appeal 4/))
})

test("Failed tab switch in PrivateCasesSection clears Updating status and stale dimming cleanly", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] })
    let rejectAppeals: ((cause: Error) => void) | undefined
    const client = {
        watchQuery: () => ({
            localQueryResult: () => ({ serverId: "2", roleConfigured: true, check: passed, actions: [] }),
            onUpdate: () => () => {},
        }),
        mutation: async (_ref: unknown, args: { view: DashboardPrivateView }) => {
            if (args.view.type === "cases") {
                return { status: "ok", data: { type: "cases", cases: [record(10)] } } satisfies DashboardPrivateResult
            }
            return new Promise<DashboardPrivateResult>((_, reject) => {
                rejectAppeals = reject
            })
        },
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(PrivateCasesSection, {
            client,
            sessionToken: "synthetic-session",
            serverId: "2",
            connected: true,
        }),
    )
    await act(async () => {})
    assert.ok(ui.getByRole("button", { name: "Case 10" }))

    fireEvent.click(ui.getByRole("button", { name: "All appeals" }))
    await act(async () => {
        context.mock.timers.tick(200)
    })
    assert.equal(ui.container.querySelector(".panel-heading .panel-heading-status")?.textContent, "Updating…")
    assert.equal(ui.container.querySelector(".private-view-stage")?.getAttribute("data-stale"), "true")

    await act(async () => {
        rejectAppeals?.(new Error("network failed"))
    })
    assert.equal(ui.container.querySelector(".panel-heading .panel-heading-status"), null)
    assert.equal(ui.container.querySelector(".private-view-stage")?.getAttribute("data-stale"), null)
    assert.match(ui.getByRole("alert").textContent ?? "", /This view could not be loaded/)
})

test("Check again on the cases page shows at once that it runs, and says so when the last check was just now", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] })
    let callCount = 0
    let resolveRecheck: ((value: DashboardPrivateResult) => void) | undefined
    const client = {
        watchQuery: () => ({
            localQueryResult: () => ({
                serverId: "2",
                roleConfigured: true,
                check: { state: "refused", requestedAt: 1, checkedAt: 2 },
            }),
            onUpdate: () => () => {},
        }),
        mutation: () => {
            callCount++
            if (callCount === 1) return Promise.resolve({ status: "refused" } satisfies DashboardPrivateResult)
            return new Promise<DashboardPrivateResult>((resolve) => {
                resolveRecheck = resolve
            })
        },
    } as unknown as ConvexReactClient
    const ui = render(createElement(PrivateCasesSection, { client, sessionToken: "synthetic-session", serverId: "2" }))
    await act(async () => {})
    assert.equal(callCount, 1)

    // Frame 0: clicking Check again immediately disables button, spins icon and shows Checking… before mutation resolves
    fireEvent.click(ui.getByRole("button", { name: "Check again" }))
    const checkingBtn = ui.getByRole("button", { name: "Checking…" }) as HTMLButtonElement
    assert.equal(checkingBtn.disabled, true)
    assert.equal(checkingBtn.getAttribute("data-refreshing"), "true")
    assert.ok(checkingBtn.querySelector("svg.inline-refresh-icon"))
    // Double-click while checking is ignored
    fireEvent.click(checkingBtn)
    assert.equal(callCount, 2)

    // When backend returns standing refused inside cooldown, Checking… clears and Checked just now notice appears
    await act(async () => {
        resolveRecheck?.({ status: "refused" })
    })
    const readyBtn = ui.getByRole("button", { name: "Check again" }) as HTMLButtonElement
    assert.equal(readyBtn.disabled, false)
    assert.equal(readyBtn.getAttribute("data-refreshing"), null)
    assert.equal(ui.getByText("Checked just now").getAttribute("role"), "status")

    // Cooldown notice auto-clears after ~3.5s
    await act(async () => {
        context.mock.timers.tick(3800)
    })
    assert.equal(ui.queryByText("Checked just now"), null)
})

test("Try again on the cases page shows at once that it runs, until the live check takes over", async () => {
    let callCount = 0
    let resolveRetry: ((value: DashboardPrivateResult) => void) | undefined
    const client = {
        watchQuery: () => ({
            localQueryResult: () => ({
                serverId: "2",
                roleConfigured: true,
                check: { state: "failed", requestedAt: 1 },
            }),
            onUpdate: () => () => {},
        }),
        mutation: () => {
            callCount++
            if (callCount === 1) return Promise.resolve({ status: "failed" } satisfies DashboardPrivateResult)
            return new Promise<DashboardPrivateResult>((resolve) => {
                resolveRetry = resolve
            })
        },
    } as unknown as ConvexReactClient
    const ui = render(createElement(PrivateCasesSection, { client, sessionToken: "synthetic-session", serverId: "2" }))
    await act(async () => {})

    fireEvent.click(ui.getByRole("button", { name: "Try again" }))
    const checkingBtn = ui.getByRole("button", { name: "Checking…" }) as HTMLButtonElement
    assert.equal(checkingBtn.disabled, true)
    assert.equal(checkingBtn.getAttribute("data-refreshing"), "true")
    assert.ok(checkingBtn.querySelector("svg.inline-refresh-icon"))

    await act(async () => {
        resolveRetry?.({ status: "checking" })
    })
    assert.equal(ui.queryByText("Checked just now"), null)
    assert.equal(ui.getByRole("status").textContent, "Checking your access with NeonFlux…")
})

/** Waiting appeals with a live check the test moves on, and the actions queued for them */
async function appealsPage() {
    let access: DashboardPrivateAccess = { serverId: "2", roleConfigured: true, check: passed, actions: [] },
        answer: DashboardPrivateResult["status"] | "unreachable" = "ok"
    const listeners = new Set<() => void>(),
        queued: PrivateDataActionOperation[] = [],
        views: DashboardPrivateView[] = []
    const client = {
        watchQuery: () => ({
            localQueryResult: () => access,
            onUpdate: (listener: () => void) => {
                listeners.add(listener)
                return () => listeners.delete(listener)
            },
        }),
        mutation: async (ref: unknown, args: { view: DashboardPrivateView; operation: PrivateDataActionOperation }) => {
            if (getFunctionName(ref as never) === "privateData:queueAction") {
                queued.push(args.operation)
                return { status: "queued", jobId: `job-${queued.length}` }
            }
            views.push(args.view)
            if (answer === "unreachable") throw new Error("Synthetic outage")
            return answer === "ok"
                ? { status: "ok", data: { type: "open-appeals", appeals: [1, 2, 3].map((no) => appealOf(no, no)) } }
                : { status: answer }
        },
    } as unknown as ConvexReactClient
    const publish = (next: Partial<DashboardPrivateAccess>) =>
        act(async () => {
            access = { ...access, ...next }
            listeners.forEach((listener) => listener())
        })
    const page = (covered: boolean) =>
        createElement(
            SignInCoverContext,
            { value: covered },
            createElement(PrivateCasesSection, { client, sessionToken: "synthetic-session", serverId: "2" }),
        )
    const ui = render(page(false))
    await act(async () => {})
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Waiting appeals" }))
    })
    const box = (no: number) => ui.getByLabelText(`Answer to appeal ${no}`) as HTMLTextAreaElement,
        button = (name: string) => ui.getByRole("button", { name }) as HTMLButtonElement
    return {
        ui,
        views,
        queued,
        publish,
        box,
        button,
        decide: async (no: number, how: "Accept" | "Reject", text: string) => {
            fireEvent.change(box(no), { target: { value: text } })
            await act(async () => {
                fireEvent.click(button(`${how} appeal ${no}`))
            })
        },
        settle: (states: Array<string | undefined>) =>
            publish({
                actions: states
                    .map((error, index) => ({
                        id: `job-${index + 1}`,
                        actorId: "99",
                        operation: queued[index]!,
                        state: error ? ("failed" as const) : ("applied" as const),
                        createdAt: index,
                        expiresAt: 1000,
                        ...(error ? { error } : {}),
                    }))
                    .reverse(),
            }),
        answerWith: (status: typeof answer) => {
            answer = status
        },
        cover: (covered: boolean) =>
            act(async () => {
                ui.rerender(page(covered))
            }),
    }
}

test("Several appeals are answered in a row: Only the answered one waits, and a refusal stands in its own row", async () => {
    const page = await appealsPage()
    await page.decide(1, "Accept", "First answer")
    assert.equal(page.button("Accept appeal 1").disabled, true)
    fireEvent.change(page.box(3), { target: { value: "Half an answer" } })
    await page.decide(2, "Reject", "Second answer")
    assert.deepEqual(page.queued, [
        { type: "appeal-approve", appealNo: 1, reason: "First answer" },
        { type: "appeal-reject", appealNo: 2, reason: "Second answer" },
    ])
    assert.deepEqual(
        [page.box(1), page.box(2), page.box(3)].map((box) => box.disabled),
        [false, false, false],
    )
    assert.equal(page.button("Accept appeal 3").disabled, false)
    // The check ran out meanwhile, so the page cannot be loaded again before the next one answered
    page.answerWith("checking")
    await page.settle([undefined, "Appeal #2 is yours"])
    const row = (no: number) => page.ui.getByText(`Synthetic appeal ${no}`).closest("li")!
    assert.match(row(1).textContent!, /Accepted/)
    assert.equal(within(row(1)).queryByRole("textbox") === null, true)
    assert.match(within(row(2)).getByRole("alert").textContent!, /^Appeal #2 is yours/)
    assert.deepEqual([page.box(2).value, page.box(3).value], ["Second answer", "Half an answer"])
    assert.equal(page.button("Reject appeal 2").disabled, false)
    window.sessionStorage.clear()
})

test("A loaded page stays dimmed while a new check runs, and nothing of it is left once that did not pass", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] })
    for (const state of ["refused", "failed"] as const) {
        const page = await appealsPage(),
            stage = () => page.ui.container.querySelector(".private-view-stage")
        const field = page.box(3)
        page.answerWith("checking")
        await act(async () => {
            fireEvent.click(page.button("Waiting appeals"))
        })
        await act(async () => context.mock.timers.tick(200))
        await page.publish({ check: { state: "queued", requestedAt: 5 } })
        assert.equal(stage()?.getAttribute("data-stale"), "true")
        assert.equal(page.box(3) === field, true, "the text box someone writes in is still the same")
        const asked = page.views.length
        await page.publish({ check: { state, requestedAt: 5 } })
        assert.equal(stage() === null, true)
        assert.equal(page.ui.queryByText(/Synthetic appeal/) === null, true)
        assert.match(page.ui.getByRole("alert").textContent!, state === "refused" ? /private data role/ : /offline/)
        assert.equal(page.views.length, asked, "the answer of the check is enough")
        cleanup()
    }
})

test("After the sign-in cover nothing private shows before a new check passed, and what was written is there again then", async () => {
    const page = await appealsPage(),
        shown = () => page.ui.queryByText("Synthetic appeal 3") !== null
    fireEvent.change(page.box(3), { target: { value: "Half an answer" } })
    const asked = page.views.length
    await page.cover(true)
    assert.equal(shown(), false)
    assert.equal(page.views.length, asked, "nobody looks, so no view is asked for or recorded")
    page.answerWith("checking")
    await page.cover(false)
    assert.deepEqual([page.views.at(-1), shown()], [{ type: "open-appeals" }, false])
    await page.publish({ check: { state: "queued", requestedAt: 5 } })
    assert.equal(shown(), false)
    page.answerWith("ok")
    await page.publish({ check: { ...passed, checkedAt: 6 } })
    assert.deepEqual([shown(), page.box(3).value], [true, "Half an answer"])
    // The role is gone, the bot is offline, or the backend cannot be asked at all
    for (const state of ["refused", "failed", "unreachable"] as const) {
        await page.cover(true)
        page.answerWith(state === "unreachable" ? state : "checking")
        await page.cover(false)
        if (state !== "unreachable") {
            await page.publish({ check: { state: "queued", requestedAt: 7 } })
            await page.publish({ check: { state, requestedAt: 7 } })
        }
        assert.equal(shown(), false, state)
        assert.equal(page.ui.getAllByRole("alert").length, 1)
    }
    window.sessionStorage.clear()
})
