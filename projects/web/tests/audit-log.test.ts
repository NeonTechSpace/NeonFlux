import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import { getFunctionName } from "convex/server"
import type { ConvexReactClient } from "convex/react"
import type {
    DashboardAuditDetail,
    DashboardAuditSource,
    DashboardPrivateAccess,
    DashboardPrivateResult,
    DashboardPrivateView,
    DashboardTimelineAuditEntry,
    DashboardTimelineCaseEntry,
    DashboardTimelinePage,
    DashboardTimelineStream,
} from "@neonflux/backend/dashboard-contracts"
import { AuditLogSection, auditFeatures, auditSentence } from "../src/audit-log.tsx"
import { SignInCoverContext } from "../src/sign-in-cover.ts"
import { areas } from "../src/dashboard-location.ts"
import type { SectionProps } from "../src/dashboard-sections.tsx"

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

const auditEntry = (id: string, changes: Partial<DashboardTimelineAuditEntry> = {}): DashboardTimelineAuditEntry => ({
    id,
    kind: "setting",
    stream: "config",
    source: "chat",
    actorId: "99",
    feature: "leveling",
    setting: "settings",
    summary: "xpPerMessage: 15 → 25",
    createdAt: Date.UTC(2026, 0, 2, 3, 4),
    ...changes,
})
const caseEntry = (caseNo: number, changes: Partial<DashboardTimelineCaseEntry> = {}): DashboardTimelineCaseEntry => ({
    id: `case:${caseNo}`,
    kind: "moderation-case",
    stream: "moderation",
    caseNo,
    action: "warn",
    origin: "manual",
    outcome: "succeeded",
    actorId: "99",
    createdAt: Date.UTC(2026, 0, 2, 3, 4),
    erased: false,
    voided: false,
    masked: true,
    summary: `Case #${caseNo} · warn (manual): Private details hidden`,
    ...changes,
})
const shown = new Date(Date.UTC(2026, 0, 2, 3, 4)).toLocaleTimeString(undefined, { timeStyle: "short" })

interface SetupOptions {
    failing?: boolean
    detail?: (entryId: string) => DashboardAuditDetail | null
    includeCases?: boolean
    access?: DashboardPrivateAccess
    onPrivateView?: (view: DashboardPrivateView) => DashboardPrivateResult | Promise<DashboardPrivateResult>
}

