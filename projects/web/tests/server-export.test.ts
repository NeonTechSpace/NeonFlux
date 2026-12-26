import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { StrictMode, createElement } from "react"
import { getFunctionName } from "convex/server"
import type { ConvexReactClient } from "convex/react"
import type { ServerExportFile, ServerExportPage } from "@neonflux/contracts/server-export"
import type {
    DashboardExportPage,
    DashboardExportStart,
    DashboardPrivateAccess,
} from "@neonflux/backend/dashboard-contracts"
import { ServerExportSection } from "../src/server-export.tsx"
import { SignInCoverContext } from "../src/sign-in-cover.ts"
import { auditFeatures } from "../src/audit-log.tsx"
import { navigation } from "../src/dashboard-sections.tsx"

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000" })
for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
}))
    Object.defineProperty(globalThis, name, { value, configurable: true })
const { render, fireEvent, cleanup, act } = await import("@testing-library/react")
afterEach(cleanup)

// A live client whose access check the test publishes, with export starts and pages the test answers
function liveClient(
    start: (resume: boolean) => DashboardExportStart,
    page: (cursor: string | null) => DashboardExportPage,
) {
    let access: DashboardPrivateAccess = { serverId: "2", roleConfigured: false, check: null }
    const listeners = new Set<() => void>(),
        starts: boolean[] = [],
        cursors: Array<string | null> = []
    const client = {
        watchQuery: () => ({
            localQueryResult: () => access,
            onUpdate: (listener: () => void) => {
                listeners.add(listener)
                return () => listeners.delete(listener)
            },
        }),
        mutation: async (ref: unknown, args: { resume?: boolean }) => {
            assert.equal(getFunctionName(ref as never), "serverExport:start")
            starts.push(args.resume === true)
            return start(args.resume === true)
        },
        query: async (ref: unknown, args: { cursor: string | null }) => {
            assert.equal(getFunctionName(ref as never), "serverExport:page")
            cursors.push(args.cursor)
            return page(args.cursor)
        },
    } as unknown as ConvexReactClient
    return {
        client,
        starts,
        cursors,
        publish: async (check: DashboardPrivateAccess["check"]) => {
            access = { ...access, check }
            await act(async () => {
                listeners.forEach((listener) => listener())
            })
        },
    }
}

test("The owner exports after the live check, the export continues after a new check when the first one ends, and the file holds every page", async () => {
    const blobs: Blob[] = []
    Object.assign(URL, {
        createObjectURL: (blob: Blob) => {
            blobs.push(blob)
            return "blob:synthetic-export"
        },
        revokeObjectURL: () => {},
    })
    let passed = false,
        expired = true
    const pages: Record<string, ServerExportPage> = {
        start: {
            section: "settings",
            family: "moderation",
            data: { settings: { appealsEnabled: true }, watchlist: [{ userId: "1" }] },
            cursor: "a",
        },
        a: { section: "settings", family: "moderation", data: { watchlist: [{ userId: "2" }] }, cursor: "b" },
        b: { section: "levels", levels: [{ userId: "21", xp: 400, level: 2 }], cursor: null },
    }
    const live = liveClient(
        () => ({ status: passed ? "ok" : "checking" }),
        (cursor) => {
            // The owner's check ends once, before the second page
            if (cursor === "a" && expired) {
                expired = false
                passed = false
                return { status: "expired" }
            }
            return { status: "ok", page: pages[cursor ?? "start"]! }
        },
    )
    const ui = render(
        createElement(ServerExportSection, { client: live.client, sessionToken: "synthetic-session", serverId: "2" }),
    )
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Collect my data" }))
    })
    assert.equal(ui.getByRole("status").textContent, "Checking with NeonFlux that you own this server…")
    passed = true
    await live.publish({ state: "passed", requestedAt: 1, checkedAt: 2, validUntil: 120002 })
    assert.match(ui.getByRole("status").textContent!, /Checking with NeonFlux/)
    passed = true
    await live.publish({ state: "passed", requestedAt: 3, checkedAt: 4, validUntil: 120004 })
    await act(async () => {})
    assert.deepEqual(live.starts, [false, false, true, true])
    assert.deepEqual(live.cursors, [null, "a", "a", "b"])
    const link = ui.getByRole("link", { name: "Save neonflux-server-export-2.json" })
    assert.equal(link.getAttribute("download"), "neonflux-server-export-2.json")
    assert.match(ui.getByRole("status").textContent!, /ready with 1 record\b/)
    const file = JSON.parse(await blobs[0]!.text()) as ServerExportFile
    assert.deepEqual(
        [file.format, file.version, file.serverId, file.part, file.lastPart],
        ["neonflux-server-export", 2, "2", 1, true],
    )
    assert.deepEqual(file.settings.moderation, {
        settings: { appealsEnabled: true },
        watchlist: [{ userId: "1" }, { userId: "2" }],
    })
    assert.deepEqual(file.levels, [{ userId: "21", xp: 400, level: 2 }])
    assert.ok(auditFeatures["export"])
    assert.ok(navigation.some(([group, items]) => group === "Run" && items.some(([id]) => id === "export")))
})

