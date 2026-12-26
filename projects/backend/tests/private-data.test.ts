import assert from "node:assert/strict"
import { readdirSync } from "node:fs"
import { api, internal } from "../convex/_generated/api.js"
import type { DashboardPrivateResult, DashboardPrivateView } from "../dashboard-contracts.js"
import { PRIVATE_ACCESS_MS, PRIVATE_CHECK_INTERVAL_MS, PRIVATE_CHECK_MS } from "../convex/privateData.ts"
import { defaultSettings } from "../convex/moderationDomain.ts"
import { convexBackend } from "./convex-backend.ts"
import { botCall } from "./bot-service.ts"
import { fluxerDiscovery, fluxerGuild, fluxerOAuthMe, scopedTest } from "./test-env.ts"

const keys = ["NEONFLUX_SERVER_MODE", "NEONFLUX_SERVER_ID", "NEONFLUX_BOT_API_SECRET", "FLUXER_CLIENT_ID"] as const
const start = Date.parse("2026-01-01T00:00:00Z")
let now = start
// The signed-in user 20 manages server 10 unless a test makes them an ordinary member. The owner is 99
let permissions = "32"
const test = scopedTest({
    clearEnv: keys,
    env: {
        NEONFLUX_SERVER_ID: "10",
        FLUXER_CLIENT_ID: "30",
        NEONFLUX_BOT_API_SECRET: "synthetic-private-data-secret-0000000000000000",
    },
    setup: (t) => {
        now = start
        permissions = "32"
        t.mock.method(Date, "now", () => now)
        t.mock.timers.enable({ apis: ["setTimeout"] })
        t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
            const url = String(input)
            if (url === "https://fluxer.com/.well-known/fluxer") return Response.json(fluxerDiscovery())
            if (url.endsWith("/v1/oauth2/@me"))
                return Response.json(fluxerOAuthMe({ clientId: "30", user: { id: "20", username: "Viewer" } }))
            if (url.endsWith("/v1/users/@me/guilds?limit=100"))
                return Response.json([fluxerGuild({ id: "10", name: "Synthetic server", owner_id: "99", permissions })])
            throw new Error("Unexpected synthetic provider request")
        })
    },
})

const modules = Object.fromEntries([
    ...readdirSync(new URL("../convex/", import.meta.url))
        .filter((name) => name.endsWith(".ts"))
        .map((name) => [`../convex/${name}`, () => import(`../convex/${name}`)]),
    ["../convex/_generated/api.js", () => import("../convex/_generated/api.js")],
    ["../convex/_generated/server.js", () => import("../convex/_generated/server.js")],
])
const owner = {
    originServerId: "10",
    userId: "99",
    roleIds: [],
    isOwner: true,
    isAdministrator: false,
    nativePermissionAuthorized: true,
}
const administrator = { ...owner, userId: "20", isOwner: false, isAdministrator: true }
const backend = () => convexBackend(modules)
type Backend = ReturnType<typeof backend>
async function fixture() {
    const t = backend()
    const session = await t.action(api.dashboard.admit, { accessToken: "synthetic-private-provider-token" })
    const args = { sessionToken: session.sessionToken, serverId: "10" }
    const view = (selected: DashboardPrivateView = { type: "cases" }): Promise<DashboardPrivateResult> =>
        t.mutation(api.privateData.view, { ...args, view: selected })
    const ready = async () =>
        ((await (await botCall(t, "/private-data/ready", { serverId: "10" })).json()) as { checks: unknown[] }).checks
    const record = async (answer: Record<string, unknown>) =>
        (await (
            await botCall(t, "/private-data/record", { serverId: "10", userId: "20", ...answer })
        ).json()) as unknown
    const audit = async () => (await t.query(api.auditLog.page, { ...args, cursor: null })).entries
    return { t, session, args, view, ready, record, audit }
}
const setRole = (t: Backend, roleId: string | undefined) =>
    t.run(async (ctx) => {
        const row = await ctx.db
            .query("moderationSettings")
            .withIndex("by_server", (q) => q.eq("serverId", "10"))
            .unique()
        if (row) await ctx.db.patch(row._id, { privateDataRoleId: roleId })
        else
            await ctx.db.insert("moderationSettings", {
                serverId: "10",
                config: defaultSettings(),
                nextCaseNo: 1,
                nextAppealNo: 1,
                ...(roleId ? { privateDataRoleId: roleId } : {}),
            })
    })
const member = (roleIds: string[]) => ({ originServerId: "10", isOwner: false, present: true, roleIds })

