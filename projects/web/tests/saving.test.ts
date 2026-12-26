import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { ConvexError } from "convex/values"
import { getFunctionName } from "convex/server"
import type { ConvexReactClient } from "convex/react"
import { createElement } from "react"
import type {
    DashboardConfigurationDataMap,
    DashboardConfigurationOperationMap,
} from "@neonflux/backend/dashboard-contracts"
import { ConfigurationSection, preloadForms } from "../src/configuration-section.tsx"
import type { SectionId } from "../src/dashboard-location.ts"
import { DraftScopeProvider, clearAllDrafts, useDraftForms } from "../src/drafts.ts"
import { MemberSearchProvider } from "../src/member-search.tsx"
import { SaveBar, SaveBarProvider } from "../src/save-bar.tsx"
import {
    act,
    catalog,
    cleanup,
    fireEvent,
    openAll,
    pick,
    render,
    section,
    submit,
    type,
    within,
} from "./play-harness.ts"

// The pages of a server over a backend that knows revisions and requests as the real one does, with a bot that works only when told to
await preloadForms()
afterEach(() => {
    cleanup()
    clearAllDrafts()
})
type Data = Pick<DashboardConfigurationDataMap, "feeds" | "tickets" | "suggestions" | "events">
type Family = keyof Data
type Operation = DashboardConfigurationOperationMap[Family]
interface Job {
    id: string
    family: Family
    state: "queued" | "applied" | "failed" | "conflict"
    operation: Operation
    expected: number
    error?: string
}
const users = { userId: "1", serverId: "2" }
/** What the backend makes of a change the bot allows */
function apply(data: Data, operation: Operation): Data {
    const { tickets, feeds, suggestions, events } = data,
        op = operation as { type: string } & Record<string, unknown>
    const category = (name: unknown, change: (row: (typeof tickets.categories)[number]) => object) => ({
        ...data,
        tickets: {
            ...tickets,
            categories: tickets.categories.map((row) =>
                row.name === name ? { ...row, ...change(row), revision: row.revision + 1 } : row,
            ),
        },
    })
    switch (op.type) {
        case "add":
            return {
                ...data,
                feeds: {
                    ...feeds,
                    subscriptions: [
                        ...feeds.subscriptions,
                        { ...op, enabled: true, createdAt: 1, status: {} } as never,
                    ],
                },
            }
        case "category-create": {
            const { type: _, ...rest } = op
            return {
                ...data,
                tickets: {
                    ...tickets,
                    categories: [
                        ...tickets.categories,
                        { revision: 1, enabled: true, questions: [], cannedReplies: [], ...rest } as never,
                    ],
                },
            }
        }
        case "create": {
            const { type: _, ...rest } = op
            return {
                ...data,
                events: {
                    ...events,
                    events: [{ ...rest, eventNo: 4, revision: 1, state: "draft", reminderOffsets: [] } as never],
                },
            }
        }
        case "calendar":
            return {
                ...data,
                events: { ...events, events: events.events.map((row) => ({ ...row, calendar: op.calendar as never })) },
            }
        case "category-update":
            return category(op.name, () => op.patch as object)
        case "category-delete":
            return { ...data, tickets: { ...tickets, categories: [] } }
        case "panel-post":
            return {
                ...data,
                tickets: {
                    ...tickets,
                    panels: [
                        {
                            categoryName: String(op.categoryName),
                            channelId: String(op.channelId),
                            messageId: "777",
                            createdAt: 1,
                        },
                    ],
                },
            }
        case "settings":
            return "retentionDays" in op
                ? { ...data, tickets: { ...tickets, settings: { ...tickets.settings, enabled: Boolean(op.enabled) } } }
                : {
                      ...data,
                      suggestions: {
                          ...suggestions,
                          settings: { ...suggestions.settings, enabled: Boolean(op.enabled) },
                      },
                  }
        default:
            throw new Error(`The backend stand-in does not know ${op.type}`)
    }
}
function server(first: SectionId, start: Partial<Data> = {}) {
    let data: Data = {
        feeds: { xConfigured: false, xPaused: false, subscriptions: [] },
        tickets: { settings: { enabled: false, retentionDays: 7 }, categories: [] },
        suggestions: {
            settings: {
                enabled: false,
                revision: 1,
                channelId: "321",
            } as Data["suggestions"]["settings"],
        },
        events: { settings: { enabled: true, revision: 1 }, events: [] } as never,
        ...start,
    }
    const revisions = { feeds: 4, tickets: 4, suggestions: 4, events: 4 } as Record<Family, number>,
        calls: Operation[] = [],
        listeners = new Set<() => void>()
    let jobs: Job[] = []
    const snapshot = (family: Family) => ({
        family,
        serverId: "2",
        configRevision: revisions[family],
        data: data[family],
        jobs: jobs.filter((job) => job.family === family),
    })
    let shown = new Map<string, unknown>()
    const publish = () => {
        shown = new Map()
        for (const listener of [...listeners]) listener()
    }
    const client = {
        watchQuery: (ref: unknown, args: { family?: Family }) => {
            const name = getFunctionName(ref as never)
            return {
                localQueryResult: () => {
                    if (name === "dashboardViews:general") return { serverId: "2", prefix: "!", revision: 1 }
                    if (name !== "dashboardConfiguration:snapshot") return undefined
                    if (!shown.has(args.family!)) shown.set(args.family!, snapshot(args.family!))
                    return shown.get(args.family!)
                },
                onUpdate: (listener: () => void) => {
                    listeners.add(listener)
                    return () => listeners.delete(listener)
                },
            }
        },
        action: async (_: unknown, args: { family: Family; operation: Operation; expectedConfigRevision: number }) => {
            const { family, operation, expectedConfigRevision: expected } = args
            if (expected !== revisions[family]) return { queued: false, conflict: true, revision: revisions[family] }
            if (jobs.some((job) => job.family === family && job.state === "queued"))
                throw new ConvexError({ status: 409, error: "A configuration change is still pending" })
            calls.push(operation)
            const job: Job = { id: `job${calls.length}`, family, state: "queued", operation, expected }
            jobs = [job, ...jobs]
            queueMicrotask(publish)
            return { queued: true, conflict: false, revision: expected, jobId: job.id }
        },
    } as unknown as ConvexReactClient
    let page: SectionId = first
    function Bar() {
        const drafts = useDraftForms(users.userId, users.serverId)
        return createElement(SaveBar, { section: page, drafts, openDraft: () => {}, discardAll: () => {} })
    }
    const element = () =>
        createElement(
            MemberSearchProvider,
            { value: { client, sessionToken: "synthetic", serverId: "2" } },
            createElement(
                SaveBarProvider,
                null,
                createElement(
                    DraftScopeProvider,
                    { key: page, value: { ...users, section: page } },
                    createElement(ConfigurationSection, {
                        section: page as "feeds",
                        client,
                        sessionToken: "synthetic",
                        serverId: "2",
                        connected: true,
                        catalog: { ...catalog, ownerId: "99" },
                        catalogLoading: false,
                        catalogError: false,
                    }),
                ),
                createElement(Bar),
            ),
        )
    const ui = render(element())
    return {
        ui,
        calls,
        data: () => data,
        open: (next: SectionId) =>
            act(async () => {
                page = next
                ui.rerender(element())
            }),
        /** The bot is done with the change that waits, or refuses it */
        bot: (error?: string) =>
            act(async () => {
                const job = jobs.findLast((value) => value.state === "queued")
                assert.ok(job, "a change waits for the bot")
                if (error) Object.assign(job, { state: "failed", error })
                else {
                    data = apply(data, job.operation)
                    revisions[job.family]++
                    job.state = "applied"
                }
                jobs = jobs.map((value) => ({ ...value }))
                publish()
            }),
        /** Another admin's change, which waits for the bot like every other */
        other: (family: Family, operation: Operation) =>
            act(async () => {
                jobs = [
                    { id: "other", family, state: "queued", operation, expected: revisions[family] },
                    ...jobs.filter((job) => job.id !== "other"),
                ]
                publish()
            }),
        bar: () => ui.queryByRole("complementary", { name: "Unsaved changes" })?.textContent ?? "",
    }
}
const follow = (account: string) => ({
    type: "add" as const,
    provider: "bluesky" as const,
    accountId: `pending:${account}`,
    channelId: "123",
})
const names = (data: Data) => data.feeds.subscriptions.map((row) => row.accountId.replace("pending:", ""))
const button = (form: ReturnType<typeof section>) =>
    form.getAllByRole<HTMLButtonElement>("button", { hidden: true }).find((item) => item.type === "submit")!