function setup(options: SetupOptions = {}) {
    const { failing = false, detail, includeCases = false, onPrivateView } = options
    const asked: Array<{
        cursor: string | null
        stream?: DashboardTimelineStream
        source?: DashboardAuditSource
        feature?: string
        until?: number
    }> = []
    const details: string[] = []
    const privateCalls: DashboardPrivateView[] = []
    let currentAccess: DashboardPrivateAccess = options.access ?? {
        serverId: "2",
        roleConfigured: true,
        check: null,
    }
    const accessListeners = new Set<() => void>()

    const page = (args: {
        cursor: string | null
        stream?: DashboardTimelineStream
        source?: DashboardAuditSource
        feature?: string
    }): DashboardTimelinePage =>
        args.cursor === "older"
            ? {
                  serverId: "2",
                  entries: [auditEntry("3", { setting: "settings", summary: "enabled: off → on" })],
                  nextCursor: null,
              }
            : {
                  serverId: "2",
                  entries:
                      args.stream === "moderation"
                          ? [
                                caseEntry(12),
                                caseEntry(11, {
                                    erased: true,
                                    summary: "Case #11 · warn (manual): Erased by owner",
                                }),
                            ]
                          : args.feature === "member-data"
                            ? [
                                  auditEntry("4", {
                                      kind: "member-data-deleted",
                                      stream: "governance",
                                      feature: "member-data",
                                      setting: "delete own data",
                                      summary: "Deleted 2 records: AFK status 1, Leveling XP 1",
                                      actorId: "70",
                                  }),
                              ]
                            : [
                                  auditEntry("1", {
                                      source: "dashboard",
                                      actorName: "Manager",
                                      actorId: "20",
                                      feature: "prefix",
                                      setting: "prefix",
                                      summary: "prefix: ! → ?",
                                      ...(detail ? { detail: true as const } : {}),
                                  }),
                                  auditEntry("2", {
                                      kind: "private-data-viewed",
                                      stream: "governance",
                                      feature: "moderation",
                                      setting: "case 4",
                                      summary: "Viewed a private case",
                                  }),
                                  ...(includeCases ? [caseEntry(12)] : []),
                              ],
                  nextCursor: "older",
              }

    const client = {
        query: async (ref: unknown, args: { cursor: string }) => {
            assert.equal(getFunctionName(ref as never), "auditLog:timeline")
            return page(args)
        },
        watchQuery: (
            ref: unknown,
            args: {
                cursor?: string | null
                stream?: DashboardTimelineStream
                source?: DashboardAuditSource
                feature?: string
                until?: number
                entryId?: string
            },
        ) => {
            const name = getFunctionName(ref as never)
            if (name === "auditLog:entry") {
                details.push(args.entryId!)
                return { localQueryResult: () => detail!(args.entryId!), onUpdate: () => () => {} }
            }
            if (name === "privateData:access") {
                return {
                    localQueryResult: () => currentAccess,
                    onUpdate: (cb: () => void) => {
                        accessListeners.add(cb)
                        return () => accessListeners.delete(cb)
                    },
                }
            }
            assert.equal(name, "auditLog:timeline")
            asked.push({
                cursor: args.cursor ?? null,
                ...(args.stream && args.stream !== "all" ? { stream: args.stream } : {}),
                ...(args.source ? { source: args.source } : {}),
                ...(args.feature ? { feature: args.feature } : {}),
                ...(args.until ? { until: args.until } : {}),
            })
            return {
                localQueryResult: () => {
                    if (failing) throw new Error("Synthetic expired sign-in")
                    return page({
                        cursor: args.cursor ?? null,
                        ...(args.stream ? { stream: args.stream } : {}),
                        ...(args.source ? { source: args.source } : {}),
                        ...(args.feature ? { feature: args.feature } : {}),
                    })
                },
                onUpdate: () => () => {},
            }
        },
        mutation: async (ref: unknown, args: { view?: DashboardPrivateView }) => {
            const name = getFunctionName(ref as never)
            assert.equal(name, "privateData:view")
            privateCalls.push(args.view!)
            return onPrivateView ? await onPrivateView(args.view!) : { status: "refused" }
        },
    } as unknown as ConvexReactClient

    const props = {
        section: "audit",
        client,
        sessionToken: "synthetic-session",
        serverId: "2",
        userId: "20",
        connected: true,
        catalog: {
            serverId: "2",
            channels: [{ id: "50", name: "general", type: 0 }],
            roles: [{ id: "40", name: "Member", position: 1, hoist: false, hoistPosition: null }],
        },
        catalogLoading: false,
        catalogError: false,
        refreshCatalog: () => {},
        sectionHref: () => "/",
        openSection: () => {},
    } satisfies SectionProps

    const setAccess = async (next: DashboardPrivateAccess) => {
        currentAccess = next
        await act(async () => {
            for (const listener of accessListeners) listener()
        })
    }

    const section = (covered: boolean) =>
            createElement(SignInCoverContext, { value: covered }, createElement(AuditLogSection, props)),
        ui = render(section(false))
    const cover = (covered: boolean) =>
        act(async () => {
            ui.rerender(section(covered))
        })
    return { ui, asked, details, privateCalls, setAccess, cover }
}

// Every event as its time, its sentence and the values under it
const rows = (ui: ReturnType<typeof render>) =>
    [...ui.container.querySelectorAll(".event-row")].map((row) => [
        row.querySelector("time")!.textContent,
        row.querySelector(".event-text > span")!.textContent!.replace(/\s+/g, " "),
        ...[...row.querySelectorAll(".event-value")].map((value) => value.textContent),
    ])

test("The history says who changed what and from where, newest first", () => {
    const { ui } = setup()
    assert.deepEqual(rows(ui), [
        [shown, "Manager changed Prefix on the dashboard", "Prefix: ! → ?"],
        [shown, "Member 99 looked at private cases in chat", "case 4: Viewed a private case"],
    ])
})