test("Only the server owner sets the private data role, from a command or the website, and both changes reach the audit log", async () => {
    const { t, args, audit } = await fixture()
    const manage = (actor: typeof owner, roleId: string | null, messageId: string) =>
        botCall(t, "/moderation/manage", {
            serverId: "10",
            messageId,
            createdAt: now,
            actor,
            operation: { type: "private-role", roleId },
        })
    assert.equal((await manage(administrator, "40", "1001")).status, 403)
    assert.equal((await manage(owner, "10", "1002")).status, 400)
    assert.deepEqual(await (await manage(owner, "40", "1003")).json(), {
        duplicate: false,
        type: "private-role",
        roleId: "40",
    })
    const snapshot = await t.query(api.dashboardConfiguration.snapshot, { ...args, family: "moderation" })
    assert.equal(snapshot.family === "moderation" && snapshot.data.privateDataRoleId, "40")

    const job = await t.action(api.dashboardConfiguration.queue, {
        ...args,
        family: "moderation",
        operation: { type: "private-role", roleId: null },
        expectedConfigRevision: 1,
        requestId: "00000000-0000-4000-8000-000000000001",
    })
    const execute = (actor: typeof owner) =>
        botCall(t, "/dashboard-configuration/execute", {
            serverId: "10",
            originServerId: "10",
            jobId: job.jobId,
            actorId: "20",
            managerAuthorized: true,
            observedAt: now,
            actor,
        })
    // The bot's fresh read shows the manager is an Administrator but not the owner
    assert.equal((await execute(administrator)).status, 403)
    assert.equal((await execute({ ...administrator, isOwner: true })).status, 200)
    assert.equal(
        await t.run(async (ctx) => (await ctx.db.query("moderationSettings").first())?.privateDataRoleId ?? null),
        null,
    )
    assert.deepEqual(
        (await audit()).map(({ source, feature, setting, summary }) => ({ source, feature, setting, summary })),
        [
            {
                source: "dashboard",
                feature: "moderation",
                setting: "private-role",
                summary: "privateDataRoleId: 40 → none",
            },
            {
                source: "chat",
                feature: "moderation",
                setting: "private-role",
                summary: "privateDataRoleId: none → 40",
            },
        ],
    )
})

test("Each view needs a live check: an Administrator without the role is refused, a role holder passes, and a removed role stops access at the next check", async () => {
    const { t, view, ready, record } = await fixture()
    await setRole(t, "40")
    assert.deepEqual(await view(), { status: "checking" })
    // The website's request wakes the server's dashboard worker, and a second view waits for the same check
    assert.deepEqual(
        ((await (await botCall(t, "/service/work", { cursor: null })).json()) as { kinds: { dashboard: string[] } })
            .kinds.dashboard,
        ["10"],
    )
    assert.deepEqual(await view(), { status: "checking" })
    assert.deepEqual(await ready(), [{ userId: "20" }])
    // The bot reports only ownership, membership and roles, so a permission such as Administrator cannot count
    assert.equal(
        (
            await botCall(t, "/private-data/record", {
                serverId: "10",
                userId: "20",
                ...member(["41"]),
                isAdministrator: true,
            })
        ).status,
        400,
    )
    assert.equal(
        (
            await botCall(t, "/private-data/record", {
                serverId: "10",
                userId: "20",
                ...member(["41"]),
                originServerId: "11",
            })
        ).status,
        403,
    )
    assert.deepEqual(await record(member(["41"])), { recorded: true })
    assert.deepEqual(await view(), { status: "refused" })
    assert.deepEqual(await ready(), [])

    // A refused viewer waits before the bot checks again
    now += PRIVATE_CHECK_INTERVAL_MS - 1
    assert.deepEqual(await view(), { status: "refused" })
    now += 1
    assert.deepEqual(await view(), { status: "checking" })
    await record(member(["41", "40"]))
    assert.equal((await view()).status, "ok")
    // Paging within the window reuses the passed check
    now += PRIVATE_ACCESS_MS - 1
    assert.equal((await view({ type: "appeals" })).status, "ok")
    assert.deepEqual(await ready(), [])
    // After the window the next view starts a new check, and the removed role refuses it
    now += 1
    assert.deepEqual(await view(), { status: "checking" })
    await record(member(["41"]))
    assert.deepEqual(await view(), { status: "refused" })
    // A member who left is refused too
    now += PRIVATE_CHECK_INTERVAL_MS
    await view()
    await record({ originServerId: "10", isOwner: false, present: false, roleIds: [] })
    assert.deepEqual(await view(), { status: "refused" })
})

test("The owner always passes, even without a private data role, and a viewer without the role is refused", async () => {
    const { t, args, view, record } = await fixture()
    assert.deepEqual((await t.query(api.privateData.access, args)).roleConfigured, false)
    assert.deepEqual(await view(), { status: "checking" })
    await record({ originServerId: "10", isOwner: true, present: true, roleIds: [] })
    assert.equal((await view()).status, "ok")
    now += PRIVATE_ACCESS_MS
    await view()
    await record(member(["40"]))
    assert.deepEqual(await view(), { status: "refused" })
})

test("A check the bot does not answer in time fails, its late answer is dropped and its row is deleted when its window ends", async (tc) => {
    const { t, args, view, record } = await fixture()
    await setRole(t, "40")
    await view()
    now += PRIVATE_CHECK_MS
    await t.finishAllScheduledFunctions(() => tc.mock.timers.tick(PRIVATE_CHECK_MS))
    assert.deepEqual((await t.query(api.privateData.access, args)).check, { state: "failed", requestedAt: start })
    assert.deepEqual(await record(member(["40"])), { recorded: false })
    // A new check may start at once, since the failed one is older than the interval
    assert.deepEqual(await view(), { status: "checking" })
    await record(member(["40"]))
    assert.deepEqual((await t.query(api.privateData.access, args)).check, {
        state: "passed",
        requestedAt: now,
        checkedAt: now,
        validUntil: now + PRIVATE_ACCESS_MS,
    })
    now += PRIVATE_CHECK_MS + PRIVATE_ACCESS_MS
    await t.mutation(internal.privateData.cleanup, { serverId: "10", userId: "20" })
    // Refresh the session past the 5-minute admission lease before querying privateData.access
    await t.action(api.dashboard.refresh, { sessionToken: args.sessionToken })
    assert.equal((await t.query(api.privateData.access, args)).check, null)
})