test("Every add is taken at once and goes out when the one before it is done, and a refused one stops no later one", async () => {
    const page = server("feeds"),
        form = () => section(page.ui, "Follow an account"),
        add = async (account: string) => {
            type(form(), "Bluesky handle or link", account)
            await submit(form())
        }
    pick(form(), "Post in", "wel")
    await add("one.example.test")
    await add("two.example.test")
    await add("three.example.test")
    assert.equal(page.calls.length, 1, "the bot gets one change at a time")
    assert.equal(button(form()).textContent, "Next in line…")
    await page.bot("NeonFlux may not post in that channel")
    assert.match(form().getByRole("alert", { hidden: true }).textContent!, /may not post in that channel/)
    assert.deepEqual(page.calls.at(-1), follow("two.example.test"))
    await page.bot()
    await page.bot()
    assert.deepEqual(names(page.data()), ["two.example.test", "three.example.test"])
    assert.equal(form().getByLabelText<HTMLInputElement>("Bluesky handle or link").value, "", "ready for the next one")
})

test("Another admin's change on its way holds up no click, and an untouched form does not say it waits", async () => {
    const page = server("feeds"),
        form = () => section(page.ui, "Follow an account")
    await page.other("feeds", follow("theirs.example.test"))
    assert.equal(button(form()).textContent, "Follow account")
    pick(form(), "Post in", "wel")
    type(form(), "Bluesky handle or link", "mine.example.test")
    await submit(form())
    assert.equal(page.calls.length, 0)
    await page.bot()
    await page.bot()
    assert.deepEqual(names(page.data()), ["theirs.example.test", "mine.example.test"])
})