test("A change reads as a sentence: What was done, to what, in which feature and with which values", () => {
    const catalog = {
        channels: [{ id: "1500000000000000050", name: "general" }],
        roles: [{ id: "1500000000000000040", name: "Member" }],
    }
    const said = (setting: string, summary: string, feature: "moderation" | "structure" | "tickets" = "moderation") => {
        const { deed, feature: name, values } = auditSentence({ kind: "setting", feature, setting, summary }, catalog)
        return [`${deed} ${name}`.trim(), ...values]
    }
    assert.deepEqual(said("settings", "enabled: off → on; warnLimit: 3 → 2"), [
        "turned on Moderation",
        "Warn limit: 3 → 2",
    ])
    assert.deepEqual(said("switch", "enabled: on → off"), ["turned off Moderation"])
    // The sentence names the item, so the line that only repeats it goes, and any other line stays
    assert.deepEqual(said("rule-update spam", "rules: changed spam; rules: added links"), [
        "changed the rule spam in Moderation",
        "Rules: added links",
    ])
    assert.deepEqual(said("category-create Support", "categories: added Support", "tickets"), [
        "added the category Support in Tickets",
    ])
    assert.deepEqual(said("rename news", "name: news → updates", "structure"), [
        "renamed news in Channels",
        "Name: news → updates",
    ])
    assert.deepEqual(said("preset support", "enabled: off → on; and 4 more", "tickets"), [
        "turned on Tickets",
        "And 4 more",
    ])
    assert.deepEqual(said("preset support", "historyDays: 30 → 90", "tickets"), [
        "used the support preset for Tickets",
        "History days: 30 → 90",
    ])
    assert.deepEqual(said("settings", "Saved"), ["changed Moderation"])
    // IDs of channels and roles the server lists show as names, and unknown ones stay
    assert.deepEqual(
        said(
            "settings",
            "logChannelId: none → 1500000000000000050; staffRoleIds: added 1500000000000000040; userId: none → 77001",
        ),
        ["changed Moderation", "Log channel: none → #general", "Staff roles: added @Member", "User: none → 77001"],
    )
})

test("Older and Newer page with the cursor, and the filters for kind, source and feature start again from the newest entries", async () => {
    const { ui, asked } = setup()
    const newer = ui.getByRole("button", { name: "Newer" }) as HTMLButtonElement
    assert.equal(newer.disabled, true)
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Older" }))
    })
    assert.deepEqual(rows(ui), [[shown, "Member 99 turned on Levels in chat"]])
    assert.equal((ui.getByRole("button", { name: "Older" }) as HTMLButtonElement).disabled, true)
    await act(async () => {
        fireEvent.change(ui.getByRole("combobox", { name: "Feature" }), { target: { value: "member-data" } })
    })
    assert.deepEqual(rows(ui), [
        [shown, "Member 70 deleted their own data in chat", "Deleted 2 records: AFK status 1, Leveling XP 1"],
    ])
    await act(async () => {
        fireEvent.change(ui.getByRole("combobox", { name: "Made from" }), { target: { value: "mcp" } })
    })
    await act(async () => {
        fireEvent.change(ui.getByRole("combobox", { name: "Kind" }), { target: { value: "moderation" } })
    })
    assert.deepEqual(asked, [
        { cursor: null },
        { cursor: "older" },
        { cursor: null, feature: "member-data" },
        { cursor: null, source: "mcp", feature: "member-data" },
        { cursor: null, stream: "moderation", source: "mcp", feature: "member-data" },
    ])
})

test("A failed audit log query shows its error and no loading message", () => {
    const { ui } = setup({ failing: true })
    assert.ok(ui.getByRole("alert"))
    assert.ok(ui.queryByRole("status") === null)
})

