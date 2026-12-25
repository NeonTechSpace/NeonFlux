import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { createElement } from "react"
import { getFunctionName } from "convex/server"
import type { ConvexReactClient } from "convex/react"
import type { DashboardAnalyticsSnapshot } from "@neonflux/backend/dashboard-contracts"
import { AnalyticsSection } from "../src/analytics-settings.tsx"

// Hours show in the viewer's own time zone
process.env.TZ = "UTC"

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

// 2026-10-09 is a Friday
const DAY = 86400000,
    today = Date.UTC(2026, 9, 9)
// Messages by days before today and UTC hour
type Hours = Record<number, Record<number, number>>
const week: Hours = { 0: { 18: 30, 9: 5 }, 1: { 18: 10 } },
    month: Hours = { 0: { 18: 30 }, 7: { 18: 15 } },
    general: Hours = { 2: { 3: 7 } }
function snapshot(range: 7 | 30, enabled = true, channelId?: string, quiet = false): DashboardAnalyticsSnapshot {
    const hours = quiet ? { 0: { 18: 1 } } : channelId === "123" ? general : channelId ? {} : range === 7 ? week : month
    return {
        serverId: "2",
        enabled,
        revision: 4,
        range,
        members: Array.from({ length: 30 }, (_, index) => ({
            day: today - (29 - index) * DAY,
            joins: index === 29 ? 3 : 0,
            leaves: index === 28 ? 2 : 0,
            onboarded: 0,
        })),
        messages: Array.from({ length: 14 }, (_, index) => ({
            day: today - (13 - index) * DAY,
            count: quiet ? (index === 13 ? 3 : 0) : index * 10,
        })),
        topChannels:
            range === 7
                ? [
                      { channelId: "123", count: 90 },
                      { channelId: "999", count: 12 },
                  ]
                : [{ channelId: "456", count: 400 }],
        channelId: channelId ?? null,
        hours: Array.from({ length: range }, (_, index) => {
            const back = range - 1 - index
            return {
                day: today - back * DAY,
                counts: Array.from({ length: 24 }, (_, hour) => hours[back]?.[hour] ?? 0),
            }
        }),
    }
}
function setup(enabled = true, quiet = false, emptyWeek = false) {
    const watched: string[] = [],
        saves: unknown[] = []
    const client = {
        action: async (_ref: unknown, args: unknown) => {
            saves.push(args)
            return { saved: true, revision: 5 }
        },
        watchQuery: (ref: unknown, args: { serverId: string; range: 7 | 30; channelId?: string }) => {
            watched.push(
                [
                    getFunctionName(ref as never),
                    args.serverId,
                    args.range,
                    ...(args.channelId ? [args.channelId] : []),
                ].join(":"),
            )
            return {
                localQueryResult: () => {
                    const result = snapshot(args.range, enabled, args.channelId, quiet)
                    if (emptyWeek && args.range === 7) {
                        result.members.forEach((day) => Object.assign(day, { joins: 0, leaves: 0 }))
                        result.messages.forEach((day) => {
                            day.count = 0
                        })
                        result.topChannels = []
                        result.hours.forEach((day) => day.counts.fill(0))
                    }
                    return result
                },
                onUpdate: () => () => {},
            }
        },
    } as unknown as ConvexReactClient
    const catalog = {
        serverId: "2",
        roles: [],
        channels: [
            { id: "123", name: "general", type: 0 },
            { id: "456", name: "events", type: 0 },
            { id: "789", name: "Community", type: 4 },
        ],
    }
    const ui = render(
        createElement(AnalyticsSection, {
            client,
            sessionToken: "synthetic-session",
            serverId: "2",
            connected: true,
            catalog,
        }),
    )
    return { ui, watched, saves }
}