test("Views list cases and appeals newest first in pages, open a case with its corrections and appeals, show a member's history, keep erasures and record each view without content", async () => {
    const { t, view, record, audit } = await fixture()
    await setRole(t, "40")
    await t.run(async (ctx) => {
        for (let caseNo = 1; caseNo <= 27; caseNo++)
            await ctx.db.insert("moderationCases", {
                serverId: "10",
                caseNo,
                sourceId: String(1000 + caseNo),
                action: "warn",
                origin: "manual",
                actorId: "99",
                targetId: caseNo % 2 ? "21" : "22",
                reason: `Synthetic private reason ${caseNo}`,
                createdAt: start + caseNo,
                expiresAt: start + 86400000,
                outcome: "succeeded",
                logOutcome: "none",
                notificationOutcome: "none",
                erased: false,
                voided: false,
                blocksPublic: false,
                correctionCount: 0,
            })
        for (let appealNo = 1; appealNo <= 3; appealNo++)
            await ctx.db.insert("moderationAppeals", {
                serverId: "10",
                appealNo,
                caseNo: appealNo === 3 ? 5 : 3,
                userId: "21",
                text: `Synthetic appeal text ${appealNo}`,
                createdAt: start + appealNo,
                status: "open",
                erased: false,
            })
    })
    // A correction and the owner's erasure go through the chat paths
    const manage = (operation: unknown, messageId: string) =>
        botCall(t, "/moderation/manage", { serverId: "10", messageId, createdAt: now, actor: owner, operation })
    assert.equal(
        (await manage({ type: "case-reason", caseNo: 3, reason: "Synthetic corrected reason" }, "2001")).status,
        200,
    )
    assert.equal((await manage({ type: "erase", caseNo: 5 }, "2002")).status, 200)
    await view()
    await record(member(["40"]))

    const first = await view()
    assert.ok(first.status === "ok" && first.data.type === "cases")
    assert.deepEqual(
        [first.data.cases.map((row) => row.caseNo).slice(0, 3), first.data.cases.length, first.data.nextBeforeCaseNo],
        [[27, 26, 25], 25, 3],
    )
    const second = await view({ type: "cases", beforeCaseNo: 3 })
    assert.ok(second.status === "ok" && second.data.type === "cases")
    assert.deepEqual([second.data.cases.map((row) => row.caseNo), second.data.nextBeforeCaseNo], [[2, 1], undefined])

    const corrected = await view({ type: "case", caseNo: 3 })
    assert.ok(corrected.status === "ok" && corrected.data.type === "case")
    assert.deepEqual(
        corrected.data.corrections.map(({ previousReason, reason, type }) => ({ previousReason, reason, type })),
        [{ previousReason: "Synthetic private reason 3", reason: "Synthetic corrected reason", type: "reason" }],
    )
    assert.equal(corrected.data.nextCorrectionsAfter, undefined)
    assert.deepEqual(
        corrected.data.appeals.map((row) => row.appealNo),
        [2, 1],
    )
    // An erased case and its appeal keep only the erasure marker
    const erased = await view({ type: "case", caseNo: 5 })
    assert.ok(erased.status === "ok" && erased.data.type === "case")
    assert.deepEqual(
        [erased.data.case.erased, erased.data.corrections, erased.data.appeals.map((row) => row.erased)],
        [true, [], [true]],
    )
    assert.ok(
        !JSON.stringify(erased).includes("Synthetic private reason 5") &&
            !JSON.stringify(erased).includes("Synthetic appeal text 3"),
    )
    await assert.rejects(view({ type: "case", caseNo: 99 }))
    // A case's corrections page 25 at a time, oldest first, and the next page continues after the last one shown
    for (let no = 1; no <= 25; no++)
        assert.equal(
            (await manage({ type: "case-reason", caseNo: 3, reason: `Synthetic reason ${no}` }, String(3000 + no)))
                .status,
            200,
        )
    const firstCorrections = await view({ type: "case", caseNo: 3 })
    assert.ok(firstCorrections.status === "ok" && firstCorrections.data.type === "case")
    assert.deepEqual(
        [firstCorrections.data.corrections.length, firstCorrections.data.corrections.at(-1)!.reason],
        [25, "Synthetic reason 24"],
    )
    const laterCorrections = await view({
        type: "case",
        caseNo: 3,
        correctionsAfter: firstCorrections.data.nextCorrectionsAfter!,
    })
    assert.ok(laterCorrections.status === "ok" && laterCorrections.data.type === "case")
    assert.deepEqual(
        [laterCorrections.data.corrections.map((row) => row.reason), laterCorrections.data.nextCorrectionsAfter],
        [["Synthetic reason 25"], undefined],
    )

    const appeals = await view({ type: "appeals" })
    assert.ok(appeals.status === "ok" && appeals.data.type === "appeals")
    assert.deepEqual(
        appeals.data.appeals.map((row) => row.appealNo),
        [3, 2, 1],
    )
    // The waiting queue skips decided appeals, runs oldest first and continues after a number
    await t.run(async (ctx) => {
        const row = await ctx.db
            .query("moderationAppeals")
            .withIndex("by_server_appeal", (q) => q.eq("serverId", "10").eq("appealNo", 2))
            .unique()
        await ctx.db.patch(row!._id, { status: "rejected" })
    })
    const waiting = await view({ type: "open-appeals" })
    assert.ok(waiting.status === "ok" && waiting.data.type === "open-appeals")
    assert.deepEqual(
        [waiting.data.appeals.map((row) => row.appealNo), waiting.data.nextAfterAppealNo],
        [[1, 3], undefined],
    )
    const later = await view({ type: "open-appeals", afterAppealNo: 1 })
    assert.ok(later.status === "ok" && later.data.type === "open-appeals")
    assert.deepEqual(
        later.data.appeals.map((row) => row.appealNo),
        [3],
    )
    const history = await view({ type: "history", userId: "22" })
    assert.ok(history.status === "ok" && history.data.type === "history")
    assert.deepEqual(
        [history.data.cases.map((row) => row.caseNo).slice(0, 2), history.data.cases.length, history.data.appeals],
        [[26, 24], 13, []],
    )

    const views = (await audit())
        .filter((entry) => entry.kind === "private-data-viewed")
        .map(({ actorId, actorName, source, feature, setting, summary }) => ({
            actorId,
            actorName,
            source,
            feature,
            setting,
            summary,
        }))
    const viewer = { actorId: "20", actorName: "Viewer", source: "dashboard", feature: "private-data" }
    assert.deepEqual(views, [
        { ...viewer, setting: "Member history", summary: "Viewed member history" },
        { ...viewer, setting: "Waiting appeals", summary: "Waiting appeals after appeal 1" },
        { ...viewer, setting: "Waiting appeals", summary: "Oldest waiting appeals" },
        { ...viewer, setting: "Appeals list", summary: "Newest appeals" },
        { ...viewer, setting: "Case 3", summary: "Viewed case details" },
        { ...viewer, setting: "Case 3", summary: "Viewed case details" },
        { ...viewer, setting: "Case 5", summary: "Viewed case details" },
        { ...viewer, setting: "Case 3", summary: "Viewed case details" },
        { ...viewer, setting: "Cases list", summary: "Cases before case 3" },
        { ...viewer, setting: "Cases list", summary: "Newest cases" },
    ])
    assert.ok(!JSON.stringify(await audit()).includes("Synthetic"))
    assert.ok(!JSON.stringify(views).includes("Member 21") && !JSON.stringify(views).includes("Member 22"))
})