test("A click opens the before and after values of one entry, with channel and role names and notes on what was not stored", async () => {
    const long = "Synthetic authored reply ".repeat(10)
    const { ui, details } = setup({
        detail: (entryId) =>
            entryId === "1"
                ? {
                      changes: [
                          { path: "logChannelId", before: "50", after: "51" },
                          { path: "roleIds[0]", after: "40" },
                          { path: "definitions[rules].reply.text", before: "Hi", after: long, cut: 9000 },
                          {
                              path: "permissions for <@&40>",
                              before: "Allow View channel. Deny none",
                              after: "Allow none. Deny View channel",
                          },
                      ],
                      more: 3,
                  }
                : null,
    })
    // Only entries with stored values open, and nothing is read before one does
    const openers = [...ui.container.querySelectorAll<HTMLButtonElement>("button.event-row")]
    assert.equal(openers.length, 1)
    assert.deepEqual(details, [])
    const toggle = openers[0]!
    assert.equal(toggle.getAttribute("aria-expanded"), "false")
    await act(async () => {
        fireEvent.click(toggle)
    })
    assert.equal(toggle.getAttribute("aria-expanded"), "true")
    assert.deepEqual(details, ["1"])
    const table = ui.getByRole("table")
    assert.deepEqual(
        within(table)
            .getAllByRole("row")
            .slice(1)
            .map((row) =>
                within(row)
                    .getAllByRole("cell")
                    .slice(0, 2)
                    .map((cell) => cell.textContent),
            ),
        [
            ["Log channel", "#general"],
            ["Roles 1", "none"],
            ["Definitions rules, reply, textShows the first 8,000 of 9,000 characters", "Hi"],
            ["Permissions for @Member", "Allow View channel. Deny none"],
        ],
    )
    assert.ok(within(table).getByText("@Member"))
    assert.ok(within(table).getByText("51"))
    assert.equal(table.querySelector("details")?.open, false)
    assert.equal(table.querySelector("details pre")?.textContent, long)
    assert.ok(ui.getByText("3 more changes were too large to store"))
    await act(async () => {
        fireEvent.click(toggle)
    })
    assert.equal(ui.queryByRole("table"), null)
})

test("Masked moderation cases reveal details only after a live passed check, open the case drawer, and re-mask on demand or access loss", async () => {
    let passed = false
    const { ui, privateCalls, setAccess } = setup({
        includeCases: true,
        onPrivateView: (view): DashboardPrivateResult => {
            if (!passed) return { status: "checking" }
            if (view.type === "timeline-unmask") {
                return {
                    status: "ok",
                    data: {
                        type: "timeline-unmask",
                        cases: {
                            "12": {
                                caseNo: 12,
                                targetId: "55",
                                reason: "Synthetic spam warning",
                                ruleName: "Spam guard",
                                correctionCount: 1,
                                erased: false,
                                voided: false,
                            },
                        },
                    },
                }
            }
            if (view.type === "case" && view.caseNo === 12) {
                return {
                    status: "ok",
                    data: {
                        type: "case",
                        case: {
                            caseNo: 12,
                            actionId: "a".repeat(32),
                            sourceId: "manual:12",
                            action: "warn",
                            origin: "manual",
                            targetId: "55",
                            actorId: "99",
                            reason: "Synthetic spam warning",
                            outcome: "succeeded",
                            logOutcome: "sent",
                            notificationOutcome: "none",
                            erased: false,
                            voided: false,
                            correctionCount: 1,
                            createdAt: Date.UTC(2026, 0, 2, 3, 4),
                            expiresAt: Number.MAX_SAFE_INTEGER,
                        },
                        corrections: [
                            {
                                type: "reason",
                                actorId: "99",
                                createdAt: Date.UTC(2026, 0, 2, 3, 5),
                                previousReason: "Old",
                                reason: "Synthetic spam warning",
                            },
                        ],
                        appeals: [],
                    },
                }
            }
            return { status: "refused" }
        },
    })

    // Initially masked with zero target or reason text on screen
    assert.ok(ui.getByText(/^Case 12$/))
    assert.equal(ui.queryByText(/Synthetic spam warning/), null)

    // Clicking Unmask runs a live check, then completes once access updates to passed
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Show private cases" }))
    })
    assert.ok(ui.getByText(/Checking your access with NeonFlux/))
    assert.deepEqual(privateCalls, [{ type: "timeline-unmask", caseNos: [12] }])

    passed = true
    await setAccess({
        serverId: "2",
        roleConfigured: true,
        check: { state: "passed", requestedAt: Date.now(), checkedAt: Date.now(), validUntil: Date.now() + 120_000 },
    })
    assert.ok(ui.getByText(/Member 55: Synthetic spam warning \(Spam guard\)/))
    assert.ok(ui.getByRole("button", { name: "Hide private cases" }))

    // Opening the inline Case details drawer fetches the case and shows corrections
    await act(async () => {
        fireEvent.click(ui.container.querySelector("button.event-row")!)
    })
    assert.ok(ui.getByRole("region", { name: "Case 12 details" }))
    assert.ok(ui.getByRole("heading", { name: "Corrections" }))

    // Losing passed access auto-remasks and closes the drawer immediately
    await setAccess({
        serverId: "2",
        roleConfigured: true,
        check: null,
    })
    assert.equal(ui.queryByText(/Synthetic spam warning/), null)
    assert.equal(ui.queryByRole("region", { name: "Case 12 details" }), null)
    assert.ok(ui.getByText(/^Case 12$/))
})

