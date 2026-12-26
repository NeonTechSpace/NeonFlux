import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { getFunctionName } from "convex/server"
import { createElement, useState } from "react"
import type { DashboardConfigurationDataMap } from "@neonflux/backend/dashboard-contracts"
import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import { GreetingSettings } from "../src/greeting-settings.tsx"
import { SaveBar, SaveBarProvider } from "../src/save-bar.tsx"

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

type Routes = DashboardConfigurationDataMap["greetings"]["settings"]["routes"]
type Route = Routes["welcome"]
interface Saved {
    kind: "draft" | "template"
    name: string
    revision: number
    content: PublishingContent
}
const empty: Route = { revision: 1, enabled: false, timing: "join" }
/** A greeting that follows a saved message. A direct message has no channel */
const following = (saved: Saved, rest: Partial<Route> = {}, channelId: string | null = "127"): Route => ({
    ...empty,
    ...(channelId ? { channelId } : {}),
    templateName: saved.name,
    templateRevision: saved.revision,
    content: saved.content,
    ...rest,
})
const catalog = {
    serverId: "2",
    roles: [],
    channels: [
        { id: "124", name: "news", type: 5 },
        { id: "127", name: "welcome", type: 0 },
    ],
}
type Call = { family: string; operation: { type: string } & Record<string, unknown>; revision: number }

/** The section over a small stand-in for the backend. Changes to a greeting wait for the bot until the test applies them */
function setup(
    routes: Partial<Routes>,
    stored: Saved[] = [],
    fetchText?: (name: string) => Promise<unknown>,
    verification: { on: boolean; posted: boolean } = { on: true, posted: true },
    /** With the bar that saves, as the page around the section has it */
    bar = false,
) {
    const calls: Call[] = []
    let refresh = () => {},
        revision = 4,
        jobs: Array<{ id: string; state: string; error?: string }> = [],
        refuse: string | undefined
    const roles = {
        roles: {
            settings: { verificationEnabled: verification.on },
            panels: [
                {
                    kind: "verification",
                    enabled: true,
                    withdrawing: false,
                    ...(verification.posted ? { published: {} } : {}),
                },
            ],
        },
    }
    const client = {
        watchQuery: () => ({ localQueryResult: () => roles, onUpdate: () => () => {} }),
        query: async (ref: unknown, args: { name: string; revision: number }) => {
            if (getFunctionName(ref as never) === "dashboardViews:templatePreview")
                return fetchText
                    ? fetchText(args.name)
                    : (stored.find((row) => row.name === args.name && row.revision === args.revision)?.content ?? null)
            return { family: "publishing", configRevision: 9, data: { settings: { enabled: false }, drafts: stored } }
        },
        action: async (_: unknown, args: { operation: Call["operation"]; expectedConfigRevision: number }) => {
            calls.push({ family: "publishing", operation: args.operation, revision: args.expectedConfigRevision })
            const { name, content } = args.operation as unknown as Saved
            stored.push({ kind: "template", name, revision: 1, content })
            return { queued: false, applied: true, conflict: false, revision: 10, jobId: "saved" }
        },
    }
    function Live() {
        const [, render] = useState(0)
        refresh = () => render((value) => value + 1)
        const props = {
            remote: {
                family: "greetings",
                serverId: "2",
                configRevision: revision,
                jobs,
                data: {
                    settings: {
                        claimsPerMinute: 10,
                        retentionDays: 180,
                        routes: { welcome: empty, dm: empty, goodbye: empty, ...routes },
                    },
                },
            },
            connected: true,
            catalog,
            templates: stored.map(({ kind, name, revision: saved }) => ({ kind, name, revision: saved })),
            previewConnection: { client, sessionToken: "synthetic" },
            queue: async (operation: Call["operation"], expected: number) => {
                calls.push({ family: "greetings", operation, revision: expected })
                jobs = [{ id: `job${calls.length}`, state: "queued" }, ...jobs]
                return { queued: true, conflict: false, revision, jobId: jobs[0]!.id }
            },
        } as unknown as ConfigSectionProps<"greetings">
        return createElement(GreetingSettings, props)
    }
    const ui = render(
        bar
            ? createElement(
                  SaveBarProvider,
                  null,
                  createElement(Live),
                  createElement(SaveBar, {
                      section: "greetings",
                      drafts: [],
                      openDraft: () => {},
                      discardAll: () => {},
                  }),
              )
            : createElement(Live),
    )
    const form = (name: string) => within(ui.getByRole("region", { name }))
    return {
        calls,
        form,
        text: (name: string) => form(name).getByRole("textbox", { name: "Message text" }) as HTMLTextAreaElement,
        write: (name: string, value: string) =>
            fireEvent.change(form(name).getByRole("textbox", { name: "Message text" }), { target: { value } }),
        flip: (name: string) => fireEvent.click(form(name).getByRole("checkbox", { name })),
        save: (name: string) =>
            act(async () => {
                fireEvent.submit(form(name).getByRole("button", { name: "Save changes" }).closest("form")!)
            }),
        /** The bot applies the change that waits, or refuses it */
        bot: (next: Partial<Routes>, error?: string) =>
            act(async () => {
                refuse = error
                jobs = jobs.map((job) =>
                    job.state === "queued"
                        ? { ...job, state: refuse ? "failed" : "applied", ...(refuse ? { error: refuse } : {}) }
                        : job,
                )
                if (!refuse) {
                    routes = { ...routes, ...next }
                    revision++
                }
                refresh()
            }),
    }
}
const shared: Saved = { kind: "template", name: "hello", revision: 3, content: { content: "Hi {user.name}" } }
const own: Saved = { kind: "template", name: "welcome", revision: 2, content: { content: "Welcome {user.mention}" } }

