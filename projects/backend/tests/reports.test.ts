import assert from "node:assert/strict"
import type { TestContext } from "node:test"
import type { ModerationManageOperation } from "@neonflux/contracts/moderation"
import { REPORT_KEPT_DAYS, type ReportSubmitRequest } from "@neonflux/contracts/reports"
import { cleanupReports } from "../convex/reports.ts"
import { retentionPass } from "../convex/retentionStore.ts"
import { readSetupSections } from "../convex/setupCheck.ts"
import { convexBackend } from "./convex-backend.ts"
import { botCall } from "./bot-service.ts"
import { scopedTest } from "./test-env.ts"

const secret = "synthetic-reports-secret-not-a-credential-0000",
    minute = 60000,
    day = 86400000
const test = scopedTest({ env: { NEONFLUX_SERVER_ID: "1", NEONFLUX_BOT_API_SECRET: secret } })
const modules = {
    "../convex/schema.ts": () => import("../convex/schema.ts"),
    "../convex/botService.ts": () => import("../convex/botService.ts"),
    "../convex/reports.ts": () => import("../convex/reports.ts"),
    "../convex/moderation.ts": () => import("../convex/moderation.ts"),
    "../convex/memberData.ts": () => import("../convex/memberData.ts"),
    "../convex/_generated/api.js": () => import("../convex/_generated/api.js"),
    "../convex/_generated/server.js": () => import("../convex/_generated/server.js"),
}
const owner = {
    originServerId: "1",
    userId: "10",
    roleIds: [] as string[],
    isOwner: true,
    isAdministrator: false,
    nativePermissionAuthorized: true,
}
const staff = { ...owner, userId: "11", roleIds: ["40"], isOwner: false },
    outsider = { ...owner, userId: "12", isOwner: false }
async function read(response: Response): Promise<any> {
    assert.equal(response.status, 200, JSON.stringify(await response.clone().json()))
    return response.json()
}
async function fixture(t: TestContext, settings: Record<string, unknown> = {}) {
    let now = 1700000000000,
        sequence = 1000
    t.mock.method(Date, "now", () => now)
    const db = convexBackend(modules)
    const source = () => ({ serverId: "1", messageId: String(++sequence), createdAt: now })
    const http = (path: string, body: unknown, auth = true) => botCall(db, path, body, auth ? {} : { secret: null })
    const moderate = (operation: ModerationManageOperation, actor = owner) =>
        http("/moderation/manage", { ...source(), actor, operation })
    await read(
        await moderate({
            type: "settings",
            patch: {
                manualModerationEnabled: true,
                reportChannelId: "50",
                staffRoleIds: { moderation: ["40"] },
                ...settings,
            },
        }),
    )
    const submit = async (
        reporterId: string,
        messageId = "900",
        message: Partial<ReportSubmitRequest["message"]> = {},
        fields: Partial<ReportSubmitRequest> = {},
    ) =>
        read(
            await http("/reports/submit", {
                originServerId: "1",
                ...source(),
                reporter: { userId: reporterId, timeoutUntil: null },
                reason: `Reason of ${reporterId}`,
                message: {
                    messageId,
                    channelId: "30",
                    authorId: "20",
                    author: "member",
                    authorRoleIds: [],
                    authorProtected: false,
                    content: "Something rude",
                    attachments: 0,
                    ...message,
                },
                ...fields,
            }),
        )
    const manage = (operation: Record<string, unknown>) =>
        http("/reports/manage", { originServerId: "1", serverId: "1", operation })
    const query = (operation: Record<string, unknown>) => http("/reports/query", { serverId: "1", operation })
    /** A moderation action that a card's reaction runs, as the bot reserves it */
    const action = async (action: Record<string, unknown>, actor = staff) =>
        read(
            await moderate(
                {
                    type: "action",
                    action,
                    context: {
                        originServerId: "1",
                        botId: "999",
                        botActionAuthorized: true,
                        actorCanManageTarget: true,
                        botCanManageTarget: true,
                        targetProtected: false,
                        currentTimeoutUntil: null,
                    },
                } as never,
                actor,
            ),
        )
    return {
        db,
        http,
        moderate,
        submit,
        manage,
        query,
        action,
        advance: (ms: number) => void (now += ms),
        now: () => now,
    }
}