test("Adds go on when their page is left, and are no unsaved changes then", async () => {
    const page = server("feeds"),
        form = () => section(page.ui, "Follow an account")
    pick(form(), "Post in", "wel")
    for (const account of ["one.example.test", "two.example.test"]) {
        type(form(), "Bluesky handle or link", account)
        await submit(form())
    }
    await page.open("suggestions")
    assert.match(page.bar(), /^Saving…/)
    await page.bot()
    await page.bot()
    assert.deepEqual(names(page.data()), ["one.example.test", "two.example.test"])
    assert.equal(Object.keys(window.sessionStorage).length, 0, "no draft is left behind")
    await page.open("feeds")
    assert.equal(form().queryByDisplayValue("two.example.test"), null, "nothing invites to add it twice")
})

test("What was typed after the last save stays an unsaved change when the page is left", async () => {
    const page = server("feeds"),
        form = () => section(page.ui, "Follow an account")
    pick(form(), "Post in", "wel")
    type(form(), "Bluesky handle or link", "one.example.test")
    await submit(form())
    type(form(), "Bluesky handle or link", "two.example.test")
    await page.open("suggestions")
    await page.bot()
    assert.match(page.bar(), /Unsaved changes on 1 other page/)
    await page.open("feeds")
    assert.ok(form().getByDisplayValue("two.example.test"))
    assert.equal(form().queryByText("Changed elsewhere"), null)
    await submit(form())
    await page.bot()
    assert.deepEqual(names(page.data()), ["one.example.test", "two.example.test"])
})

test("A save that waits is not written over someone else's change after its page was left", async () => {
    const page = server("feeds"),
        form = () => section(page.ui, "Follow an account")
    await page.other("feeds", follow("theirs.example.test"))
    pick(form(), "Post in", "wel")
    type(form(), "Bluesky handle or link", "mine.example.test")
    await submit(form())
    await page.open("suggestions")
    await page.bot()
    assert.equal(page.calls.length, 0)
    assert.match(page.bar(), /Unsaved changes on 1 other page/)
    await page.open("feeds")
    assert.ok(form().getByDisplayValue("mine.example.test"), "the draft waits there")
    assert.match(form().getByRole("alert", { hidden: true }).textContent!, /Settings changed before your save/)
})

async function createCategory(page: ReturnType<typeof server>) {
    const form = section(page.ui, "Create ticket category")
    type(form, "Name", "help")
    type(form, /^Questions to ask first/, "What happened?")
    pick(form, "Channel with the ticket message", "wel")
    await submit(form)
}
const steps = (page: ReturnType<typeof server>) => page.calls.map((call) => ("type" in call ? call.type : ""))

test("A first ticket category is set up to the end after its page was left", async () => {
    const page = server("tickets")
    await createCategory(page)
    await page.bot()
    await page.open("suggestions")
    for (let step = 0; step < 3; step++) await page.bot()
    assert.deepEqual(steps(page), ["category-create", "category-update", "panel-post", "settings"])
    const { tickets } = page.data()
    assert.deepEqual(tickets.categories[0]!.questions, ["What happened?"])
    assert.equal(tickets.settings.enabled, true)
    assert.equal(page.bar(), "")
    await page.open("tickets")
    assert.equal(section(page.ui, "Create ticket category").getByLabelText<HTMLInputElement>("Name").value, "")
})