test("A greeting previews as a new member sees it, in its channel or as a direct message", () => {
    const embedded = {
        ...own,
        content: {
            content: "Welcome {user.mention} to **{server.name}**!",
            embed: { title: "Hello {user.name}", description: "Posted in {channel.id}" },
        },
    }
    const { form } = setup(
        {
            welcome: following(embedded, { enabled: true }),
            dm: following(shared, { enabled: true, timing: "verified" }, null),
        },
        [embedded, shared],
    )
    const welcome = form("Welcome in a channel"),
        preview = welcome.getByRole("region", { name: "Message preview" })
    assert.equal(preview.querySelector(".fx-preview-title")?.textContent, "welcome")
    assert.match(preview.textContent!, /Welcome @Alex/)
    assert.match(preview.textContent!, /Hello Alex/)
    assert.match(preview.textContent!, /Posted in 127/)
    const channel = welcome.getByRole("combobox", { name: "Channel" })
    fireEvent.change(channel, { target: { value: "news" } })
    fireEvent.keyDown(channel, { key: "Enter" })
    assert.equal(preview.querySelector(".fx-preview-title")?.textContent, "news")
    assert.match(preview.textContent!, /Posted in 124/)
    const dm = form("Welcome by direct message"),
        direct = dm.getByRole("region", { name: "Message preview" })
    assert.equal(direct.querySelector(".fx-preview-channel")?.textContent, "Direct message")
    assert.equal(direct.querySelector(".fx-channel-hash"), null)
    assert.equal((dm.getByRole("radio", { name: "After verification" }) as HTMLInputElement).checked, true)
    assert.equal(form("Goodbye").queryByRole("region", { name: "Message preview" }), null)
})

test("A text that changed in Saved messages loads before it can be edited, and the older copy never shows", async () => {
    let answer: (content: unknown) => void = () => {}
    const newer = { ...own, revision: 3, content: { content: "The new text" } }
    const { form, text } = setup(
        { welcome: following(own, { enabled: true }) },
        [newer],
        () =>
            new Promise((resolve) => {
                answer = resolve
            }),
    )
    const welcome = form("Welcome in a channel")
    assert.ok(welcome.getByText("Loading the text…"))
    assert.equal(welcome.queryByRole("textbox", { name: "Message text" }), null)
    assert.equal(welcome.queryByText(/Welcome/, { selector: ".fx-md *" }), null)
    await act(async () => answer(newer.content))
    assert.equal(text("Welcome in a channel").value, "The new text")
})

test("Rewriting a greeting is one change, also when it followed a shared saved message", async () => {
    const page = setup({ welcome: following(shared, { enabled: true }), goodbye: following(shared) }, [shared])
    assert.equal(page.text("Welcome in a channel").value, "Hi {user.name}")
    page.write("Welcome in a channel", "Hey {user.name}!")
    assert.ok(page.form("Welcome in a channel").getByText(/hello stays as it is/))
    await page.save("Welcome in a channel")
    // Nothing is written to the shared message from here. The backend saves the text as this greeting's own
    assert.deepEqual(page.calls, [
        {
            family: "greetings",
            operation: { type: "set", route: "welcome", text: "Hey {user.name}!", channelId: "127", timing: "join" },
            revision: 4,
        },
    ])
})

test("A name that cannot be filled in is refused before anything is sent", async () => {
    const page = setup({ dm: following(own, {}, null) }, [own])
    page.write("Welcome by direct message", "Come to {channel.id}")
    await page.save("Welcome by direct message")
    assert.deepEqual(page.calls, [])
    assert.match(
        page.form("Welcome by direct message").getByRole("alert").textContent!,
        /\{channel\.id\} cannot be filled in here.*\{user\.name\}/,
    )
})