test("Report routes need the service key and their own server", async (t) => {
    const f = await fixture(t)
    for (const route of ["submit", "query", "manage"]) {
        assert.equal((await f.http(`/reports/${route}`, {}, false)).status, 401)
        assert.equal((await f.http(`/reports/${route}`, { serverId: "2" })).status, 403)
        assert.equal((await f.http(`/reports/${route}`, { serverId: "1" })).status, 400)
    }
})

test("Reports of one message join its first one, each member counts once, and the card is remembered", async (t) => {
    const f = await fixture(t)
    const first = await f.submit("21")
    assert.equal(first.type, "recorded")
    assert.deepEqual(
        [
            first.report.reportNo,
            first.report.count,
            first.report.cardChannelId,
            first.report.cardId,
            first.report.cases,
        ],
        [1, 1, "50", null, 0],
    )
    assert.deepEqual(first.report.reporters, [{ reporterId: "21", reason: "Reason of 21", createdAt: f.now() }])
    assert.deepEqual(await f.submit("21"), { type: "refused", reason: "repeated" })
    await read(await f.manage({ type: "card", reportNo: 1, card: { channelId: "50", messageId: "700" } }))
    for (let n = 22; n <= 27; n++) {
        f.advance(1000)
        await f.submit(String(n))
    }
    const card = (await read(await f.query({ type: "card", cardId: "700" }))).report
    assert.equal(card.count, 7)
    // The newest five are listed, and the count names the rest
    assert.deepEqual(
        card.reporters.map((entry: { reporterId: string }) => entry.reporterId),
        ["27", "26", "25", "24", "23"],
    )
    assert.equal((await f.submit("21", "901")).report.reportNo, 2)
    assert.deepEqual(await read(await f.query({ type: "card", cardId: "701" })), { type: "card", report: null })
})