test("Shown private cases are masked again under the sign-in cover, and on a computer that slept past the check", async (context) => {
    context.mock.timers.enable({ apis: ["setInterval"] })
    let now = Date.UTC(2026, 0, 2)
    context.mock.method(Date, "now", () => now)
    const passed = () => ({
        serverId: "2",
        roleConfigured: true,
        check: { state: "passed" as const, requestedAt: now, checkedAt: now, validUntil: now + 120_000 },
    })
    const { ui, privateCalls, cover, setAccess } = setup({
        includeCases: true,
        access: passed(),
        onPrivateView: () => ({
            status: "ok",
            data: {
                type: "timeline-unmask",
                cases: {
                    "12": { caseNo: 12, reason: "Private words", correctionCount: 0, erased: false, voided: false },
                },
            },
        }),
    })
    const show = () =>
            act(async () => {
                fireEvent.click(ui.getByRole("button", { name: "Show private cases" }))
            }),
        shown = () => ui.queryByText(/Private words/) !== null
    await show()
    assert.equal(shown(), true)
    await cover(true)
    assert.equal(shown(), false)
    await cover(false)
    assert.deepEqual([shown(), privateCalls.length], [false, 1], "only asking again shows them")
    await show()
    assert.equal(shown(), true)
    // The clock went on without the timers
    now += 60 * 60 * 1000
    await act(async () => context.mock.timers.tick(1000))
    assert.equal(shown(), false)
    await setAccess(passed())
    assert.equal(shown(), false)
})

test("Unauthorized manager unmask attempt shows a refusal alert and leaves cases masked", async () => {
    const { ui } = setup({
        includeCases: true,
        onPrivateView: () => ({ status: "refused" }),
    })
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Show private cases" }))
    })
    assert.match(ui.getByRole("alert").textContent ?? "", /private data role/)
    assert.ok(ui.getByText(/^Case 12$/))
})

