import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { EVENTS_REMINDER_RANGE_MINUTES } from "@neonflux/contracts/events"
import type { DashboardConfigurationDataMap } from "@neonflux/backend/dashboard-contracts"
import { EventSettings } from "../src/calendar-settings.tsx"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import { DraftScopeProvider, clearDraft, rowForm } from "../src/drafts.ts"
import { act, choose, cleanup, fireEvent, openAll, pick, render, section, setup, submit, type } from "./play-harness.ts"
import type { Scope } from "./play-harness.ts"

type EventRow = DashboardConfigurationDataMap["events"]["events"][number]
const calendar = {
    localMinute: "2030-01-10T09:00",
    zone: "UTC",
    fold: "reject" as const,
    durationMinutes: 60,
    recurrence: { type: "none" as const },
    dates: [
        {
            localMinute: "2030-01-10T09:00",
            startsAt: Date.parse("2030-01-10T09:00Z"),
            endsAt: Date.parse("2030-01-10T10:00Z"),
            offsetMinutes: 0,
        },
    ],
}
const meetup: EventRow = {
    eventNo: 4,
    name: "meetup",
    revision: 3,
    channelId: "123",
    title: "Meetup",
    description: "Chat",
    capacity: null,
    reminderOffsets: [],
    state: "draft",
    participationStarted: false,
    calendar,
    createdAt: 1,
    updatedAt: 2,
}
const eventData = (...events: EventRow[]) => ({ settings: { enabled: true, revision: 1, threads: false }, events })
async function openEvent(event: Partial<EventRow> = {}) {
    const opened = setup(EventSettings, "events", eventData({ ...meetup, ...event }))
    await openAll(opened.ui)
    return { ...opened, form: section(opened.ui, "Meetup") }
}
const civil = { localMinute: "2030-01-10T09:00", zone: "UTC", fold: "reject", durationMinutes: 60 }
const binding = { eventNo: 4, expectedRevision: 3 }