test("A greeting with an embed is saved, set up and turned on from one save, each step after the one before", async () => {
    const taken: Saved = { ...own, content: { content: "Used by a schedule" } }
    const page = setup({}, [taken])
    page.flip("Welcome in a channel")
    const form = page.form("Welcome in a channel")
    fireEvent.click(form.getByRole("button", { name: /embed/i }))
    fireEvent.change(form.getByLabelText("Embed title"), { target: { value: "Start here" } })
    page.write("Welcome in a channel", "Hello")
    await page.save("Welcome in a channel")
    const operations = () => page.calls.map(({ family, operation }) => [family, operation.type, operation.name])
    // The text gets a name of its own, since another saved message already has the first one
    assert.deepEqual(operations(), [
        ["publishing", "draft-create", "welcome-2"],
        ["greetings", "configure", undefined],
    ])
    const saved = page.calls[0]!.operation.content as PublishingContent
    assert.equal(saved.content, "Hello")
    assert.equal(saved.embed?.title, "Start here")
    assert.deepEqual(
        { ...page.calls[1]!.operation },
        {
            type: "configure",
            route: "welcome",
            templateName: "welcome-2",
            expectedTemplateRevision: 1,
            channelId: "127",
            timing: "join",
        },
    )
    // It is turned on only once the bot has set it up, and on top of that change
    const set = following({ ...own, name: "welcome-2", revision: 1, content: saved })
    await page.bot({ welcome: set })
    assert.deepEqual(page.calls[2], {
        family: "greetings",
        operation: { type: "module", route: "welcome", enabled: true },
        revision: 5,
    })
    await page.bot({ welcome: { ...set, enabled: true } })
    assert.ok(form.getByText("Settings saved"))
})

test("A refused step stops the ones after it, and trying again does not save the text twice", async () => {
    const page = setup({}, [])
    page.flip("Welcome in a channel")
    const form = page.form("Welcome in a channel")
    fireEvent.click(form.getByRole("button", { name: /embed/i }))
    fireEvent.change(form.getByLabelText("Embed title"), { target: { value: "Start here" } })
    await page.save("Welcome in a channel")
    await page.bot({}, "NeonFlux may not write in that channel")
    assert.match(form.getByRole("alert").textContent!, /may not write in that channel/)
    assert.equal(page.calls.length, 2)
    await page.save("Welcome in a channel")
    assert.deepEqual(
        page.calls.map(({ operation }) => operation.type),
        ["draft-create", "configure", "configure"],
    )
})

test("Turning a greeting off while its text changes stops it first, and it stays off", async () => {
    const page = setup({ welcome: following(own, { enabled: true }) }, [own])
    page.write("Welcome in a channel", "A better text")
    page.flip("Welcome in a channel")
    await page.save("Welcome in a channel")
    assert.deepEqual(
        page.calls.map(({ operation }) => operation),
        [{ type: "module", route: "welcome", enabled: false }],
    )
    await page.bot({ welcome: following(own) })
    assert.deepEqual(
        page.calls.slice(1).map(({ operation }) => [operation.type, operation.name ?? operation.templateName]),
        [
            ["draft-set", "welcome"],
            ["configure", "welcome"],
        ],
    )
})

test("A greeting after the verification says why nobody gets it while nobody can verify", () => {
    const waiting = { welcome: following(own, { enabled: true, timing: "verified" }) }
    const notice = (page: ReturnType<typeof setup>) =>
        page.form("Welcome in a channel").queryByText(/nobody gets this greeting/) !== null
    assert.equal(notice(setup(waiting, [own], undefined, { on: false, posted: true })), true)
    cleanup()
    assert.equal(notice(setup(waiting, [own], undefined, { on: true, posted: false })), true)
    cleanup()
    assert.equal(notice(setup(waiting, [own])), false)
    cleanup()
    const joining = { welcome: following(own, { enabled: true }) }
    assert.equal(notice(setup(joining, [own], undefined, { on: false, posted: false })), false)
})

test("The switch of a greeting that is set up saves at once, and waits for the button beside other changes", async () => {
    const page = setup({ welcome: following(own) }, [own], undefined, undefined, true)
    await act(async () => page.flip("Welcome in a channel"))
    assert.deepEqual(
        page.calls.map(({ operation }) => operation),
        [{ type: "module", route: "welcome", enabled: true }],
    )
    cleanup()
    const edited = setup({ welcome: following(own) }, [own], undefined, undefined, true)
    edited.write("Welcome in a channel", "A better text")
    await act(async () => edited.flip("Welcome in a channel"))
    assert.equal(edited.calls.length, 0)
})