test("A member without Manage community reaches private cases only while the server names a private data role, and no manager view", async () => {
    permissions = "0"
    const t = backend()
    const admit = () => t.action(api.dashboard.admit, { accessToken: "synthetic-private-provider-token" })
    assert.deepEqual((await admit()).memberServers, [])
    await setRole(t, "40")
    const session = await admit()
    assert.deepEqual(
        [session.servers, session.memberServers],
        [[], [{ id: "10", name: "Synthetic server", icon: null, features: ["private"] }]],
    )
    const args = { sessionToken: session.sessionToken, serverId: "10" }
    assert.deepEqual(await t.query(api.privateData.access, args), {
        serverId: "10",
        roleConfigured: true,
        prefix: "!",
        check: null,
    })
    assert.deepEqual(await t.mutation(api.privateData.view, { ...args, view: { type: "cases" } }), {
        status: "checking",
    })
    for (const denied of [
        () => t.query(api.dashboardViews.overview, args),
        () => t.query(api.auditLog.page, { ...args, cursor: null }),
        () => t.query(api.rolePicker.member, args),
        () => t.query(api.dashboardConfiguration.snapshot, { ...args, family: "moderation" }),
    ])
        await assert.rejects(denied())
    await setRole(t, undefined)
    await assert.rejects(t.query(api.privateData.access, args), /Private cases unavailable/)
})