test("Paging to older cases while unmasked enters checking before Convex pushes queued access, then unmasks the new page once fresh check passes", async () => {
    let checkPassNo = 0
    let usedPassNo = 0
    const accessListeners = new Set<() => void>()
    const privateCalls: DashboardPrivateView[] = []
    let currentAccess: DashboardPrivateAccess = {
        serverId: "2",
        roleConfigured: true,
        check: null,
    }
    const emitAccess = (next: DashboardPrivateAccess) => {
        currentAccess = next
        for (const listener of accessListeners) listener()
    }
    const client = {
        watchQuery: (ref: unknown, args: { cursor?: string | null }) => {
            const name = getFunctionName(ref as never)
            if (name === "privateData:access") {
                return {
                    localQueryResult: () => currentAccess,
                    onUpdate: (cb: () => void) => {
                        accessListeners.add(cb)
                        return () => accessListeners.delete(cb)
                    },
                }
            }
            assert.equal(name, "auditLog:timeline")
            return {
                localQueryResult: (): DashboardTimelinePage =>
                    args.cursor === "page-2"
                        ? { serverId: "2", entries: [caseEntry(11)], nextCursor: null }
                        : { serverId: "2", entries: [caseEntry(12)], nextCursor: "page-2" },
                onUpdate: () => () => {},
            }
        },
        mutation: async (ref: unknown, args: { view?: DashboardPrivateView }): Promise<DashboardPrivateResult> => {
            assert.equal(getFunctionName(ref as never), "privateData:view")
            const view = args.view!
            privateCalls.push(view)
            if (view.type !== "timeline-unmask") return { status: "refused" }
            // Mirror privateData.ts freshUnmask: each passed check may satisfy only one unmask batch
            if (checkPassNo === 0 || usedPassNo === checkPassNo) {
                // Push queued subscription update BEFORE the mutation promise resolves, exactly like Convex live queries
                emitAccess({
                    serverId: "2",
                    roleConfigured: true,
                    check: { state: "queued", requestedAt: Date.now() },
                })
                return { status: "checking" }
            }
            usedPassNo = checkPassNo
            return {
                status: "ok",
                data: {
                    type: "timeline-unmask",
                    cases: Object.fromEntries(
                        view.caseNos.map((caseNo) => [
                            String(caseNo),
                            {
                                caseNo,
                                targetId: String(50 + caseNo),
                                reason: `Synthetic reason for #${caseNo}`,
                                correctionCount: 0,
                                erased: false,
                                voided: false,
                            },
                        ]),
                    ),
                },
            }
        },
    } as unknown as ConvexReactClient

    const props = {
        section: "audit",
        client,
        sessionToken: "synthetic-session",
        serverId: "2",
        userId: "20",
        connected: true,
        catalog: { serverId: "2", channels: [], roles: [] },
        catalogLoading: false,
        catalogError: false,
        refreshCatalog: () => {},
        sectionHref: () => "/",
        openSection: () => {},
    } satisfies SectionProps

    const ui = render(createElement(AuditLogSection, props))

    // 1. Unmask Page 1 (case #12)
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Show private cases" }))
    })
    assert.ok(ui.getByText(/Checking your access with NeonFlux/))
    checkPassNo = 1
    await act(async () => {
        emitAccess({
            serverId: "2",
            roleConfigured: true,
            check: {
                state: "passed",
                requestedAt: Date.now(),
                checkedAt: Date.now(),
                validUntil: Date.now() + 120_000,
            },
        })
    })
    assert.ok(ui.getByText(/Member 62: Synthetic reason for #12/))

    // 2. Click Older -> Page 2 (case #11). Mutation pushes check.state="queued" BEFORE resolving; must NOT reset to idle
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Older" }))
    })
    assert.ok(ui.getByText(/Checking your access with NeonFlux/), "Must stay in checking while fresh check runs")

    // 3. Fresh bot check passes -> Page 2 (case #11) unmasks cleanly without re-clicking
    checkPassNo = 2
    await act(async () => {
        emitAccess({
            serverId: "2",
            roleConfigured: true,
            check: {
                state: "passed",
                requestedAt: Date.now() + 10,
                checkedAt: Date.now() + 10,
                validUntil: Date.now() + 120_000,
            },
        })
    })
    assert.ok(ui.getByText(/Member 61: Synthetic reason for #11/))
    assert.deepEqual(privateCalls, [
        { type: "timeline-unmask", caseNos: [12] },
        { type: "timeline-unmask", caseNos: [12] },
        { type: "timeline-unmask", caseNos: [11] },
        { type: "timeline-unmask", caseNos: [11] },
    ])
})