const growth = (ui: ReturnType<typeof render>) => ui.getByRole("region", { name: "Is the server growing?" })
const when = (ui: ReturnType<typeof render>) => ui.getByRole("region", { name: "Active hours" })
const where = (ui: ReturnType<typeof render>) => ui.getByRole("region", { name: "Where do they talk?" })
const clock = (hour: number) =>
    new Date(2026, 0, 1, hour).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
const showDays = (ui: ReturnType<typeof render>, days: 7 | 30) =>
    act(async () => {
        fireEvent.click(ui.getByRole("button", { name: `${days} days` }))
    })
const stats = (ui: ReturnType<typeof render>) =>
    [...growth(ui).querySelectorAll(".stat")].map((stat) => [...stat.children].map((part) => part.textContent))

test("Statistics shows the switch, both day charts and top channels with names or the ID of a missing channel", async () => {
    const { ui, watched } = setup()
    assert.deepEqual(watched, ["analytics:dashboard:2:7"])
    assert.equal((ui.getByRole("checkbox", { name: "Count server activity" }) as HTMLInputElement).checked, true)
    const members = within(growth(ui)).getByRole("img", { name: /^Members who joined or left .* 3 joined and 2 left$/ })
    assert.ok(within(growth(ui)).getByRole("img", { name: "Messages on each of the last 14 days. 910 messages" }))
    assert.equal(members.querySelectorAll("path.bar.joins").length, 1)
    assert.equal(members.querySelectorAll("path.bar.leaves").length, 1)
    assert.equal(growth(ui).querySelectorAll("path.bar.messages").length, 13)
    const channels = () =>
        within(where(ui))
            .getAllByRole("listitem")
            .map((item) => item.textContent)
    assert.deepEqual(channels(), ["#general90", "99912"])
    await showDays(ui, 30)
    assert.deepEqual(watched, ["analytics:dashboard:2:7", "analytics:dashboard:2:30"])
    assert.deepEqual(channels(), ["#events400"])
})

test("The numbers on top compare seven days with the seven before, and leave out a day that is not over", (context) => {
    // The last day of the counts is over: Three joined and two left in its week, and messages rise by ten a day
    context.mock.timers.enable({ apis: ["Date"], now: today + 2 * DAY })
    const over = setup()
    assert.deepEqual(stats(over.ui), [
        ["Members in 7 days", "+1", "Up from 0 the week before"],
        ["Joined", "3", "Up from 0"],
        ["Left", "2", "Up from 0"],
        ["Messages a day", "100", "Up from 30"],
    ])
    cleanup()
    // On the last day itself its three joins do not count yet
    context.mock.timers.setTime(today + DAY / 2)
    assert.deepEqual(stats(setup().ui), [
        ["Members in 7 days", "−2", "Down from 0 the week before"],
        ["Joined", "3", "Up from 0"],
        ["Left", "2", "Up from 0"],
        ["Messages a day", "90", "Up from 25"],
    ])
})