test("A report without a card waits, turns the section to needs setup, and leaves with its card", async (t) => {
    const f = await fixture(t)
    const state = async () =>
        (await f.db.run((ctx) => readSetupSections(ctx, "1"))).find((section) => section.id === "reports")?.state
    const waiting = async () =>
        (await read(await f.query({ type: "waiting" }))).reports.map((report: { reportNo: number }) => report.reportNo)
    assert.equal(await state(), "on")
    for (let n = 0; n < 12; n++)
        await f.submit("21", String(900 + n), {}, { reporter: { userId: String(100 + n), timeoutUntil: null } })
    // Oldest first and in pages, with who reported, for a card that is posted later
    assert.deepEqual(await waiting(), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    assert.equal((await read(await f.query({ type: "waiting" }))).reports[0].reporters.length, 1)
    assert.equal(await state(), "setup")
    const card = (reportNo: number, value: unknown) => f.manage({ type: "card", reportNo, card: value })
    for (let n = 1; n <= 12; n++) await read(await card(n, { channelId: "51", messageId: String(700 + n) }))
    assert.deepEqual([await waiting(), await state()], [[], "on"])
    const shown = (await read(await f.query({ type: "card", cardId: "701" }))).report
    assert.deepEqual([shown.reportNo, shown.cardChannelId], [1, "51"])
    // A card that names no longer everyone who reported is given up
    await read(await card(1, null))
    assert.deepEqual([await waiting(), await state()], [[1], "setup"])
    assert.equal((await read(await f.query({ type: "card", cardId: "701" }))).report, null)
    await read(await f.moderate({ type: "settings", patch: { reportChannelId: null } }))
    assert.equal(await state(), "off")
})

test("Reports stop at the hourly limit, for blocked members, about staff and oneself, and while off", async (t) => {
    const f = await fixture(t, { reportHourlyLimit: 2 })
    await f.submit("21", "900")
    f.advance(30 * minute)
    await f.submit("21", "901")
    // The answer names when the first report of the hour stops counting
    assert.deepEqual(await f.submit("21", "902"), {
        type: "refused",
        reason: "limit",
        limit: 2,
        nextAt: f.now() + 30 * minute,
    })
    // Another member is not held back, and the first report leaves the hour
    assert.equal((await f.submit("22", "902")).type, "recorded")
    f.advance(31 * minute)
    assert.equal((await f.submit("21", "902")).type, "recorded")
    assert.deepEqual(await f.submit("20", "903"), { type: "refused", reason: "self" })
    assert.deepEqual(await f.submit("23", "903", { authorProtected: true }), { type: "refused", reason: "staff" })
    // A staff role without a Fluxer permission, as bot-only rights use, protects as well
    assert.deepEqual(await f.submit("23", "903", { authorRoleIds: ["40"] }), { type: "refused", reason: "staff" })
    const later = new Date(f.now() + day).toISOString()
    assert.deepEqual(await f.submit("23", "903", {}, { reporter: { userId: "23", timeoutUntil: later } }), {
        type: "refused",
        reason: "unavailable",
    })
    await read(await f.manage({ type: "block", userId: "23", actor: staff }))
    assert.deepEqual(await f.submit("23", "903"), { type: "refused", reason: "blocked" })
    await read(await f.moderate({ type: "settings", patch: { reportChannelId: null } }))
    assert.deepEqual(await f.submit("24", "903"), { type: "refused", reason: "off" })
    assert.deepEqual(await read(await f.query({ type: "channel" })), {
        type: "channel",
        channelId: null,
        waiting: true,
    })
})

test("Reports go on at DEFCON 2 and stop at DEFCON 1, where turning them off still works", async (t) => {
    const f = await fixture(t)
    await read(await f.moderate({ type: "settings", patch: { defcon: 2 } }))
    assert.equal((await f.submit("21")).type, "recorded")
    await read(await f.moderate({ type: "settings", patch: { defcon: 1 } }))
    assert.deepEqual(await f.submit("22"), { type: "refused", reason: "unavailable" })
    assert.equal((await f.moderate({ type: "settings", patch: { reportHourlyLimit: 3 } })).status, 403)
    await read(await f.moderate({ type: "settings", patch: { reportChannelId: null } }))
})

test("Only moderation staff handle reports and block members, and a case must match its report", async (t) => {
    const f = await fixture(t)
    await f.submit("21")
    for (const operation of [
        { type: "handled", reportNo: 1, actor: outsider },
        { type: "block", userId: "21", actor: outsider },
        // The staff role alone does not count without the permission the bot read
        { type: "handled", reportNo: 1, actor: { ...staff, nativePermissionAuthorized: false } },
    ])
        assert.equal((await f.manage(operation)).status, 403)
    for (const type of ["status", "blocks"]) assert.equal((await f.query({ type, actor: outsider })).status, 403)
    assert.deepEqual(await read(await f.query({ type: "status", actor: staff })), {
        type: "status",
        channelId: "50",
        hourlyLimit: 15,
        open: 1,
        waiting: 1,
        blocked: 0,
    })
    const elsewhere = await f.action({ type: "delete", channelId: "31", messageIds: ["900"], reason: "Synthetic" })
    const removal = await f.action({ type: "delete", channelId: "30", messageIds: ["900"], reason: "Synthetic" })
    const acted = (caseNo: number, actor = staff) => f.manage({ type: "acted", reportNo: 1, caseNo, actor })
    assert.equal((await acted(elsewhere.case.caseNo)).status, 409)
    assert.equal((await acted(removal.case.caseNo, owner)).status, 409)
    const done = (await read(await acted(removal.case.caseNo))).report
    assert.deepEqual([done.deleteCaseNo, done.handledBy], [removal.case.caseNo, "11"])
    const timeout = await f.action(
        { type: "timeout", targetId: "20", durationSeconds: 3600, reason: "Synthetic" },
        owner,
    )
    const both = (await read(await acted(timeout.case.caseNo, owner))).report
    // Whoever handled it first stays named, and the author's cases count their new one
    assert.deepEqual([both.timeoutCaseNo, both.handledBy, both.cases], [timeout.case.caseNo, "11", 1])
    assert.equal((await read(await f.query({ type: "status", actor: staff }))).open, 0)
    assert.deepEqual(await read(await f.manage({ type: "handled", reportNo: 99, actor: staff })), {
        type: "report",
        report: null,
    })
})

test("Blocks answer whether they changed anything, page, and reach the audit log", async (t) => {
    const f = await fixture(t)
    const block = async (type: string, userId: string) => read(await f.manage({ type, userId, actor: staff }))
    assert.equal((await block("block", "21")).changed, true)
    assert.equal((await block("block", "21")).changed, false)
    assert.equal((await block("unblock", "21")).changed, true)
    assert.equal((await block("unblock", "21")).changed, false)
    for (let n = 100; n < 112; n++) await block("block", String(n))
    const first = await read(await f.query({ type: "blocks", actor: staff }))
    assert.equal(first.userIds.length, 10)
    const rest = await read(await f.query({ type: "blocks", actor: staff, afterUserId: first.nextAfterUserId }))
    assert.deepEqual(rest, { type: "blocks", userIds: ["110", "111"] })
    const entries = await f.db.run((ctx) => ctx.db.query("auditLogEntries").collect())
    assert(
        entries.some(
            (entry) => entry.setting === "reports" && entry.summary === "Blocked member 21 from reporting messages",
        ),
    )
    assert(!entries.some((entry) => JSON.stringify(entry).includes("Reason of")))
})

test("A report expires 30 days after its last one, and an expired card answers nothing", async (t) => {
    const f = await fixture(t)
    await f.submit("21")
    await read(await f.manage({ type: "card", reportNo: 1, card: { channelId: "50", messageId: "700" } }))
    f.advance((REPORT_KEPT_DAYS - 1) * day)
    await f.submit("22")
    f.advance(2 * day)
    const rows = () =>
        f.db.run(async (ctx) => [
            (await ctx.db.query("messageReports").collect()).length,
            (await ctx.db.query("reportEntries").collect()).length,
        ])
    await f.db.run((ctx) => retentionPass(ctx, cleanupReports, Date.now()))
    // The first member's words are gone, and the report stays for the second's
    assert.deepEqual(await rows(), [1, 1])
    assert.equal((await read(await f.query({ type: "card", cardId: "700" }))).report.count, 2)
    f.advance(REPORT_KEPT_DAYS * day)
    assert.equal((await read(await f.query({ type: "card", cardId: "700" }))).report, null)
    // A report of the same message before the cleanup starts a new one
    assert.deepEqual([(await f.submit("23")).report.reportNo, (await f.submit("24")).report.count], [2, 2])
    await f.db.run((ctx) => retentionPass(ctx, cleanupReports, Date.now()))
    assert.deepEqual(await rows(), [1, 2])
})

test("Members see and delete the reports they sent, and an author never learns who reported them", async (t) => {
    const f = await fixture(t)
    await f.submit("21")
    await f.submit("22")
    const list = (userId: string) => f.http("/service/member-data/export", { userId, serverId: "1", cursor: null })
    const shown = JSON.stringify(await read(await list("21")))
    assert(shown.includes("Reason of 21") && !shown.includes("Reason of 22"))
    const authored = JSON.stringify(await read(await list("20")))
    assert(authored.includes("Something rude"))
    assert(!authored.includes("Reason of") && !authored.includes('"21"') && !authored.includes('"22"'))
})

test("A new report of a message marked handled opens the report again and asks for a new card", async (t) => {
    const f = await fixture(t)
    await f.submit("21")
    await read(await f.manage({ type: "card", reportNo: 1, card: { channelId: "50", messageId: "700" } }))
    await read(await f.manage({ type: "handled", reportNo: 1, actor: staff }))
    f.advance(1000)
    const { report } = await f.submit("22")
    assert.deepEqual([report.reportNo, report.count, report.cardId, report.handledBy], [1, 2, null, undefined])
    assert.equal((await read(await f.query({ type: "waiting" }))).reports.length, 1)
    // The earlier card closes nothing any more
    assert.equal((await read(await f.query({ type: "card", cardId: "700" }))).report, null)
})