test("Access refusal clears an open case drawer even after switching to a zero-case stream, and privateView rejection clears stale unmasked cache", async () => {
    for (const mode of ["refused-on-config-stream", "mutation-rejected"] as const) {
        let checkPassNo = 0
        let usedPassNo = 0
        const accessListeners = new Set<() => void>()
        let currentAccess: DashboardPrivateAccess = {
            serverId: "2",
            roleConfigured: true,
            check: null,
        }
        const emitAccess = (next: DashboardPrivateAccess) => {
            currentAccess = next
            for (const listener of accessListeners) listener()
        }
        const client = {
            watchQuery: (ref: unknown, args: { cursor?: string | null; stream?: DashboardTimelineStream }) => {
                const name = getFunctionName(ref as never)
                if (name === "privateData:access") {
                    return {
                        localQueryResult: () => currentAccess,
                        onUpdate: (cb: () => void) => {
                            accessListeners.add(cb)
                            return () => accessListeners.delete(cb)
                        },
                    }
                }
                assert.equal(name, "auditLog:timeline")
                return {
                    localQueryResult: (): DashboardTimelinePage =>
                        args.stream === "config"
                            ? { serverId: "2", entries: [auditEntry("1")], nextCursor: null }
                            : args.cursor === "page-2"
                              ? { serverId: "2", entries: [caseEntry(11)], nextCursor: null }
                              : { serverId: "2", entries: [caseEntry(12)], nextCursor: "page-2" },
                    onUpdate: () => () => {},
                }
            },
            mutation: async (ref: unknown, args: { view?: DashboardPrivateView }): Promise<DashboardPrivateResult> => {
                assert.equal(getFunctionName(ref as never), "privateData:view")
                const view = args.view!
                if (view.type === "case" && view.caseNo === 12) {
                    return {
                        status: "ok",
                        data: {
                            type: "case",
                            case: {
                                caseNo: 12,
                                actionId: "a".repeat(32),
                                sourceId: "manual:12",
                                action: "warn",
                                origin: "manual",
                                targetId: "62",
                                actorId: "99",
                                reason: "Secret drawer reason",
                                outcome: "succeeded",
                                logOutcome: "sent",
                                notificationOutcome: "none",
                                erased: false,
                                voided: false,
                                correctionCount: 0,
                                createdAt: Date.UTC(2026, 0, 2, 3, 4),
                                expiresAt: Number.MAX_SAFE_INTEGER,
                            },
                            corrections: [],
                            appeals: [],
                        },
                    }
                }
                if (view.type !== "timeline-unmask") return { status: "refused" }
                if (mode === "mutation-rejected" && view.caseNos.includes(11))
                    throw new Error("Synthetic revoked session")
                if (checkPassNo === 0 || usedPassNo === checkPassNo) {
                    emitAccess({
                        serverId: "2",
                        roleConfigured: true,
                        check: { state: "queued", requestedAt: Date.now() },
                    })
                    return { status: "checking" }
                }
                usedPassNo = checkPassNo
                return {
                    status: "ok",
                    data: {
                        type: "timeline-unmask",
                        cases: {
                            "12": {
                                caseNo: 12,
                                targetId: "62",
                                reason: "Secret case 12 reason",
                                correctionCount: 0,
                                erased: false,
                                voided: false,
                            },
                        },
                    },
                }
            },
        } as unknown as ConvexReactClient

        const props = {
            section: "audit",
            client,
            sessionToken: "synthetic-session",
            serverId: "2",
            userId: "20",
            connected: true,
            catalog: { serverId: "2", channels: [], roles: [] },
            catalogLoading: false,
            catalogError: false,
            refreshCatalog: () => {},
            sectionHref: () => "/",
            openSection: () => {},
        } satisfies SectionProps

        const ui = render(createElement(AuditLogSection, props))

        // Unmask Page 1 and open the Case 12 drawer
        await act(async () => {
            fireEvent.click(ui.getByRole("button", { name: "Show private cases" }))
        })
        checkPassNo = 1
        await act(async () => {
            emitAccess({
                serverId: "2",
                roleConfigured: true,
                check: {
                    state: "passed",
                    requestedAt: Date.now(),
                    checkedAt: Date.now(),
                    validUntil: Date.now() + 120_000,
                },
            })
        })
        await act(async () => {
            fireEvent.click(ui.container.querySelector("button.event-row")!)
        })
        assert.ok(ui.getByRole("region", { name: "Case 12 details" }))

        // Click Older to start checking Page 2
        await act(async () => {
            fireEvent.click(ui.getByRole("button", { name: "Older" }))
        })

        if (mode === "refused-on-config-stream") {
            // Switch to Bot Config (zero cases visible) while the fresh check is pending, then refuse access
            await act(async () => {
                fireEvent.change(ui.getByRole("combobox", { name: "Kind" }), { target: { value: "config" } })
            })
            await act(async () => {
                emitAccess({
                    serverId: "2",
                    roleConfigured: true,
                    check: { state: "refused", requestedAt: Date.now(), checkedAt: Date.now() },
                })
            })
            assert.equal(
                ui.queryByRole("region", { name: "Case 12 details" }),
                null,
                "Case details drawer must close immediately on refusal even on a zero-case stream",
            )
            assert.equal(ui.queryByText(/Secret drawer reason/), null)
        } else {
            // Mutation rejected -> drawer closed, cache cleared, navigating back to Page 1 keeps Case #12 masked
            assert.equal(ui.queryByRole("region", { name: "Case 12 details" }), null)
            assert.ok(ui.getByRole("alert"))
            await act(async () => {
                fireEvent.click(ui.getByRole("button", { name: "Newer" }))
            })
            assert.equal(ui.queryByText(/Secret case 12 reason/), null)
            assert.ok(ui.getByText(/^Case 12$/))
        }
        cleanup()
    }
})

test("The feature filter lists every feature once, under the areas of the navigation", () => {
    const { ui } = setup()
    const select = ui.getByRole("combobox", { name: "Feature" })
    const labels = [...select.querySelectorAll("optgroup")].map((group) => group.getAttribute("label"))
    assert.deepEqual(
        labels,
        areas.map((area) => area.name),
    )
    const optionValues = [...select.querySelectorAll("optgroup option")].map((option) => option.getAttribute("value"))
    assert.deepEqual(optionValues.toSorted(), Object.keys(auditFeatures).toSorted())
})

