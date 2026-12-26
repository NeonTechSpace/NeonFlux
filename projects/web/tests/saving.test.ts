import assert from "node:assert/strict"
import { test } from "node:test"
import { clearAllDrafts } from "../src/drafts.ts"
import { act, choose, cleanup, fireEvent, openAll, pick, section, submit, type, within } from "./play-harness.ts"
import { server, type Data } from "./saving-harness.ts"

const follow = (account: string) => ({
    type: "add" as const,
    provider: "bluesky" as const,
    accountId: `pending:${account}`,
    channelId: "123",
})
const account = (form: ReturnType<typeof section>) =>
    form.getByLabelText("Bluesky handle or link") as unknown as HTMLInputElement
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
    const item = () => form().getByRole("list", { name: "Not added", hidden: true }).textContent!
    assert.match(item(), /one\.example\.test.*may not post in that channel/, "it says which one")
    assert.deepEqual(page.calls.at(-1), follow("two.example.test"))
    await page.bot()
    await page.bot()
    assert.deepEqual(names(page.data()), ["two.example.test", "three.example.test"])
    // Nothing else is in the form any more, so what was refused is back in it
    assert.equal(account(form()).value, "one.example.test")
    assert.match(
        form().getByRole("alert", { hidden: true }).textContent!,
        /may not post in that channel\. Your draft has been kept/,
    )
    await submit(form())
    await page.bot()
    assert.equal(names(page.data()).at(-1), "one.example.test")
    assert.equal(account(form()).value, "", "ready for the next one")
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
    assert.match(form().getByRole("alert", { hidden: true }).textContent!, /Another change went first after this page/)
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

test("Several refused adds are all kept, on the page, after leaving it and after a reload", async () => {
    const page = server("feeds"),
        form = () => section(page.ui, "Follow an account"),
        list = () => form().queryByRole("list", { name: "Not added", hidden: true })?.textContent ?? "",
        put = (name: string) =>
            act(
                async () =>
                    void fireEvent.click(
                        within(
                            within(form().getByRole("list", { name: "Not added", hidden: true }))
                                .getByText(new RegExp(name))
                                .closest("li")!,
                        ).getByRole("button", { name: "Put back into the form", hidden: true }),
                    ),
            )
    pick(form(), "Post in", "wel")
    for (const name of ["one.example.test", "two.example.test", "three.example.test"]) {
        type(form(), "Bluesky handle or link", name)
        await submit(form())
    }
    await page.bot("No room for one")
    await page.open("suggestions")
    await page.bot("No room for two")
    await page.bot()
    assert.deepEqual(names(page.data()), ["three.example.test"])
    assert.match(page.bar(), /Unsaved changes on 1 other page/)
    await page.open("feeds")
    assert.equal(account(form()).value, "one.example.test")
    assert.match(form().getByRole("alert", { hidden: true }).textContent!, /No room for one/)
    assert.match(list(), /two\.example\.test.*No room for two/)
    // What stands in the form changes places with what is put back, and nothing is sent by that
    await put("two\\.example")
    assert.equal(account(form()).value, "two.example.test")
    assert.match(list(), /one\.example\.test/)
    assert.equal(page.calls.length, 3)
    page.reload()
    await act(async () => {})
    assert.equal(account(form()).value, "two.example.test")
    assert.match(list(), /one\.example\.test/)
})

test("A save that waits while another admin changes the same setting asks first, and never writes over it after leaving", async () => {
    for (const leaves of [false, true]) {
        const page = server("tickets"),
            form = () => section(page.ui, "Closed tickets")
        await openAll(page.ui)
        await page.other("tickets", { type: "settings", enabled: false, retentionDays: 30 })
        choose(form(), "Keep what was written in a closed ticket for", "90 days")
        await submit(form())
        if (leaves) await page.open("feeds")
        await page.bot()
        assert.equal(page.calls.length, 0)
        assert.equal(page.data().tickets.settings.retentionDays, 30)
        if (leaves) assert.match(page.bar(), /Unsaved changes on 1 other page/)
        else assert.ok(form().getByText("Changed elsewhere"))
        cleanup()
        clearAllDrafts()
    }
})

test("A waiting removal goes on after the person's own change to the item, and not after someone else's", async () => {
    const tickets = { settings: { enabled: false, retentionDays: 7 }, categories: [category] },
        remove = async (page: ReturnType<typeof server>) => {
            await openAll(page.ui)
            await submit(section(page.ui, "Delete ticket category: help"))
        }
    const theirs = server("tickets", { tickets })
    await openAll(theirs.ui)
    await theirs.other("tickets", {
        type: "category-update",
        name: "help",
        expectedRevision: 3,
        patch: { description: "Theirs" },
    })
    await remove(theirs)
    await theirs.bot()
    assert.equal(theirs.calls.length, 0)
    const said = section(theirs.ui, "Delete ticket category: help").getByRole("alert", { hidden: true }).textContent!
    assert.match(said, /^Not done: What this applies to changed in the meantime\. Look at it, then try again$/)
    cleanup()
    clearAllDrafts()
    const own = server("tickets", { tickets })
    await openAll(own.ui)
    type(section(own.ui, "Ticket category: help"), "What it is for", "Mine")
    await submit(section(own.ui, "Ticket category: help"))
    await remove(own)
    await own.bot()
    await own.bot()
    assert.deepEqual(own.data().tickets.categories, [])
})
