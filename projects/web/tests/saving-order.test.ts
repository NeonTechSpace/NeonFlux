import assert from "node:assert/strict"
import { test } from "node:test"
import type { SectionId } from "../src/dashboard-location.ts"
import { clearAllDrafts } from "../src/drafts.ts"
import { act, choose, cleanup, fireEvent, openAll, pick, section, submit, type } from "./play-harness.ts"
import { server, type Data } from "./saving-harness.ts"

type Page = ReturnType<typeof server>
interface Change {
    name: string
    make: (page: Page) => Promise<void>
    holds: (data: Data) => boolean
}
const flip = (page: Page, name: string | RegExp) =>
    act(async () => void fireEvent.click(page.ui.getByRole("checkbox", { name, hidden: true })))
const save = async (page: Page, form: string, change: (at: ReturnType<typeof section>) => void) => {
    change(section(page.ui, form))
    await submit(section(page.ui, form))
}
const command = ({ responses }: Data) => responses.definitions[0]!,
    STICKY_TEXT = "Sticky text"
/** Two changes of one page whose requests hold a setting of each other. built says that the second one also goes through after its page
 *  was left, since it is built on the settings as they are then. Otherwise it stays as a draft */
const pairs: Array<{ page: SectionId; built: boolean; changes: [Change, Change] }> = [
    {
        page: "tickets",
        built: true,
        changes: [
            {
                name: "the switch",
                make: (page) => flip(page, "Tickets"),
                holds: ({ tickets }) => tickets.settings.enabled,
            },
            {
                name: "how long closed tickets are kept",
                make: (page) =>
                    save(page, "Closed tickets", (form) =>
                        choose(form, "Keep what was written in a closed ticket for", "90 days"),
                    ),
                holds: ({ tickets }) => tickets.settings.retentionDays === 90,
            },
        ],
    },
    {
        page: "showcase",
        built: true,
        changes: [
            {
                name: "the switch",
                make: (page) => flip(page, "Showcases"),
                holds: ({ showcase }) => showcase.settings.enabled,
            },
            {
                name: "the channel",
                make: (page) => save(page, "Posting", (form) => pick(form, "Channel", "wel")),
                holds: ({ showcase }) => showcase.settings.channelId === "123",
            },
        ],
    },
    {
        page: "profile",
        built: true,
        changes: [
            {
                name: "the switch",
                make: (page) => flip(page, "Profiles"),
                holds: ({ profile }) => profile.settings.enabled,
            },
            {
                name: "the wait",
                make: (page) =>
                    save(page, "In chat", (form) => choose(form, "Wait between two !profile commands", "1 minute")),
                holds: ({ profile }) => profile.settings.cooldownSeconds === 60,
            },
        ],
    },
    {
        page: "lockdown",
        built: false,
        changes: [
            {
                name: "pausing invites",
                make: (page) => flip(page, "Pauses invites"),
                holds: ({ lockdown }) => lockdown.settings.pauseInvites === true,
            },
            {
                name: "pausing direct messages",
                make: (page) => flip(page, "Pauses direct messages between members"),
                holds: ({ lockdown }) => lockdown.settings.pauseMemberDms === true,
            },
        ],
    },
    {
        page: "custom",
        built: false,
        changes: [
            {
                name: "switching a command off",
                make: (page) => flip(page, "Members can use it"),
                holds: (data) => !command(data).enabled,
            },
            {
                name: "its answer",
                make: (page) => save(page, "Response: hello", (form) => type(form, "Message text", "Hello there")),
                holds: (data) => JSON.stringify(command(data).reply).includes("Hello there"),
            },
        ],
    },
    {
        page: "events",
        built: true,
        changes: [
            {
                name: "the switch",
                make: (page) => flip(page, "Events"),
                holds: ({ events }) => !events.settings.enabled,
            },
            {
                name: "threads",
                make: (page) =>
                    save(page, "Discussion threads", (form) =>
                        fireEvent.click(form.getByRole("checkbox", { hidden: true })),
                    ),
                holds: ({ events }) => events.settings.threads,
            },
        ],
    },
    {
        page: "sticky",
        built: true,
        changes: [
            {
                name: "one item",
                make: (page) =>
                    save(page, "Sticky in 🌿 Welcome", (form) => type(form, STICKY_TEXT, "Read them twice")),
                holds: ({ sticky }) => sticky.stickies[0]!.content === "Read them twice",
            },
            {
                name: "another item",
                make: (page) => save(page, "Sticky in ⭐ Calendar", (form) => type(form, STICKY_TEXT, "Be kinder")),
                holds: ({ sticky }) => sticky.stickies[1]!.content === "Be kinder",
            },
        ],
    },
]

for (const { page: place, built, changes } of pairs)
    for (const [first, second] of [changes, [changes[1], changes[0]] as const])
        for (const leaves of [false, true])
            test(`${place}: ${second.name} saved right after ${first.name}${leaves ? ", then leaving" : ""}, undoes nothing`, async () => {
                const page = server(place)
                await openAll(page.ui)
                await first.make(page)
                await second.make(page)
                assert.equal(page.calls.length, 1, "the second one waits")
                if (leaves) await page.open("feeds")
                while (page.waits()) await page.bot()
                assert.ok(first.holds(page.data()), `${first.name} stays`)
                if (!leaves || built) {
                    assert.ok(second.holds(page.data()), `${second.name} is saved too`)
                    assert.doesNotMatch(page.bar(), /Unsaved/)
                    return
                }
                // The page showed nothing newer, so the backend refuses it and the draft waits there
                assert.equal(second.holds(page.data()), false)
                assert.match(page.bar(), /Unsaved changes on 1 other page/)
            })

test("A name changed and changed back right away ends as it was, or stays a draft once its page is left", async () => {
    for (const leaves of [false, true]) {
        const page = server("rolepicker"),
            rename = (title: string) => save(page, "Menu Games", (form) => type(form, "Name", title))
        await openAll(page.ui)
        await rename("Play")
        await rename("Games")
        if (leaves) await page.open("feeds")
        while (page.waits()) await page.bot()
        const [menu] = page.data().rolepicker.settings.menus
        if (!leaves) assert.equal(menu!.title, "Games")
        else assert.match(page.bar(), /Unsaved changes on 1 other page/)
        cleanup()
        clearAllDrafts()
    }
})

test("Filters end as they were chosen last, whatever another button of the page changed right before", async () => {
    for (const leaves of [false, true]) {
        const page = server("moderation"),
            power = (choice: string) =>
                save(page, "Spam and link filters", (form) => choose(form, "Spam and link filters", choice))
        await openAll(page.ui)
        await submit(section(page.ui, "Let the warning limit act"))
        await power("Watch only")
        if (leaves) await page.open("feeds")
        while (page.waits()) await page.bot()
        const { automodEnabled, automodMode } = page.data().moderation.settings
        assert.deepEqual([automodEnabled, automodMode], [true, "dry-run"])
        assert.doesNotMatch(page.bar(), /Unsaved/)
        cleanup()
        clearAllDrafts()
    }
})