test("timeline-unmask enforces live role/owner authorization, validates caseNos bounds, masks erased text, and logs one audit entry", async () => {
    const { t, view, ready, record, audit } = await fixture()
    await setRole(t, "40")
    await t.run(async (ctx) => {
        const ms = await ctx.db
            .query("moderationSettings")
            .withIndex("by_server", (q) => q.eq("serverId", "10"))
            .unique()
        if (ms) await ctx.db.patch(ms._id, { nextCaseNo: 2, nextAppealNo: 2 })
        await ctx.db.insert("moderationCases", {
            serverId: "10",
            caseNo: 1,
            sourceId: "manual:1",
            action: "warn",
            origin: "manual",
            targetId: "55",
            actorId: "99",
            reason: "Synthetic unmasked reason",
            ruleName: "Links filter",
            outcome: "succeeded",
            logOutcome: "sent",
            notificationOutcome: "none",
            erased: false,
            voided: false,
            blocksPublic: false,
            correctionCount: 2,
            createdAt: now,
            expiresAt: Number.MAX_SAFE_INTEGER,
        })
        await ctx.db.insert("moderationCases", {
            serverId: "10",
            caseNo: 2,
            sourceId: "automod:2",
            action: "timeout",
            origin: "automod",
            targetId: "56",
            actorId: "99",
            reason: "Erased secret text that must never leak",
            ruleName: "Erased secret rule",
            outcome: "succeeded",
            logOutcome: "sent",
            notificationOutcome: "none",
            erased: true,
            voided: false,
            blocksPublic: false,
            correctionCount: 0,
            createdAt: now + 1000,
            expiresAt: Number.MAX_SAFE_INTEGER,
        })
    })

    // Validation rejects empty, duplicate, and > 25 caseNos
    await assert.rejects(view({ type: "timeline-unmask", caseNos: [] }))
    await assert.rejects(view({ type: "timeline-unmask", caseNos: [1, 1] }))
    await assert.rejects(view({ type: "timeline-unmask", caseNos: Array.from({ length: 26 }, (_, i) => i + 1) }))

    // Non-privileged manager (no privateDataRoleId) is refused after live bot check
    assert.deepEqual(await view({ type: "timeline-unmask", caseNos: [1, 2] }), { status: "checking" })
    assert.equal((await ready()).length, 1)
    await record(member(["99"]))
    assert.deepEqual(await view({ type: "timeline-unmask", caseNos: [1, 2] }), { status: "refused" })

    // After refusal window expires, member holding privateDataRoleId "40" unmasks both cases
    now += 11_000
    assert.deepEqual(await view({ type: "timeline-unmask", caseNos: [1, 2] }), { status: "checking" })
    await record(member(["40"]))
    const unmasked = await view({ type: "timeline-unmask", caseNos: [1, 2] })
    assert.ok(unmasked.status === "ok" && unmasked.data.type === "timeline-unmask")
    assert.deepEqual(unmasked.data.cases, {
        "1": {
            caseNo: 1,
            targetId: "55",
            reason: "Synthetic unmasked reason",
            ruleName: "Links filter",
            correctionCount: 2,
            erased: false,
            voided: false,
        },
        "2": {
            caseNo: 2,
            targetId: "56",
            reason: "[Erased by owner]",
            correctionCount: 0,
            erased: true,
            voided: false,
        },
    })
    assert.ok(!JSON.stringify(unmasked).includes("Erased secret"))

    // Exactly 1 private-data-viewed audit entry recorded without private text
    const entries = await audit()
    assert.equal(entries.length, 1)
    assert.equal(entries[0]!.kind, "private-data-viewed")
    assert.equal(entries[0]!.feature, "private-data")
    assert.equal(entries[0]!.setting, "Timeline unmask")
    assert.equal(entries[0]!.summary, "Unmasked 2 cases in timeline")
    assert.ok(!JSON.stringify(entries).includes("Synthetic unmasked reason"))
})