test("Threads for events turn on with the shared settings revision", async () => {
    const { ui, calls } = setup(EventSettings, "events", eventData())
    const form = section(ui, "Discussion threads")
    fireEvent.click(form.getByRole("checkbox", { hidden: true }))
    await submit(form)
    assert.deepEqual(calls[0]?.operation, { type: "threads", expectedRevision: 1, enabled: true })
})
test("Reminders mention who is going until that is turned off", async () => {
    const { ui, calls } = setup(EventSettings, "events", eventData())
    const form = section(ui, "Mentions in reminders"),
        box = form.getByRole("checkbox", { hidden: true }) as HTMLInputElement
    assert.equal(box.checked, true)
    fireEvent.click(box)
    await submit(form)
    assert.deepEqual(calls[0]?.operation, { type: "mentions", expectedRevision: 1, enabled: false })
})
test("A new event is created once, gets its date from the same form, opens in the list and waits to be posted", async () => {
    const { ui, calls, settle, show } = setup(EventSettings, "events", eventData())
    const form = section(ui, "Create event")
    type(form, "What", "Café night!")
    type(form, /^When/, "2030-01-10T20:00")
    pick(form, "Where", "wel")
    pick(form, "Time zone", "UTC")
    choose(form, "How long", "2 hours")
    await submit(form)
    assert.deepEqual(calls[0]?.operation, {
        type: "create",
        name: "cafe-night",
        title: "Café night!",
        description: "",
        channelId: "123",
        ownerId: "99",
    })
    const { calendar: _calendar, ...undated } = { ...meetup, name: "cafe-night", title: "Café night!", revision: 1 }
    await settle(eventData(undated))
    assert.deepEqual(calls[1]?.operation, {
        type: "calendar",
        eventNo: 4,
        expectedRevision: 1,
        calendar: { ...civil, localMinute: "2030-01-10T20:00", durationMinutes: 120, recurrence: { type: "none" } },
    })
    assert.ok(section(ui, "Café night!"), "the new event is open")
    await settle(eventData({ ...undated, calendar, revision: 2 }))
    assert.ok(ui.getByRole("button", { name: /^Post in #/ }))
    await show(eventData({ ...undated, calendar, revision: 2 }))
    assert.equal(calls.length, 2, "posting is a step of its own")
})
test("A new event whose date the bot refuses stays in the list and says why", async () => {
    const { ui, calls, settle } = setup(EventSettings, "events", eventData())
    const form = section(ui, "Create event")
    type(form, "What", "Meetup")
    type(form, /^When/, "2030-01-10T20:00")
    pick(form, "Where", "wel")
    await submit(form)
    const { calendar: _calendar, ...undated } = meetup
    await settle(eventData(undated))
    await settle(eventData(undated), "failed", "The calendar is full")
    assert.ok(ui.getByText(/Its date was not saved: The calendar is full/))
    assert.equal(calls.length, 2)
})
test("A new event on a later page is looked for there", async () => {
    const { ui, calls, settle, show } = setup(EventSettings, "events", eventData())
    const form = section(ui, "Create event")
    type(form, "What", "Meetup")
    type(form, /^When/, "2030-01-10T20:00")
    pick(form, "Where", "wel")
    await submit(form)
    await settle(eventData())
    const pages: string[] = []
    const later = (cursor: string) =>
        ({
            loadPage: (_: string, next?: string) => pages.push(next ?? ""),
            remote: {
                family: "events",
                serverId: "2",
                configRevision: 9,
                jobs: [],
                data: eventData(),
                nextCursors: { events: cursor },
            },
        }) as unknown as Partial<ConfigSectionProps<"events">>
    await show(eventData(), later("next"))
    await show(eventData(), later("next"))
    assert.deepEqual(pages, ["next"], "each page is asked for once")
    assert.equal(calls.length, 1)
})
test("A new event needs a time that is still ahead and exists", async () => {
    const { ui, calls } = setup(EventSettings, "events", eventData())
    const form = section(ui, "Create event")
    type(form, "What", "Meetup")
    pick(form, "Where", "wel")
    for (const [zone, at, reason] of [
        ["UTC", "2020-01-10T20:00", /still ahead/],
        // The clocks skip this hour in spring, and it comes twice in autumn
        ["Europe/Berlin", "2030-03-31T02:30", /clocks change/],
        ["Europe/Berlin", "2030-10-27T02:30", /clocks change/],
    ] as const) {
        pick(form, "Time zone", zone)
        type(form, /^When/, at)
        await submit(form)
        assert.match(form.getByRole("alert").textContent ?? "", reason)
    }
    assert.equal(calls.length, 0)
    choose(form, "If the clocks change and the time comes twice", "The second one")
    await submit(form)
    assert.equal(calls.length, 1)
})
test("Events mount their form once opened, and one with a stored draft starts open", async () => {
    const { ui, element } = setup(EventSettings, "events", eventData(meetup))
    assert.ok(ui.queryByRole("region", { name: "Meetup", hidden: true }) === null)
    const values = () => {
        const form = section(ui, "Meetup")
        return (form.getByLabelText("What") as HTMLInputElement).value
    }
    await openAll(ui)
    assert.equal(values(), "Meetup")
    cleanup()
    const scope = { userId: "1", serverId: "2", section: "events" }
    const first = render(createElement(DraftScopeProvider, { value: scope }, element()))
    await openAll(first)
    type(section(first, "Meetup"), "What", "My draft")
    cleanup()
    const restored = render(createElement(DraftScopeProvider, { value: scope }, element()))
    assert.equal((section(restored, "Meetup").getByLabelText("What") as HTMLInputElement).value, "My draft")
    clearDraft(scope, rowForm("4", "event:4"))
})
test("An event's dates are sent as clock times, never with their resolved moments", async () => {
    const { calls, form } = await openEvent()
    choose(form, "How long", "Other")
    type(form, "Minutes", "90")
    choose(form, "How often", "Other")
    // Every 13 weeks is a quarterly meeting
    type(form, "Every", "13")
    choose(form, "Until when", "After some dates")
    type(form, "Number of dates", "40")
    await submit(form)
    assert.deepEqual(calls[0]?.operation, {
        type: "calendar",
        ...binding,
        calendar: { ...civil, durationMinutes: 90, recurrence: { type: "weekly", interval: 13, count: 40 } },
    })
})
for (const [ends, recurrence] of [
    ["No end", { type: "weekly", interval: 1 }],
    ["A last day", { type: "weekly", interval: 1, until: "2030-06-30" }],
] as const)
    test(`A posted event with answers can still repeat, until: ${ends}`, async () => {
        const { calls, form } = await openEvent({ state: "open", participationStarted: true })
        const told = () => form.queryByText(/gets a message about the new time/) !== null
        assert.equal(told(), false, "nobody hears of an edit that moves nothing")
        choose(form, "How often", "Every week")
        assert.equal(told(), true)
        assert.equal((form.getByRole("radio", { name: "No end", hidden: true }) as HTMLInputElement).checked, true)
        choose(form, "Until when", ends)
        if (ends === "A last day") type(form, "Last day", "2030-06-30")
        await submit(form)
        assert.deepEqual(calls[0]?.operation, { type: "calendar", ...binding, calendar: { ...civil, recurrence } })
    })
test("A repeat that has begun opens at its next date with the dates it has left", async () => {
    const { calls, form } = await openEvent({
        state: "started",
        calendar: { ...calendar, recurrence: { type: "weekly", interval: 1, count: 10 } },
        resume: { localMinute: "2030-01-24T09:00", count: 8 },
    })
    assert.equal((form.getByLabelText(/^When/) as HTMLInputElement).value, "2030-01-24T09:00")
    assert.equal((form.getByLabelText("Number of dates") as HTMLInputElement).value, "8")
    choose(form, "How often", "Every 2 weeks")
    await submit(form)
    assert.deepEqual(calls[0]?.operation, {
        type: "calendar",
        ...binding,
        calendar: {
            ...civil,
            localMinute: "2030-01-24T09:00",
            recurrence: { type: "weekly", interval: 2, count: 8 },
        },
    })
})
test("A repeat whose counted dates have all started asks for a new end", async () => {
    const { ui, calls, form } = await openEvent({
        state: "started",
        calendar: { ...calendar, recurrence: { type: "weekly", interval: 1, count: 2 } },
        resume: { localMinute: "2030-01-24T09:00", count: 0 },
    })
    assert.ok(ui.getByText(/Every date of this repeat has started\. Choose how it ends/))
    assert.equal(form.queryByLabelText("Number of dates") === null, true)
    choose(form, "Until when", "After some dates")
    type(form, "Number of dates", "3")
    await submit(form)
    assert.deepEqual((calls[0]?.operation as { calendar: { recurrence: unknown } }).calendar.recurrence, {
        type: "weekly",
        interval: 1,
        count: 3,
    })
})
test("A single date can last past 180 days, and a date of a repeat cannot", async () => {
    const { calls, form } = await openEvent()
    choose(form, "How long", "Other")
    type(form, "Minutes", "259201")
    choose(form, "How often", "Every day")
    await submit(form)
    assert.match(
        form.getByRole("alert").textContent ?? "",
        /A date of a repeat lasts at most 259200 minutes \(180 days\)/,
    )
    assert.equal(calls.length, 0)
    choose(form, "How often", "Once")
    await submit(form)
    assert.equal((calls[0]?.operation as { calendar: { durationMinutes: number } }).calendar.durationMinutes, 259201)
})
test("A repeat may be 400 days apart, and one with a date past the year 9999 is refused with that reason", async () => {
    const { calls, form } = await openEvent()
    choose(form, "How often", "Other")
    type(form, "Unit", "daily")
    type(form, "Every", "9007199254740991")
    await submit(form)
    assert.match(form.getByRole("alert").textContent ?? "", /after 9999-12-31, the last date a calendar supports/)
    assert.equal(calls.length, 0)
    type(form, "Every", "400")
    await submit(form)
    assert.deepEqual((calls[0]?.operation as { calendar: { recurrence: unknown } }).calendar.recurrence, {
        type: "daily",
        interval: 400,
    })
})
test("An event can seat more than 500 members", async () => {
    const { calls, form } = await openEvent()
    choose(form, "Room for", "A number of people")
    type(form, "Seats", "2000")
    await submit(form)
    assert.deepEqual(calls[0]?.operation, { type: "capacity", ...binding, capacity: 2000 })
})
const remind = (form: Scope, time: string) => {
    type(form, "Time before the start", time)
    fireEvent.click(form.getByRole("button", { name: "Add reminder", hidden: true }))
}
test("Reminders take any time ahead within the calendar's range, each once, and go out from the earliest", async () => {
    const { calls, form } = await openEvent()
    fireEvent.click(form.getByRole("checkbox", { name: "1 hour", hidden: true }))
    remind(form, "60m")
    assert.equal(form.getAllByRole("checkbox", { name: "1 hour", hidden: true }).length, 1)
    remind(form, `${EVENTS_REMINDER_RANGE_MINUTES + 1}m`)
    assert.ok(form.getByRole("alert"))
    remind(form, "400d")
    fireEvent.click(form.getByRole("checkbox", { name: "10 minutes", hidden: true }))
    await submit(form)
    assert.deepEqual(calls[0]?.operation, { type: "reminders", ...binding, offsets: [576000, 60, 10] })
})
test("A repeat's reminder further ahead than its stored dates is refused with that reason", async () => {
    const daily = await openEvent({ calendar: { ...calendar, recurrence: { type: "daily", interval: 1 } } })
    remind(daily.form, "30d")
    await submit(daily.form)
    assert.match(daily.form.getByRole("alert").textContent ?? "", /at most 36000 minutes \(25 days\) before a date/)
    assert.equal(daily.calls.length, 0)
    fireEvent.click(daily.form.getByRole("checkbox", { name: "30 days", hidden: true }))
    remind(daily.form, "25d")
    await submit(daily.form)
    assert.deepEqual(daily.calls[0]?.operation, { type: "reminders", ...binding, offsets: [36000] })
    cleanup()
    // The same holds when the event starts to repeat
    for (const [offset, often, reason] of [
        [43200, "Every day", /at most 36000 minutes \(25 days\)/],
        [576000, "Every week", /at most 257760 minutes \(179 days\)/],
    ] as const) {
        const { calls, form } = await openEvent({ reminderOffsets: [offset] })
        choose(form, "How often", often)
        await submit(form)
        assert.match(form.getByRole("alert").textContent ?? "", reason)
        assert.equal(calls.length, 0)
        cleanup()
    }
})
test("One save sends each changed part after the one before it was applied, from the event as it is then", async () => {
    const { calls, form, settle } = await openEvent()
    type(form, "What", "Winter meetup")
    choose(form, "Room for", "A number of people")
    type(form, "Seats", "12")
    await submit(form)
    assert.deepEqual(calls[0]?.operation, {
        type: "content",
        ...binding,
        title: "Winter meetup",
        description: "Chat",
    })
    assert.equal(calls.length, 1, "the seats wait for the text")
    await settle(eventData({ ...meetup, title: "Winter meetup", revision: 4 }))
    assert.deepEqual(calls[1]?.operation, { type: "capacity", eventNo: 4, expectedRevision: 4, capacity: 12 })
    assert.equal(calls[1]?.revision, 8)
    await settle(eventData({ ...meetup, title: "Winter meetup", capacity: 12, revision: 5 }))
    assert.equal(calls.length, 2)
})
test("A refused part stops the ones after it and says why", async () => {
    const { ui, calls, form, settle } = await openEvent()
    type(form, "What", "Winter meetup")
    choose(form, "Room for", "A number of people")
    await submit(form)
    await settle(eventData(meetup), "failed", "The title breaks a rule")
    assert.ok(ui.getByText("The title breaks a rule"))
    assert.equal(calls.length, 1)
    assert.equal((form.getByLabelText("What") as HTMLInputElement).value, "Winter meetup")
})
test("A part someone else changed during the save is not written over", async () => {
    const { calls, form, settle } = await openEvent()
    type(form, "What", "Winter meetup")
    choose(form, "Room for", "A number of people")
    type(form, "Seats", "12")
    await submit(form)
    await settle(eventData({ ...meetup, title: "Winter meetup", capacity: 40, revision: 5 }))
    assert.equal(calls.length, 1)
    assert.ok(form.getByText(/Someone changed this event in the meantime/))
})
test("Reminders too early for new dates go before the dates change", async () => {
    const { calls, form, settle } = await openEvent({ reminderOffsets: [576000] })
    fireEvent.click(form.getByRole("checkbox", { name: "400 days", hidden: true }))
    choose(form, "How often", "Every week")
    await submit(form)
    assert.deepEqual(calls[0]?.operation, { type: "reminders", ...binding, offsets: [] })
    await settle(eventData({ ...meetup, reminderOffsets: [], revision: 4 }))
    assert.equal((calls[1]?.operation as { type: string }).type, "calendar")
})
test("An edited event survives a change made elsewhere and is sent only after a look at it", async () => {
    const { calls, form, show } = await openEvent()
    type(form, "What", "My title")
    await show(eventData({ ...meetup, revision: 4, title: "Another title" }))
    assert.equal((form.getByLabelText("What") as HTMLInputElement).value, "My title")
    assert.ok(form.getByText("Changed elsewhere"))
    await submit(form)
    assert.equal(calls.length, 0)
    fireEvent.click(form.getByRole("button", { name: "Keep my draft after review", hidden: true }))
    await submit(form)
    assert.deepEqual(calls[0]?.operation, {
        type: "content",
        eventNo: 4,
        expectedRevision: 4,
        title: "My title",
        description: "Chat",
    })
    assert.equal(calls[0]?.revision, 8)
})
test("A removed event keeps its draft for copying and cannot be saved", async () => {
    const { calls, form, show } = await openEvent()
    type(form, /^When/, "2030-02-01T10:00")
    await show(eventData(meetup), { removedDefinitions: ["4"] })
    assert.equal((form.getByLabelText(/^When/) as HTMLInputElement).value, "2030-02-01T10:00")
    assert.equal((form.getByRole("button", { name: "Save changes", hidden: true }) as HTMLButtonElement).disabled, true)
    await submit(form)
    assert.equal(calls.length, 0)
})
test("A draft posts on the first click once its changes are saved, and not while events are off or its date passed", async () => {
    const { ui, calls, form } = await openEvent()
    const post = () => ui.queryByRole("button", { name: /^Post in #/, hidden: true }) as HTMLButtonElement | null
    type(form, "What", "Unsaved")
    assert.equal(post()!.disabled, true)
    type(form, "What", "Meetup")
    assert.equal(post()!.disabled, false)
    await act(async () => {
        fireEvent.click(post()!)
    })
    assert.deepEqual(calls[0]?.operation, { type: "publish", ...binding })
    cleanup()
    const off = setup(EventSettings, "events", {
        settings: { enabled: false, revision: 1, threads: false },
        events: [meetup],
    })
    await openAll(off.ui)
    assert.equal((off.ui.getByRole("button", { name: /^Post in #/, hidden: true }) as HTMLButtonElement).disabled, true)
    assert.ok(off.ui.getByText("Events are off"))
    cleanup()
    const passed = await openEvent({
        calendar: { ...calendar, dates: [{ ...calendar.dates[0]!, startsAt: 1, endsAt: 2 }] },
    })
    assert.equal(
        (passed.ui.getByRole("button", { name: /^Post in #/, hidden: true }) as HTMLButtonElement).disabled,
        true,
    )
    assert.ok(passed.ui.getByText("Its date has passed"))
})
test("An open event can be cancelled and any other deleted, each after a tick", async () => {
    for (const [state, name, operation] of [
        ["open", "Cancel Meetup", { type: "cancel", ...binding }],
        ["draft", "Delete Meetup", { type: "forget", ...binding, confirm: "forget" }],
        ["cancelled", "Delete Meetup", { type: "forget", ...binding, confirm: "forget" }],
    ] as const) {
        const { ui, calls } = setup(EventSettings, "events", eventData({ ...meetup, state }))
        await openAll(ui)
        const form = section(ui, name)
        await submit(form)
        assert.equal(calls.length, 0, "nothing happens without the tick")
        fireEvent.click(form.getByRole("checkbox", { hidden: true }))
        await submit(form)
        assert.deepEqual(calls[0]?.operation, operation)
        cleanup()
    }
})
test("One date of a repeat moves with its number, and the others stay", async () => {
    const dates = [10, 17].map((day, index) => ({
        occurrenceNo: index + 1,
        localMinute: `2030-01-${day}T09:00`,
        startsAt: Date.parse(`2030-01-${day}T09:00Z`),
        endsAt: Date.parse(`2030-01-${day}T10:00Z`),
        offsetMinutes: 0,
        state: "open" as const,
        going: 3,
        waitlisted: 0,
    }))
    const { ui, calls } = await openEvent({
        state: "open",
        calendar: { ...calendar, recurrence: { type: "weekly", interval: 1 } },
        occurrences: dates,
    })
    const form = section(ui, "Move one date of Meetup")
    type(form, "Which date", "2")
    assert.equal((form.getByLabelText("New day and time") as HTMLInputElement).value, "2030-01-17T09:00")
    type(form, "New day and time", "2030-01-18T10:30")
    await submit(form)
    assert.deepEqual(calls[0]?.operation, {
        type: "move",
        ...binding,
        occurrenceNo: 2,
        localMinute: "2030-01-18T10:30",
        fold: "reject",
    })
})
test("Only an event that is not posted yet can move to another channel", async () => {
    const { calls, form } = await openEvent()
    pick(form, "Where", "cal")
    await submit(form)
    assert.deepEqual(calls[0]?.operation, { type: "destination", ...binding, channelId: "456" })
    cleanup()
    const posted = await openEvent({ state: "open" })
    assert.equal(posted.form.queryByRole("combobox", { name: "Where", hidden: true }), null)
})