test("A form opened again while its save runs shows that, and takes the end of it", async () => {
    const page = server("tickets")
    await createCategory(page)
    await page.open("suggestions")
    await page.bot()
    await page.open("tickets")
    const form = section(page.ui, "Create ticket category")
    assert.deepEqual([button(form).textContent, button(form).disabled], ["Saving…", true])
    assert.equal(form.queryByText(/Your earlier changes to this form were restored/), null)
    for (let step = 0; step < 3; step++) await page.bot()
    assert.equal(steps(page).length, 4)
    assert.equal(form.getByLabelText<HTMLInputElement>("Name").value, "")
})

test("A step refused after the page was left says why there, and trying again goes on with what exists", async () => {
    const page = server("tickets")
    await createCategory(page)
    await page.open("suggestions")
    await page.bot()
    await page.bot()
    await page.bot("NeonFlux may not post in that channel")
    assert.match(page.bar(), /Unsaved changes on 1 other page/)
    await page.open("tickets")
    const form = section(page.ui, "Create ticket category")
    assert.match(form.getByRole("alert", { hidden: true }).textContent!, /may not post in that channel/)
    await submit(form)
    await page.bot()
    await page.bot()
    assert.deepEqual(steps(page).slice(3), ["panel-post", "settings"], "the category is not created again")
    assert.equal(page.data().tickets.settings.enabled, true, "it is still the first one")
})

test("A new event gets its date after its page was left", async () => {
    const page = server("events"),
        form = section(page.ui, "Create event")
    type(form, "What", "Meetup")
    type(form, /^When/, "2030-01-10T20:00")
    pick(form, "Where", "wel")
    await submit(form)
    await page.open("feeds")
    await page.bot()
    await page.bot()
    assert.deepEqual(steps(page), ["create", "calendar"])
    assert.equal(page.bar(), "")
})

const category = {
    name: "help",
    revision: 3,
    enabled: true,
    visibility: "private" as const,
    description: "Help",
    parentId: null,
    supportRoleIds: [],
    questions: [],
    cannedReplies: [],
}
test("The bar takes a save while another change is on its way, and says when everything is saved", async () => {
    const page = server("tickets", {
        tickets: { settings: { enabled: false, retentionDays: 7 }, categories: [category] },
    })
    await openAll(page.ui)
    await act(async () => void fireEvent.click(page.ui.getByRole("checkbox", { name: "Tickets" })))
    const form = section(page.ui, "Ticket category: help")
    type(form, "What it is for", "Ask us")
    assert.match(page.bar(), /^1 unsaved change/)
    const save = () => within(page.ui.getByRole("complementary", { name: "Unsaved changes" })).getByText("Save")
    await act(async () => void fireEvent.click(save()))
    assert.match(page.bar(), /^Saving…/)
    assert.deepEqual(steps(page), ["settings"])
    await page.bot()
    assert.deepEqual(steps(page), ["settings", "category-update"])
    await page.bot()
    assert.match(page.bar(), /^Saved/)
    assert.equal(page.data().tickets.categories[0]!.description, "Ask us")
})

test("A waiting save of an item that is removed holds up no other", async () => {
    const page = server("tickets", {
        tickets: { settings: { enabled: false, retentionDays: 7 }, categories: [category] },
    })
    await openAll(page.ui)
    await page.other("tickets", { type: "category-delete", name: "help", expectedRevision: 3 })
    const form = section(page.ui, "Ticket category: help")
    type(form, "What it is for", "Ask us")
    await submit(form)
    await act(async () => void fireEvent.click(page.ui.getByRole("checkbox", { name: "Tickets" })))
    await page.bot()
    assert.deepEqual(steps(page), ["settings"])
})

test("A refused switch goes back and says why beside it, also after its page was left", async () => {
    const page = server("suggestions"),
        power = () => page.ui.getByRole("checkbox", { name: "Suggestions" }) as HTMLInputElement,
        reason = () => section(page.ui, "Suggestions").getByRole("alert").textContent!
    await act(async () => void fireEvent.click(power()))
    assert.equal(power().checked, true)
    await page.bot("NeonFlux may not write in that channel")
    assert.equal(power().checked, false)
    assert.match(reason(), /may not write in that channel$/, "no word about a draft")
    assert.equal(page.bar(), "")
    await act(async () => void fireEvent.click(power()))
    await page.open("feeds")
    await page.bot("NeonFlux still may not write in that channel")
    assert.match(page.bar(), /Unsaved changes on 1 other page/, "the person who left hears of it")
    await page.open("suggestions")
    assert.equal(power().checked, false)
    assert.match(reason(), /still may not write in that channel$/)
    assert.equal(page.bar(), "")
})