test("Private case and appeal actions enforce privateDataRoleId plus staff/owner authority, exclude dashboardConfiguration, deliver case-void grants and keep audit free of private text", async () => {
    const { t, args, view, record, audit } = await fixture()
    await setRole(t, "40")
    // Configure cases staff role "41" and appeals staff role "42"
    const setupStaff = await botCall(t, "/moderation/manage", {
        serverId: "10",
        messageId: "3001",
        createdAt: now,
        actor: owner,
        operation: { type: "settings", patch: { staffRoleIds: { cases: ["41"], appeals: ["42"] } } },
    })
    assert.equal(setupStaff.status, 200)
    await t.run(async (ctx) => {
        const ms = await ctx.db
            .query("moderationSettings")
            .withIndex("by_server", (q) => q.eq("serverId", "10"))
            .unique()
        if (ms) await ctx.db.patch(ms._id, { nextCaseNo: 2, nextAppealNo: 2 })
        await ctx.db.insert("moderationCases", {
            serverId: "10",
            caseNo: 1,
            sourceId: "3010",
            action: "warn",
            origin: "manual",
            actorId: "99",
            targetId: "55",
            reason: "Secret warning reason",
            createdAt: now,
            expiresAt: Number.MAX_SAFE_INTEGER,
            outcome: "succeeded",
            logOutcome: "none",
            notificationOutcome: "none",
            erased: false,
            voided: false,
            blocksPublic: false,
            correctionCount: 0,
        })
        await ctx.db.insert("moderationAppeals", {
            serverId: "10",
            appealNo: 1,
            caseNo: 1,
            userId: "55",
            text: "Secret member appeal body",
            createdAt: now,
            status: "open",
            erased: false,
        })
    })
    // Pass private access check for non-owner user "20" holding privateDataRoleId "40"
    await view()
    await record(member(["40"]))

    // Queue case-reason and verify workDispatch wakes "private", NOT "configuration", and dashboardConfiguration.ready excludes it
    const q1 = await t.mutation(api.privateData.queueAction, {
        ...args,
        requestId: "00000000-0000-4000-8000-000000000101",
        operation: { type: "case-reason", caseNo: 1, reason: "Updated confidential reason" },
    })
    assert.equal(q1.status, "queued")
    const configReady = await (await botCall(t, "/dashboard-configuration/ready", { serverId: "10" })).json()
    assert.equal(configReady.jobs.length, 0)
    const privateReady = await (await botCall(t, "/private-data/ready", { serverId: "10" })).json()
    assert.equal(privateReady.actions?.length, 1)
    assert.equal(privateReady.actions[0].id, q1.jobId)

    // Timed-out actor is refused
    const timedOutRes = await (
        await botCall(t, "/private-data/execute", {
            originServerId: "10",
            serverId: "10",
            jobId: q1.jobId,
            actorId: "20",
            observedAt: now,
            actor: {
                originServerId: "10",
                userId: "20",
                roleIds: ["40", "41"],
                isOwner: false,
                isAdministrator: false,
                nativePermissionAuthorized: true,
            },
            present: true,
            actorTimedOut: true,
        })
    ).json()
    assert.equal(timedOutRes.recorded, true)
    assert.match((await t.query(api.privateData.access, args)).actions?.[0]?.error ?? "", /Timed-out/)

    // Manager WITHOUT privateDataRoleId "40" is refused even with Administrator
    const qNoPrivate = await t.mutation(api.privateData.queueAction, {
        ...args,
        requestId: "00000000-0000-4000-8000-000000000102",
        operation: { type: "case-reason", caseNo: 1, reason: "Updated confidential reason" },
    })
    assert.equal(qNoPrivate.status, "queued")
    await botCall(t, "/private-data/execute", {
        originServerId: "10",
        serverId: "10",
        jobId: qNoPrivate.jobId,
        actorId: "20",
        observedAt: now,
        actor: {
            originServerId: "10",
            userId: "20",
            roleIds: ["41"],
            isOwner: false,
            isAdministrator: true,
            nativePermissionAuthorized: true,
        },
        present: true,
        actorTimedOut: false,
    })
    assert.match((await t.query(api.privateData.access, args)).actions?.[0]?.error ?? "", /private data role/)

    // Non-admin holding privateDataRoleId "40" + cases role "41" succeeds on case-reason and case-void (returning log grant)
    const qReason = await t.mutation(api.privateData.queueAction, {
        ...args,
        requestId: "00000000-0000-4000-8000-000000000103",
        operation: { type: "case-reason", caseNo: 1, reason: "Updated confidential reason" },
    })
    assert.equal(qReason.status, "queued")
    const rReason = await (
        await botCall(t, "/private-data/execute", {
            originServerId: "10",
            serverId: "10",
            jobId: qReason.jobId,
            actorId: "20",
            observedAt: now,
            actor: {
                originServerId: "10",
                userId: "20",
                roleIds: ["40", "41"],
                isOwner: false,
                isAdministrator: false,
                nativePermissionAuthorized: true,
            },
            present: true,
            actorTimedOut: false,
        })
    ).json()
    assert.equal(rReason.recorded, true)
    assert.equal(rReason.grant, undefined)

    const qVoid = await t.mutation(api.privateData.queueAction, {
        ...args,
        requestId: "00000000-0000-4000-8000-000000000104",
        operation: { type: "case-void", caseNo: 1 },
    })
    assert.equal(qVoid.status, "queued")
    const rVoid = await (
        await botCall(t, "/private-data/execute", {
            originServerId: "10",
            serverId: "10",
            jobId: qVoid.jobId,
            actorId: "20",
            observedAt: now,
            actor: {
                originServerId: "10",
                userId: "20",
                roleIds: ["40", "41"],
                isOwner: false,
                isAdministrator: false,
                nativePermissionAuthorized: true,
            },
            present: true,
            actorTimedOut: false,
        })
    ).json()
    assert.equal(rVoid.recorded, true)
    assert.equal(rVoid.grant?.action, "log")
    assert.equal(rVoid.grant?.sourceId, "private:1")

    // Appeal approval needs privateDataRoleId "40" + appeals role "42"
    const qAppeal = await t.mutation(api.privateData.queueAction, {
        ...args,
        requestId: "00000000-0000-4000-8000-000000000105",
        operation: { type: "appeal-approve", appealNo: 1, reason: "Confidential appeal approval note" },
    })
    assert.equal(qAppeal.status, "queued")
    await botCall(t, "/private-data/execute", {
        originServerId: "10",
        serverId: "10",
        jobId: qAppeal.jobId,
        actorId: "20",
        observedAt: now,
        actor: {
            originServerId: "10",
            userId: "20",
            roleIds: ["40", "42"],
            isOwner: false,
            isAdministrator: false,
            nativePermissionAuthorized: true,
        },
        present: true,
        actorTimedOut: false,
    })
    assert.equal((await t.query(api.privateData.access, args)).actions?.[0]?.state, "applied")

    // Non-owner cannot case-erase, while owner can
    const qEraseDenied = await t.mutation(api.privateData.queueAction, {
        ...args,
        requestId: "00000000-0000-4000-8000-000000000106",
        operation: { type: "case-erase", caseNo: 1, confirm: "erase" },
    })
    assert.equal(qEraseDenied.status, "queued")
    await botCall(t, "/private-data/execute", {
        originServerId: "10",
        serverId: "10",
        jobId: qEraseDenied.jobId,
        actorId: "20",
        observedAt: now,
        actor: {
            originServerId: "10",
            userId: "20",
            roleIds: ["40", "41"],
            isOwner: false,
            isAdministrator: true,
            nativePermissionAuthorized: true,
        },
        present: true,
        actorTimedOut: false,
    })
    assert.match((await t.query(api.privateData.access, args)).actions?.[0]?.error ?? "", /Owner permission required/)

    const qEraseOwner = await t.mutation(api.privateData.queueAction, {
        ...args,
        requestId: "00000000-0000-4000-8000-000000000107",
        operation: { type: "case-erase", caseNo: 1, confirm: "erase" },
    })
    assert.equal(qEraseOwner.status, "queued")
    await botCall(t, "/private-data/execute", {
        originServerId: "10",
        serverId: "10",
        jobId: qEraseOwner.jobId,
        actorId: "20",
        observedAt: now,
        actor: {
            originServerId: "10",
            userId: "20",
            roleIds: [],
            isOwner: true,
            isAdministrator: false,
            nativePermissionAuthorized: true,
        },
        present: true,
        actorTimedOut: false,
    })
    assert.equal((await t.query(api.privateData.access, args)).actions?.[0]?.state, "applied")

    // Audit entries have feature "private-data", ZERO private text, and ZERO metadataLogRecords Bot Config mirroring
    const entries = await audit()
    const actionEntries = entries.filter((entry) => entry.kind === "setting" && entry.feature === "private-data")
    assert.deepEqual(actionEntries.map((entry) => entry.setting).sort(), [
        "appeal-approve",
        "case-erase",
        "case-reason",
        "case-void",
    ])
    const serialized = JSON.stringify(entries)
    assert.ok(!serialized.includes("Updated confidential reason"))
    assert.ok(!serialized.includes("Confidential appeal approval note"))
    assert.ok(!serialized.includes("Secret warning reason"))
    const mirrored = await t.run((ctx) => ctx.db.query("metadataLogRecords").take(50))
    assert.ok(!mirrored.some((row) => JSON.stringify(row).includes("private-data")))
})