test("A finished file is gone after the sign-in cover, and is collected again only by a new start", async () => {
    const revoked: string[] = []
    Object.assign(URL, {
        createObjectURL: () => "blob:synthetic-export",
        revokeObjectURL: (url: string) => revoked.push(url),
    })
    const live = liveClient(
        () => ({ status: "ok" }),
        () => ({ status: "ok", page: { section: "levels", levels: [], cursor: null } }),
    )
    const page = (covered: boolean) =>
        createElement(
            SignInCoverContext,
            { value: covered },
            createElement(ServerExportSection, {
                client: live.client,
                sessionToken: "synthetic-session",
                serverId: "2",
            }),
        )
    const ui = render(page(false))
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Collect my data" }))
    })
    assert.ok(ui.getByRole("link", { name: /^Save neonflux-server-export/ }))
    for (const covered of [true, false]) {
        ui.rerender(page(covered))
        assert.equal(ui.queryByRole("link", { name: /^Save/ }) === null, true)
    }
    assert.deepEqual(revoked, ["blob:synthetic-export"])
    assert.equal(live.starts.length, 1)
})

test("Someone other than the owner is told that only the owner can export, and nothing is read", async () => {
    const live = liveClient(
        () => ({ status: "refused" }),
        () => {
            throw new Error("No page is read without the owner")
        },
    )
    const ui = render(
        createElement(ServerExportSection, { client: live.client, sessionToken: "synthetic-session", serverId: "2" }),
    )
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Collect my data" }))
    })
    assert.equal(ui.getByRole("alert").textContent, "Only the server owner can download this server's data")
    assert.deepEqual(live.cursors, [])
})

test("Opening the page reads nothing before the owner asks", async () => {
    const live = liveClient(
        () => ({ status: "ok" }),
        () => {
            throw new Error("Unexpected data read")
        },
    )
    render(
        createElement(ServerExportSection, { client: live.client, sessionToken: "synthetic-session", serverId: "2" }),
    )
    // Not even a check that has just passed starts it
    await live.publish({ state: "passed", requestedAt: 1, checkedAt: 2, validUntil: 120002 })
    assert.deepEqual(live.starts, [])
    assert.deepEqual(live.cursors, [])
})

test("The export reads its pages under StrictMode, which mounts the section twice in development", async () => {
    Object.assign(URL, { createObjectURL: () => "blob:synthetic-export", revokeObjectURL: () => {} })
    const live = liveClient(
        () => ({ status: "ok" }),
        () => ({
            status: "ok",
            page: { section: "levels", levels: [{ userId: "21", xp: 400, level: 2 }], cursor: null },
        }),
    )
    const ui = render(
        createElement(
            StrictMode,
            null,
            createElement(ServerExportSection, {
                client: live.client,
                sessionToken: "synthetic-session",
                serverId: "2",
            }),
        ),
    )
    await act(async () => {
        fireEvent.click(ui.getByRole("button", { name: "Collect my data" }))
    })
    await act(async () => {})
    assert.deepEqual(live.cursors, [null])
    assert.match(ui.getByRole("status").textContent!, /ready with 1 record\b/)
})

test("The export page prints the DM command, with the server selector only when the bot serves several", () => {
    for (const multi of [false, true]) {
        const live = liveClient(
            () => ({ status: "ok" }),
            () => ({ status: "expired" }),
        )
        const ui = render(
            createElement(ServerExportSection, {
                client: live.client,
                sessionToken: "synthetic-session",
                serverId: "2",
                multi,
            }),
        )
        assert.deepEqual(
            [...ui.container.querySelectorAll("code")].map((code) => code.textContent),
            [multi ? "!export --server 2" : "!export"],
        )
        cleanup()
    }
})