test("The active hours show totals and weekday averages for the range, and a channel narrows them to that channel", async () => {
    const { ui, watched } = setup()
    const hours = () => within(when(ui))
    assert.match(when(ui).textContent!, new RegExp(`Busiest on Fridays around ${clock(18)}`))
    const hourChart = hours().getByRole("img", {
        name: `Messages by hour of the day over the last 7 days. The busiest hour is ${clock(18)} with 40 messages`,
    })
    assert.equal(hourChart.querySelectorAll("path.bar.messages").length, 2)
    // Seven weekdays of 24 cells. Only hours with messages take a step of the ramp
    const weekChart = hours().getByRole("img", {
        name: `Messages for each hour of the week. The busiest is Friday ${clock(18)}: 30 messages`,
    })
    const cells = [...weekChart.querySelectorAll<SVGRectElement>("rect.heat-cell")]
    assert.equal(cells.length, 168)
    // Ten messages take the second step, five the first and thirty, the busiest, the last
    const colors = cells.map((cell) => cell.style.fill).filter((fill) => fill !== "var(--sheet-3)")
    assert.equal(colors.length, 3)
    assert.equal(new Set(colors).size, 3)
    assert.equal(weekChart.querySelectorAll("title").length, 0)
    const labels = () => [...when(ui).querySelectorAll(".chart-hit")].map((hit) => hit.getAttribute("aria-label"))
    assert.ok(labels().includes(`Thursday ${clock(18)}: 10 messages`))
    // Over 30 days a weekday occurs four or five times, so its cells are averages
    await showDays(ui, 30)
    assert.ok(hours().getByRole("img", { name: new RegExp(`${clock(18)} with 45 messages$`) }))
    assert.ok(labels().includes(`Friday ${clock(18)}: 9 messages on average`))
    // Categories are not offered. Picking a channel watches that channel's hours
    const input = hours().getByRole("combobox", { name: "Only in this channel" })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: "Comm" } })
    assert.ok(hours().queryByRole("option", { name: /Community/ }) === null)
    fireEvent.change(input, { target: { value: "gen" } })
    assert.ok(hours().getByRole("option", { name: /#general/ }))
    await act(async () => {
        fireEvent.keyDown(input, { key: "Enter" })
    })
    assert.deepEqual(watched, ["analytics:dashboard:2:7", "analytics:dashboard:2:30", "analytics:dashboard:2:30:123"])
    assert.ok(hours().getByRole("img", { name: new RegExp(`${clock(3)} with 7 messages$`) }))
    assert.ok(ui.queryByText("Loading…") === null)
})

test("The active hours follow the viewer's time zone, also across midnight and in zones with half hours", () => {
    // Fridays at 18:00 UTC are Saturdays in New Zealand, and half past eleven at night in India
    for (const [zone, day, hour, minutes] of [
        ["Pacific/Auckland", "Saturday", 7, 0],
        ["Asia/Kolkata", "Friday", 23, 30],
    ] as const) {
        process.env.TZ = zone
        try {
            const { ui } = setup()
            const time = new Date(2026, 0, 1, hour, minutes).toLocaleTimeString(undefined, {
                hour: "numeric",
                minute: "2-digit",
            })
            assert.match(when(ui).textContent!, new RegExp(`Busiest on ${day}s around ${time}`))
        } finally {
            process.env.TZ = "UTC"
            cleanup()
        }
    }
})

test("A quiet server's message charts show only whole message counts on their axes", () => {
    const { ui } = setup(true, true)
    const axis = (name: RegExp) =>
        [...ui.getByRole("img", { name }).querySelectorAll("text.chart-axis")].map((label) => label.textContent)
    // Tops of 3 and 1 messages have no whole middle count, so only the top and zero are labelled
    assert.deepEqual(axis(/^Messages on each/).slice(0, 2), ["3", "0"])
    assert.deepEqual(axis(/^Messages by hour/).slice(0, 2), ["1", "0"])
})

test("The active hours say when nobody wrote in the chosen channel", async () => {
    const { ui } = setup()
    const input = within(when(ui)).getByRole("combobox", { name: "Only in this channel" })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: "events" } })
    await act(async () => {
        fireEvent.keyDown(input, { key: "Enter" })
    })
    const region = within(when(ui))
    assert.ok(region.getByText(/^Nobody wrote here/))
    assert.ok(region.queryByRole("img") === null)
})

test("Without any counts the page leads with the switch, but older counts stay reachable", async () => {
    const { ui, watched, saves } = setup(false, false, true)
    assert.equal(ui.queryByRole("region", { name: "Is the server growing?" }), null)
    assert.equal((ui.getByRole("checkbox", { name: "Count server activity" }) as HTMLInputElement).checked, false)
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Look at the last 30 days" }))
    })
    assert.equal(watched.at(-1), "analytics:dashboard:2:30")
    assert.ok(within(where(ui)).getByText("#events"))
    assert.deepEqual(saves, [])
})