test("An action is queued after the access check ran out, several wait at once, and only the bot's fresh read decides them", async () => {
    const { t, args, view, record } = await fixture()
    await setRole(t, "40")
    await t.run(async (ctx) => {
        const row = (await ctx.db.query("moderationSettings").first())!
        await ctx.db.patch(row._id, {
            config: { ...defaultSettings(), staffRoleIds: { ...defaultSettings().staffRoleIds, appeals: ["42"] } },
        })
        for (let appealNo = 1; appealNo <= 2; appealNo++)
            await ctx.db.insert("moderationAppeals", {
                serverId: "10",
                appealNo,
                caseNo: appealNo,
                userId: "55",
                text: "Synthetic appeal",
                createdAt: now,
                status: "open",
                erased: false,
            })
    })
    await view()
    await record(member(["40"]))
    now += PRIVATE_ACCESS_MS + 1000
    let request = 0
    const queue = async (appealNo: number) =>
        (await t.mutation(api.privateData.queueAction, {
            ...args,
            requestId: `00000000-0000-4000-8000-${String(++request).padStart(12, "0")}`,
            operation: { type: "appeal-approve", appealNo, reason: "Synthetic answer" },
        })) as { status: string; jobId: string }
    const execute = (jobId: string, roleIds: string[]) =>
        botCall(t, "/private-data/execute", {
            originServerId: "10",
            serverId: "10",
            jobId,
            actorId: "20",
            observedAt: now,
            actor: {
                originServerId: "10",
                userId: "20",
                roleIds,
                isOwner: false,
                isAdministrator: true,
                nativePermissionAuthorized: true,
            },
            present: true,
            actorTimedOut: false,
        })
    const refused = await queue(1),
        accepted = await queue(2)
    assert.deepEqual([refused.status, accepted.status], ["queued", "queued"])
    // Queueing asks for no view and starts no check, so it opens nothing to someone whose check ran out
    assert.deepEqual(await view(), { status: "checking" })
    // The private data role was taken away since the check, and an Administrator without it is refused as in the check
    await execute(refused.jobId, ["42"])
    await execute(accepted.jobId, ["40", "42"])
    const state = async (jobId: string) => {
        const { actions } = await t.query(api.privateData.access, args)
        const { state, error } = actions!.find((row) => row.id === jobId)!
        return error ? [state, error] : [state]
    }
    assert.deepEqual(await state(refused.jobId), [
        "failed",
        "Only the server owner or members with the private data role can do this",
    ])
    assert.deepEqual(await state(accepted.jobId), ["applied"])
    const statuses = await t.run(async (ctx) =>
        (await ctx.db.query("moderationAppeals").take(2)).map((row) => row.status),
    )
    assert.deepEqual(statuses, ["open", "accepted"])
    for (let waiting = 0; waiting < 10; waiting++) await queue(1)
    await assert.rejects(queue(1), /earlier actions to finish/)
})