test("The shown entries stay while the next page loads, dim after 150ms, and give way when the new ones arrive", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] })
    let page2Ready = false
    let page2Listener: (() => void) | undefined
    const page1 = {
        entries: [
            {
                id: "entry-1",
                kind: "setting" as const,
                actorId: "1",
                actorName: "Owner",
                source: "dashboard" as const,
                feature: "prefix" as const,
                setting: "Command prefix",
                summary: "Changed prefix to ?",
                createdAt: 1000,
                detail: false,
            },
        ],
        nextCursor: "cursor-2",
    }
    const page2 = {
        entries: [
            {
                id: "entry-2",
                kind: "setting" as const,
                actorId: "1",
                actorName: "Owner",
                source: "dashboard" as const,
                feature: "prefix" as const,
                setting: "Command prefix",
                summary: "Changed prefix to !",
                createdAt: 500,
                detail: false,
            },
        ],
        nextCursor: null,
    }
    const client = {
        watchQuery: (ref: unknown, args: { cursor?: string | null }) => {
            const name = getFunctionName(ref as never)
            if (name === "privateData:access") {
                return {
                    localQueryResult: () => ({ serverId: "2", roleConfigured: false, check: null }),
                    onUpdate: () => () => {},
                }
            }
            return {
                localQueryResult: () => (args.cursor === "cursor-2" ? (page2Ready ? page2 : undefined) : page1),
                onUpdate: (listener: () => void) => {
                    if (args.cursor === "cursor-2") page2Listener = listener
                    return () => {}
                },
            }
        },
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(AuditLogSection, {
            section: "audit",
            client,
            sessionToken: "synthetic-session",
            serverId: "2",
            userId: "20",
            connected: true,
            catalog: { serverId: "2", channels: [], roles: [] },
            catalogLoading: false,
            catalogError: false,
            refreshCatalog: () => {},
            sectionHref: () => "/",
            openSection: () => {},
        }),
    )
    const listBefore = ui.container.querySelector(".history-days")
    assert.ok(listBefore)
    assert.equal(listBefore.getAttribute("data-loading"), null)

    fireEvent.click(ui.getByRole("button", { name: "Older" }))
    // The same list stays mounted while page 2 is still pending, with no immediate dim flash
    const listPending = ui.container.querySelector(".history-days")
    assert.equal(listPending, listBefore)
    assert.equal(listPending?.getAttribute("data-loading"), null)

    // After 150ms still pending, subtle data-loading dim activates
    await act(async () => {
        context.mock.timers.tick(150)
    })
    assert.equal(ui.container.querySelector(".history-days")?.getAttribute("data-loading"), "true")

    // Once page 2 arrives, the list remounts for the newly arrived rows and clears data-loading
    await act(async () => {
        page2Ready = true
        page2Listener?.()
    })
    const listAfter = ui.container.querySelector(".history-days")
    assert.ok(listAfter)
    assert.notEqual(listAfter, listBefore)
    assert.equal(listAfter.getAttribute("data-loading"), null)
    assert.ok(ui.getByText("Changed prefix to !"))
})

test("An explicit search jumps to an older matching page without loading private case details", async () => {
    const { ui, asked, privateCalls } = setup({ includeCases: true })
    fireEvent.change(ui.getByRole("searchbox"), { target: { value: "enabled" } })
    const find = await ui.findByRole("button", { name: "Find older match" })
    assert.equal(asked.length, 1)
    await act(async () => {
        fireEvent.click(find)
    })
    assert.equal(asked.at(-1)?.cursor, "older")
    assert.equal(rows(ui).length, 1)
    assert.equal(privateCalls.length, 0)
})

test("A chosen day starts the history there instead of hiding newer entries of the page", async () => {
    const { ui, asked } = setup({ includeCases: true })
    await act(async () => {
        fireEvent.change(ui.getByLabelText("Until"), { target: { value: "2020-01-01" } })
    })
    const { until, cursor } = asked.at(-1)!
    assert.equal(until, new Date(2020, 0, 2).getTime())
    assert.equal(cursor, null)
})