test("Statistics that are off say so above the old numbers, and the switch saves with the current revision", async () => {
    const { ui, saves } = setup(false)
    assert.ok(ui.getByText("Counting is off. These numbers are from before"))
    const toggle = ui.getByRole("checkbox", { name: "Count server activity" }) as HTMLInputElement
    assert.equal(toggle.checked, false)
    fireEvent.click(toggle)
    await act(async () => {
        fireEvent.submit(ui.getByRole("region", { name: "Count server activity" }).querySelector("form")!)
    })
    assert.deepEqual(saves, [
        {
            sessionToken: "synthetic-session",
            serverId: "2",
            expectedRevision: 4,
            enabled: true,
            expectedBase: { enabled: false },
        },
    ])
    assert.ok(ui.getByText("Settings saved"))
})

test("Chart hover tooltip caches wrap rect on pointerenter and updates via CSS vars without native title overlap", () => {
    const { ui } = setup()
    const membersRegion = growth(ui)
    assert.equal(membersRegion.querySelectorAll("title").length, 0)
    const wrap = membersRegion.querySelector(".chart-wrap") as HTMLDivElement
    let rectCalls = 0
    wrap.getBoundingClientRect = () => {
        rectCalls++
        return { left: 10, top: 20, width: 600, height: 200, right: 610, bottom: 220, x: 10, y: 20, toJSON: () => {} }
    }
    const cols = wrap.querySelectorAll("g.chart-col")
    const targetCol = cols[cols.length - 1]!
    fireEvent.pointerEnter(targetCol, { clientX: 110, clientY: 80 })
    const tip = wrap.querySelector(".chart-tooltip") as HTMLDivElement
    assert.ok(tip)
    assert.equal(rectCalls, 1)
    assert.equal(tip.style.getPropertyValue("--tip-x"), "100px")
    assert.equal(tip.style.getPropertyValue("--tip-y"), "60px")
    fireEvent.pointerMove(targetCol, { clientX: 160, clientY: 95 })
    assert.equal(rectCalls, 1, "pointermove must reuse cached bounding rect")
    assert.equal(tip.style.getPropertyValue("--tip-x"), "150px")
    assert.equal(tip.style.getPropertyValue("--tip-y"), "75px")
    fireEvent.pointerLeave(targetCol)
    assert.equal(wrap.querySelector(".chart-tooltip"), null)
})

test("A slow change of days dims the old numbers and says so after 150ms, never at once", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] })
    let monthReady = false
    let monthListener: (() => void) | undefined
    const client = {
        watchQuery: (_ref: unknown, args: { range: 7 | 30; channelId?: string }) => ({
            localQueryResult: () => (args.range === 30 ? (monthReady ? snapshot(30) : undefined) : snapshot(7)),
            onUpdate: (listener: () => void) => {
                if (args.range === 30) monthListener = listener
                return () => {}
            },
        }),
    } as unknown as ConvexReactClient
    const ui = render(
        createElement(AnalyticsSection, {
            client,
            sessionToken: "synthetic-session",
            serverId: "2",
            connected: true,
            catalog: { serverId: "2", roles: [], channels: [{ id: "123", name: "general", type: 0 }] },
        }),
    )
    const list = () => where(ui).querySelector(".top-channels")
    fireEvent.click(ui.getByRole("button", { name: "30 days" }))

    // Neither the status nor the dimming flashes before the 150ms debounce
    assert.equal(ui.queryByText("Loading…"), null)
    assert.equal(list()?.getAttribute("data-stale"), null)

    await act(async () => {
        context.mock.timers.tick(150)
    })
    assert.ok(ui.getByText("Loading…"))
    assert.equal(list()?.getAttribute("data-stale"), "true")

    await act(async () => {
        monthReady = true
        monthListener?.()
    })
    assert.equal(ui.queryByText("Loading…"), null)
    assert.equal(list()?.getAttribute("data-stale"), null)
})
