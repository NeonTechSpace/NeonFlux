import { JSDOM } from "jsdom"
import { createElement } from "react"
import type { ComponentType, ReactNode } from "react"
import { afterEach } from "node:test"
import type {
    DashboardConfigurationDataMap,
    DashboardConfigurationFamily,
    DashboardConfigurationJob,
    DashboardConfigurationOperationMap,
} from "@neonflux/backend/dashboard-contracts"
import type { ConfigSectionProps } from "../src/configuration-form.tsx"
import { SaveBar, SaveBarProvider } from "../src/save-bar.tsx"

// Renders one section with a bot that applies each change only when the test says so
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
export const { render, fireEvent, cleanup, act, within } = await import("@testing-library/react")
afterEach(cleanup)
export const catalog = {
    serverId: "2",
    roles: [
        { id: "55", name: "🌿 Support", position: 1 },
        { id: "56", name: "Regular", position: 2 },
    ],
    channels: [
        { id: "123", name: "🌿 Welcome", type: 0 },
        { id: "456", name: "⭐ Calendar", type: 0 },
        { id: "321", name: "💡 Ideas", type: 15 },
        { id: "654", name: "📷 Gallery", type: 16 },
        { id: "987", name: "📣 News", type: 5 },
    ],
}
const templates = [
    {
        kind: "template" as const,
        name: "welcome",
        revision: 9,
        content: { content: "Hello" },
        canonicalContent: { content: "Hello" },
        createdAt: 1,
        updatedAt: 2,
    },
]
/** A section whose changes the bot applies only when the test says so, and which then shows the settings the test gives it */
export function setup<F extends DashboardConfigurationFamily>(
    Component: ComponentType<ConfigSectionProps<F>>,
    family: F,
    data: DashboardConfigurationDataMap[F],
    more: Partial<ConfigSectionProps<F>> & { catalog?: typeof catalog } = {},
    /** With the bar of the page, which saves changes and lists them, instead of a button in every form */
    bar = false,
) {
    const calls: Array<{
        operation: DashboardConfigurationOperationMap[F]
        revision: number
        base: Record<string, unknown> | undefined
    }> = []
    let jobs: DashboardConfigurationJob[] = [],
        revision = 7,
        current = data
    const framed = (content: ReactNode) =>
        bar
            ? createElement(
                  SaveBarProvider,
                  null,
                  content,
                  createElement(SaveBar, {
                      section: "general",
                      drafts: [],
                      openDraft: () => {},
                      discardAll: () => {},
                  }),
              )
            : content
    const element = (extra: Partial<ConfigSectionProps<F>> = {}) =>
        createElement(Component, {
            remote: { family, serverId: "2", configRevision: revision, jobs, data: current },
            connected: true,
            catalog,
            defaultOwnerId: "99",
            templates,
            queue: async (
                operation: DashboardConfigurationOperationMap[F],
                expected: number,
                _id: string,
                base?: Record<string, unknown>,
            ) => {
                calls.push({ operation, revision: expected, base })
                const jobId = `job${calls.length}`
                jobs = [{ id: jobId, state: "queued" } as DashboardConfigurationJob, ...jobs]
                return { queued: true, conflict: false, revision: expected, jobId }
            },
            ...more,
            ...extra,
        } as unknown as ConfigSectionProps<F>)
    const ui = render(framed(element()))
    return {
        ui,
        calls,
        element,
        show: (next: DashboardConfigurationDataMap[F], extra?: Partial<ConfigSectionProps<F>>) =>
            act(async () => {
                current = next
                revision++
                ui.rerender(framed(element(extra)))
            }),
        /** The bot finishes the latest change, and the page then holds the settings that follow from it */
        settle: (next: DashboardConfigurationDataMap[F], state: "applied" | "failed" = "applied", error?: string) =>
            act(async () => {
                jobs = jobs.map((job, index) =>
                    index ? job : ({ ...job, state, ...(error ? { error } : {}) } as DashboardConfigurationJob),
                )
                current = next
                revision++
                ui.rerender(framed(element()))
            }),
    }
}
type Ui = ReturnType<typeof render>
export type Scope = ReturnType<typeof within>
export const section = (ui: Ui, name: string | RegExp) => within(ui.getByRole("region", { name, hidden: true }))
export async function submit(form: Scope) {
    await act(async () => {
        fireEvent.submit(
            form
                .getAllByRole("button", { hidden: true })
                .find((button: HTMLElement) => button.getAttribute("type") === "submit")!
                .closest("form")!,
        )
    })
}
export const type = (form: Scope, label: string | RegExp, value: string) =>
    fireEvent.change(form.getByLabelText(label), { target: { value } })
export const choose = (form: Scope, group: string, name: string | RegExp) =>
    fireEvent.click(
        within(form.getByRole("group", { name: group, hidden: true })).getByRole("radio", { name, hidden: true }),
    )
export function pick(form: Scope, name: string, query: string) {
    const input = form.getByRole("combobox", { name, hidden: true })
    fireEvent.change(input, { target: { value: query } })
    fireEvent.keyDown(input, { key: "Enter" })
}
/** Items mount their forms once opened, and what they hold can fold again */
export async function openAll(ui: Ui) {
    for (let round = 0; round < 2; round++)
        for (const details of ui.container.querySelectorAll("details:not([open])"))
            await act(async () => {
                ;(details as HTMLDetailsElement).open = true
                fireEvent(details, new window.Event("toggle"))
            })
}