test("Non-manager staff (memberServers only) holding privateDataRoleId and cases staff role successfully queues and executes case-reason via livePrivateGrant", async () => {
    permissions = "0"
    const t = backend()
    await setRole(t, "40")
    // Configure cases staff role "41" and seed case #1
    const setupStaff = await botCall(t, "/moderation/manage", {
        serverId: "10",
        messageId: "4001",
        createdAt: now,
        actor: owner,
        operation: { type: "settings", patch: { staffRoleIds: { cases: ["41"] } } },
    })
    assert.equal(setupStaff.status, 200)
    await t.run(async (ctx) => {
        const ms = await ctx.db
            .query("moderationSettings")
            .withIndex("by_server", (q) => q.eq("serverId", "10"))
            .unique()
        if (ms) await ctx.db.patch(ms._id, { nextCaseNo: 2, nextAppealNo: 1 })
        await ctx.db.insert("moderationCases", {
            serverId: "10",
            caseNo: 1,
            sourceId: "4010",
            action: "warn",
            origin: "manual",
            actorId: "99",
            targetId: "55",
            reason: "Initial case reason",
            createdAt: now,
            expiresAt: Number.MAX_SAFE_INTEGER,
            outcome: "succeeded",
            logOutcome: "none",
            notificationOutcome: "none",
            erased: false,
            voided: false,
            blocksPublic: false,
            correctionCount: 0,
        })
    })
    const session = await t.action(api.dashboard.admit, { accessToken: "synthetic-private-provider-token" })
    assert.deepEqual(session.servers, [])
    assert.deepEqual(
        (session.memberServers ?? []).map((s) => s.id),
        ["10"],
    )
    const args = { sessionToken: session.sessionToken, serverId: "10" }

    // Pass live access check for non-manager staff holding privateDataRoleId "40"
    assert.deepEqual(await t.mutation(api.privateData.view, { ...args, view: { type: "cases" } }), {
        status: "checking",
    })
    await botCall(t, "/private-data/record", { serverId: "10", userId: "20", ...member(["40", "41"]) })

    // Queue and execute case-reason
    const queued = await t.mutation(api.privateData.queueAction, {
        ...args,
        requestId: "00000000-0000-4000-8000-000000000401",
        operation: { type: "case-reason", caseNo: 1, reason: "Staff updated reason" },
    })
    assert.equal(queued.status, "queued")
    const executed = await (
        await botCall(t, "/private-data/execute", {
            originServerId: "10",
            serverId: "10",
            jobId: queued.jobId,
            actorId: "20",
            observedAt: now,
            actor: {
                originServerId: "10",
                userId: "20",
                roleIds: ["40", "41"],
                isOwner: false,
                isAdministrator: false,
                nativePermissionAuthorized: true,
            },
            present: true,
            actorTimedOut: false,
        })
    ).json()
    assert.equal(executed.recorded, true)
    const after = await t.query(api.privateData.access, args)
    assert.equal(after.actions?.[0]?.state, "applied")
    const updatedCase = await t.run((ctx) =>
        ctx.db
            .query("moderationCases")
            .withIndex("by_server_case", (q) => q.eq("serverId", "10").eq("caseNo", 1))
            .unique(),
    )
    assert.equal(updatedCase?.reason, "Staff updated reason")

    // livePrivateGrant rejects any private-action job carrying mcpTokenId
    const mcpJobId = await t.run(async (ctx) => {
        const tokenId = await ctx.db.insert("dashboardMcpTokens", {
            serverId: "10",
            name: "MCP",
            tokenHash: "a".repeat(64),
            tokenPrefix: "nf_mcp_12345678",
            scope: "read-write",
            createdByUserId: "20",
            createdByUserName: "Viewer",
            createdAt: now,
            expiresAt: now + 86400000,
        })
        return ctx.db.insert("dashboardConfigurationJobs", {
            serverId: "10",
            family: "private-action",
            actorId: "20",
            mcpTokenId: tokenId,
            requestId: "00000000-0000-4000-8000-000000000402",
            expectedConfigRevision: 0,
            operation: { type: "case-reason", caseNo: 1, reason: "Blocked MCP reason" },
            state: "queued",
            createdAt: now,
            expiresAt: now + 60000,
            cleanupAt: now + 86400000,
        })
    })
    await botCall(t, "/private-data/execute", {
        originServerId: "10",
        serverId: "10",
        jobId: mcpJobId,
        actorId: "20",
        observedAt: now,
        actor: {
            originServerId: "10",
            userId: "20",
            roleIds: ["40", "41"],
            isOwner: false,
            isAdministrator: false,
            nativePermissionAuthorized: true,
        },
        present: true,
        actorTimedOut: false,
    })
    const failedJob = await t.run((ctx) => ctx.db.get(mcpJobId))
    assert.equal(failedJob?.state, "failed")
    assert.match(failedJob?.error ?? "", /sign-in ended/i)
})

test("Changing privateDataRoleId immediately invalidates cached passed checks and timeline-unmask consumes fresh proof per unmask", async () => {
    const { t, args, view, record } = await fixture()
    await setRole(t, "40")
    await t.run(async (ctx) => {
        await ctx.db.insert("moderationCases", {
            serverId: "10",
            caseNo: 1,
            sourceId: "manual:1",
            action: "warn",
            origin: "manual",
            actorId: "99",
            targetId: "55",
            reason: "Synthetic reason",
            outcome: "succeeded",
            logOutcome: "none",
            notificationOutcome: "none",
            erased: false,
            voided: false,
            blocksPublic: false,
            correctionCount: 0,
            createdAt: now,
            expiresAt: Number.MAX_SAFE_INTEGER,
        })
    })
    // Pass under privateDataRoleId "40"
    assert.deepEqual(await view({ type: "cases" }), { status: "checking" })
    await record(member(["40"]))
    assert.equal((await view({ type: "cases" })).status, "ok")
    assert.equal((await t.query(api.privateData.access, args)).check?.state, "passed")

    // Changing privateDataRoleId immediately invalidates the passed check without waiting 2 minutes
    await setRole(t, "41")
    assert.equal((await t.query(api.privateData.access, args)).check, null)
    assert.deepEqual(await view({ type: "cases" }), { status: "checking" })
    await record(member(["41"]))
    assert.equal((await view({ type: "cases" })).status, "ok")

    // First timeline-unmask succeeds using fresh passed check, second immediately requires a new live bot check
    const firstUnmask = await view({ type: "timeline-unmask", caseNos: [1] })
    assert.equal(firstUnmask.status, "ok")
    const secondUnmask = await view({ type: "timeline-unmask", caseNos: [1] })
    assert.deepEqual(secondUnmask, { status: "checking" })
    // Demoted user fails the fresh live check instead of reusing the 2-minute window
    await record(member(["99"]))
    assert.deepEqual(await view({ type: "timeline-unmask", caseNos: [1] }), { status: "refused" })
})
