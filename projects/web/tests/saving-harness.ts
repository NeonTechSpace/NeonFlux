import assert from "node:assert/strict"
import { afterEach } from "node:test"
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
import { act, catalog, cleanup, render } from "./play-harness.ts"

// The pages of a server over a backend that knows revisions and requests as the real one does, with a bot that works only when told to
await preloadForms()
afterEach(() => {
    cleanup()
    clearAllDrafts()
})
export type Data = Pick<
    DashboardConfigurationDataMap,
    | "feeds"
    | "tickets"
    | "suggestions"
    | "events"
    | "showcase"
    | "profile"
    | "lockdown"
    | "responses"
    | "rolepicker"
    | "sticky"
    | "moderation"
>
type Family = keyof Data
type Operation = DashboardConfigurationOperationMap[Family]
interface Job {
    id: string
    family: Family
    state: "queued" | "applied" | "failed" | "conflict"
    operation: Operation
    expected: number
    base?: Record<string, unknown> | undefined
    error?: string
}
const access = { allowRoleIds: [], blockRoleIds: [], allowUserIds: [], blockUserIds: [] }
const users = { userId: "1", serverId: "2" }
/** The families whose settings the backend merges when nothing a save touches changed since the revision it names */
const merging = new Set<Family>(["showcase", "profile"])
function merges(data: Data, { family, operation, base }: Pick<Job, "family" | "operation" | "base">) {
    if (!merging.has(family) || !base) return false
    const now = (data[family] as { settings: Record<string, unknown> }).settings
    return Object.keys(operation).every((key) => key === "type" || (key in base && now[key] === base[key]))
}
/** What the backend makes of a change the bot allows */
function apply(data: Data, family: Family, operation: Operation): Data {
    const { tickets, feeds, suggestions, events } = data,
        op = operation as { type: string } & Record<string, unknown>
    const { type: _, ...sent } = op
    if (family === "showcase" || family === "profile")
        return { ...data, [family]: { ...data[family], settings: { ...data[family].settings, ...sent } } }
    if (family === "lockdown")
        return { ...data, lockdown: { ...data.lockdown, settings: { ...data.lockdown.settings, ...sent } } }
    if (family === "moderation") {
        const { settings } = data.moderation
        return { ...data, moderation: { ...data.moderation, settings: { ...settings, ...(op.patch as object) } } }
    }
    if (family === "sticky")
        return {
            ...data,
            sticky: {
                stickies: data.sticky.stickies.map((row) =>
                    row.channelId === op.channelId ? { ...row, ...sent, revision: row.revision + 1 } : row,
                ),
            },
        }
    if (family === "rolepicker") {
        const { settings } = data.rolepicker,
            menus = settings.menus.map((menu) => (menu.name === op.name ? { ...menu, ...sent } : menu))
        return { ...data, rolepicker: { ...data.rolepicker, settings: { ...settings, menus } } }
    }
    if (family === "events" && "expectedRevision" in op && !("eventNo" in op)) {
        const { settings } = events
        assert.equal(op.expectedRevision, settings.revision, "the save names the settings it was built on")
        const field = op.type === "settings" ? "enabled" : String(op.type)
        return {
            ...data,
            events: { ...events, settings: { ...settings, [field]: op.enabled, revision: settings.revision + 1 } },
        }
    }
    if (family === "responses") {
        const { type, name, definition } = op.operation as {
            type: string
            name?: string
            definition?: Data["responses"]["definitions"][number]
        }
        const definitions = data.responses.definitions.map((row) =>
            type === "definition-update"
                ? row.name === definition!.name
                    ? { ...row, ...definition }
                    : row
                : row.name === name
                  ? { ...row, enabled: type === "enable" }
                  : row,
        )
        return { ...data, responses: { ...data.responses, definitions } }
    }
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
            return family === "tickets"
                ? { ...data, tickets: { ...tickets, settings: { ...tickets.settings, ...sent } } }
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
export function server(first: SectionId, start: Partial<Data> = {}) {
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
        showcase: {
            settings: { enabled: false, channelId: null, maxPerMember: null, intervalMinutes: null },
            access,
        } as unknown as Data["showcase"],
        profile: { settings: { enabled: false, cooldownSeconds: null }, access } as unknown as Data["profile"],
        lockdown: { settings: { exemptChannelIds: [] }, lockdown: null } as unknown as Data["lockdown"],
        responses: {
            settings: { customEnabled: true, autoEnabled: true },
            definitions: [
                {
                    name: "hello",
                    kind: "custom",
                    reply: { type: "text", text: "Hi" },
                    enabled: true,
                    channelIds: [],
                    roleIds: [],
                    cooldownSeconds: 5,
                    priority: 0,
                    createdAt: 1,
                    updatedAt: 1,
                },
            ],
        } as unknown as Data["responses"],
        rolepicker: {
            settings: { enabled: true, menus: [{ name: "games", title: "Games", mode: "multi", roleIds: ["55"] }] },
            access,
        } as unknown as Data["rolepicker"],
        sticky: {
            stickies: [
                { channelId: "123", content: "Read the rules", intervalSeconds: 30, revision: 1, updatedAt: 1 },
                { channelId: "456", content: "Be kind", intervalSeconds: 30, revision: 1, updatedAt: 1 },
            ],
        } as unknown as Data["sticky"],
        moderation: {
            settings: {
                manualModerationEnabled: true,
                appealsEnabled: true,
                staffRoleIds: { moderation: [], cases: [], automod: [], security: [], appeals: [] },
                automodEnabled: false,
                automodMode: "dry-run",
                securityEnabled: false,
                securityMode: "dry-run",
                honeypotChannelIds: [],
                defcon: 3,
            },
            privateDataRoleId: null,
            rules: [],
            watchlist: [],
        } as unknown as Data["moderation"],
        ...start,
    }
    const revisions = Object.fromEntries(Object.keys(data).map((family) => [family, 4])) as Record<Family, number>,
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
    const connect = () =>
        ({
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
            action: async (
                _: unknown,
                args: {
                    family: Family
                    operation: Operation
                    expectedConfigRevision: number
                    expectedBase?: Record<string, unknown>
                },
            ) => {
                const { family, operation, expectedConfigRevision: expected, expectedBase: base } = args
                if (expected !== revisions[family] && !merges(data, { family, operation, base }))
                    return { queued: false, conflict: true, revision: revisions[family] }
                if (jobs.some((job) => job.family === family && job.state === "queued"))
                    throw new ConvexError({ status: 409, error: "A configuration change is still pending" })
                calls.push(operation)
                const job: Job = { id: `job${calls.length}`, family, state: "queued", operation, expected, base }
                jobs = [job, ...jobs]
                queueMicrotask(publish)
                return { queued: true, conflict: false, revision: expected, jobId: job.id }
            },
        }) as unknown as ConvexReactClient
    let client = connect(),
        page: SectionId = first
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
    let ui = render(element())
    return {
        get ui() {
            return ui
        },
        calls,
        data: () => data,
        open: (next: SectionId) =>
            act(async () => {
                page = next
                ui.rerender(element())
            }),
        /** The tab loads anew, which forgets everything but the stored drafts */
        reload: () => {
            cleanup()
            client = connect()
            ui = render(element())
        },
        /** The bot is done with the change that waits, or refuses it */
        bot: (error?: string) =>
            act(async () => {
                const job = jobs.findLast((value) => value.state === "queued")
                assert.ok(job, "a change waits for the bot")
                if (error) Object.assign(job, { state: "failed", error })
                else if (job.expected !== revisions[job.family] && !merges(data, job)) job.state = "conflict"
                else {
                    data = apply(data, job.family, job.operation)
                    revisions[job.family]++
                    job.state = "applied"
                }
                jobs = jobs.map((value) => ({ ...value }))
                publish()
            }),
        waits: () => jobs.some((job) => job.state === "queued"),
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
