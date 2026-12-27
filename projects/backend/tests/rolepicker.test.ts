import assert from "node:assert/strict"
import { readdirSync } from "node:fs"
import type { TestContext } from "node:test"
import { ConvexError } from "convex/values"
import { api, internal } from "../convex/_generated/api.js"
import {
    ROLE_PICKER_MENUS,
    ROLE_PICKER_PAGE,
    ROLE_PICKER_ROLES,
    RolePickerSettings,
    type RolePickerJob,
    type RolePickerMemberOperation,
    type RolePickerRoleDisplay,
} from "@neonflux/contracts/role-picker"
import { BACKUP_RESTORE_LIMITS } from "@neonflux/contracts/backup"
import { Schema } from "effect"
import type { RolesGrant } from "@neonflux/contracts/roles"
import type { ModerationActor, RolesMemberContext, RolesRoleSnapshot } from "@neonflux/contracts/shared"
import { ROLE_PICKER_PENDING, ROLE_PICKER_QUEUE, ROLE_PICKER_RATE } from "../convex/rolePickerDomain.ts"
import { convexBackend } from "./convex-backend.ts"
import { botCall } from "./bot-service.ts"
import { fluxerDiscovery, fluxerGuild, fluxerOAuthMe, scopedTest } from "./test-env.ts"

const modules = Object.fromEntries([
    ...readdirSync(new URL("../convex/", import.meta.url))
        .filter((name) => name.endsWith(".ts"))
        .map((name) => [`../convex/${name}`, () => import(`../convex/${name}`)]),
    ["../convex/_generated/api.js", () => import("../convex/_generated/api.js")],
    ["../convex/_generated/server.js", () => import("../convex/_generated/server.js")],
])
const secret = "synthetic-rolepicker-secret-not-a-credential-0000"
const scopeKeys = ["NEONFLUX_SERVER_ID", "NEONFLUX_SERVER_MODE", "NEONFLUX_BOT_API_SECRET", "FLUXER_CLIENT_ID"] as const
const MINUTE = 60000
let now = 0,
    guilds: Array<Record<string, unknown>> = [],
    providerUrls: string[] = []
let currentTest: TestContext | undefined
const test = scopedTest({
    clearEnv: scopeKeys,
    env: {
        NEONFLUX_SERVER_MODE: "multi",
        FLUXER_CLIENT_ID: "30",
        NEONFLUX_BOT_API_SECRET: secret,
    },
    setup: (t) => {
        currentTest = t
        providerUrls = []
        now = 1700000000000
        t.mock.timers.enable({ apis: ["setTimeout"] })
        t.mock.method(Date, "now", () => now)
        guilds = [
            fluxerGuild({ id: "10", name: "Member server", icon: null, owner_id: "99", permissions: "0" }),
            fluxerGuild({ id: "11", name: "Picker off", icon: null, owner_id: "99", permissions: "0" }),
            fluxerGuild({ id: "12", name: "Not installed", icon: null, owner_id: "99", permissions: "0" }),
            fluxerGuild({ id: "13", name: "Managed", icon: null, owner_id: "99", permissions: "32" }),
        ]
        t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input)
            providerUrls.push(url)
            if (url === "https://fluxer.com/.well-known/fluxer") return Response.json(fluxerDiscovery())
            assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer synthetic-provider-token")
            if (url.endsWith("/v1/oauth2/@me"))
                return Response.json(
                    fluxerOAuthMe({ clientId: "30", user: { id: "20", username: "Synthetic member" } }),
                )
            if (url.endsWith("/v1/users/@me/guilds?limit=100")) return Response.json(guilds)
            // Member role picker reads never send the member's token to a guild route
            throw new Error("Unexpected synthetic provider route")
        })
    },
    teardown: () => {
        currentTest = undefined
    },
})

const owner = (serverId = "10"): ModerationActor => ({
    originServerId: serverId,
    userId: "99",
    roleIds: [],
    isOwner: true,
    isAdministrator: false,
    nativePermissionAuthorized: true,
})
const member = (serverId = "10"): ModerationActor => ({
    originServerId: serverId,
    userId: "20",
    roleIds: [],
    isOwner: false,
    isAdministrator: false,
    nativePermissionAuthorized: true,
})
const snapshots = (serverId = "10", change: (role: RolesRoleSnapshot) => RolesRoleSnapshot = (role) => role) =>
    Array.from({ length: 40 }, (_, index) =>
        change({
            originServerId: serverId,
            roleId: String(40 + index),
            permissions: "0",
            botCanManage: true,
            actorCanManage: true,
        }),
    )
const context = (roleIds: string[], serverId = "10"): RolesMemberContext => ({
    originServerId: serverId,
    userId: "20",
    joinedAt: "2023-11-14T22:13:19.000Z",
    roleIds,
    isBot: false,
    timeoutUntil: null,
    botId: "999",
    botAuthorized: true,
    roles: snapshots(serverId),
})
// The server's role names as the bot reads them: Every menu-capable role plus roles that sit in no menu
const serverRoles = (rename = ""): RolePickerRoleDisplay[] => [
    ...Array.from({ length: 40 }, (_, index) => ({
        roleId: String(40 + index),
        name: `${rename}Role ${40 + index}`,
        color: index,
    })),
    { roleId: "90", name: "Hidden staff", color: 255 },
    { roleId: "91", name: "Private", color: 0 },
]
const statusOf = (error: unknown) =>
    error instanceof ConvexError ? (error.data as { status?: number }).status : undefined

async function fixture() {
    const t = convexBackend(modules)
    let sequence = 1000,
        request = 0
    const raw = (path: string, body: Record<string, unknown>, serverId = "10") =>
        botCall(t, path, { serverId, ...body }, { serverId })
    const ok = async (response: Response) => {
        assert.equal(response.status, 200, await response.clone().text())
        return response.json()
    }
    const http = async (path: string, body: Record<string, unknown>, serverId = "10") =>
        ok(await raw(path, body, serverId))
    const installation = (operation: "join" | "leave", serverId: string) =>
        botCall(t, `/service/installations/${operation}`, { serverId })
    for (const serverId of ["10", "11", "13"]) assert.equal((await installation("join", serverId)).status, 200)
    const manageRequest = (
        operation: unknown,
        serverId = "10",
        actor = owner(serverId),
        roles = snapshots(serverId),
        display = serverRoles(),
    ) =>
        raw(
            "/rolepicker/manage",
            { messageId: String(++sequence), createdAt: now, actor, roles, display, operation },
            serverId,
        )
    const manage = async (
        operation: unknown,
        serverId = "10",
        actor = owner(serverId),
        roles = snapshots(serverId),
        display = serverRoles(),
    ) => ok(await manageRequest(operation, serverId, actor, roles, display))
    const admit = () => t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    const ask = (sessionToken: string, operation: RolePickerMemberOperation, serverId = "10") =>
        t.mutation(api.rolePicker.request, {
            sessionToken,
            serverId,
            requestId: `00000000-0000-4000-8000-${String(++request).padStart(12, "0")}`,
            operation,
        })
    const view = (sessionToken: string, serverId = "10") => t.query(api.rolePicker.member, { sessionToken, serverId })
    // The bot's member flow: fresh read, start, the shared role lifecycle with native writes, then the read after the change
    const run = async (
        jobId: string,
        roleIds: string[],
        outcome: "succeeded" | "uncertain" | "failed" = "succeeded",
        display = serverRoles(),
        waited = false,
    ): Promise<{ job: RolePickerJob; roleIds: string[] }> => {
        const ready = (await http("/rolepicker/ready", {})) as { jobs: RolePickerJob[] },
            job = ready.jobs.find((row) => row.id === jobId)
        assert.ok(job, "Request is ready for the bot")
        const started = await http("/rolepicker/start", { jobId, actorId: "20", context: context(roleIds), display })
        if (!started.proceed) return { job: started.job, roleIds }
        const op = job.operation as Exclude<RolePickerMemberOperation, { type: "lookup" }>
        let current = [...roleIds],
            continuationAttemptId: string | undefined
        for (let step = 0; step < 4; step++) {
            const evaluated = await http("/roles/evaluate", {
                sourceId: `picker_${jobId}`,
                createdAt: job.createdAt,
                context: context(current),
                operation: { type: "pick", jobId, menu: op.menu, roleId: op.roleId, selected: op.type === "claim" },
                ...(continuationAttemptId ? { continuationAttemptId } : {}),
            })
            const grant = evaluated.grant as RolesGrant | undefined
            if (!grant) break
            const binding = {
                    attemptId: grant.attemptId,
                    ownershipId: grant.ownershipId,
                    generation: grant.generation,
                    sourceId: grant.sourceId,
                },
                claimToken = "c".repeat(32)
            assert.equal(
                (await http("/roles/dispatch", { ...binding, claimToken, context: context(current) })).claimed,
                true,
            )
            await http("/roles/outcome", { ...binding, claimToken, outcome })
            if (outcome !== "succeeded") break
            current = grant.action === "add" ? [...current, grant.roleId] : current.filter((id) => id !== grant.roleId)
            continuationAttemptId = grant.attemptId
        }
        const done = { jobId, actorId: "20", context: context(current), display, ...(waited ? { waited } : {}) }
        return { job: (await http("/rolepicker/complete", done)).job, roleIds: current }
    }
    // The servers the bot's one work dispatcher would wake for dashboard jobs
    const dueDashboard = async () =>
        ((await (await botCall(t, "/service/work", { cursor: null })).json()) as { kinds: { dashboard: string[] } })
            .kinds.dashboard
    return { t, raw, http, manage, manageRequest, installation, admit, ask, view, run, dueDashboard }
}

test("Member sign-in lists installed servers with the role picker on, and managers keep the manager list", async () => {
    const f = await fixture()
    await f.manage({ type: "module", enabled: true })
    await f.manage({ type: "module", enabled: true }, "13")
    const admitted = await f.admit()
    assert.deepEqual(
        admitted.servers.map((server) => server.id),
        ["13"],
    )
    assert.deepEqual(
        admitted.memberServers?.map((server) => server.id),
        ["10"],
    )
    const stored = (await f.t.run((ctx) => ctx.db.query("dashboardSessions").collect()))[0]!
    assert.deepEqual(
        [stored.servers, stored.memberServers],
        [[{ id: "13", name: "Managed", icon: null }], [{ id: "10", name: "Member server", icon: null }]],
    )
    // Members never reach manager functions, and member reads stay inside the member list
    await assert.rejects(
        f.t.query(api.dashboardViews.general, { sessionToken: admitted.sessionToken, serverId: "10" }),
        (error) => statusOf(error) === 403,
    )
    for (const serverId of ["11", "12"])
        await assert.rejects(f.view(admitted.sessionToken, serverId), (error) => statusOf(error) === 403)
    assert.deepEqual((await f.view(admitted.sessionToken)).menus, [])
    // Turning the picker on for server 11 shows it at the next sign-in refresh
    await f.manage({ type: "module", enabled: true }, "11")
    const refreshed = await f.t.action(api.dashboard.refresh, { sessionToken: admitted.sessionToken })
    assert.deepEqual(
        refreshed.memberServers?.map((server) => server.id),
        ["10", "11"],
    )
    // Manager writes renew the session without changing member access
    await f.t.mutation(internal.dashboard.renew, {
        sessionToken: admitted.sessionToken,
        user: { id: "20", name: "Synthetic member" },
        servers: [{ id: "13", name: "Managed", icon: null }],
    })
    assert.deepEqual(
        (await f.t.run((ctx) => ctx.db.query("dashboardSessions").collect()))[0]!.memberServers?.map(
            (server) => server.id,
        ),
        ["10", "11"],
    )
    // The member's token reaches Fluxer only for sign-in, never for server roles
    assert.equal(
        providerUrls.some((url) => url.includes("/v1/guilds/")),
        false,
    )
    // A disabled picker and a removed installation reject member requests on every request
    await f.manage({ type: "module", enabled: false }, "11")
    await assert.rejects(f.ask(admitted.sessionToken, { type: "lookup" }, "11"), (error) => statusOf(error) === 403)
    assert.equal((await f.installation("leave", "10")).status, 200)
    await assert.rejects(f.ask(admitted.sessionToken, { type: "lookup" }), (error) => statusOf(error) === 403)
    await assert.rejects(f.view(admitted.sessionToken), (error) => statusOf(error) === 403)
    const denied = await f.raw("/rolepicker/ready", {})
    assert.equal(denied.status, 403)
    assert.deepEqual(await denied.json(), { error: "Server not allowed", code: "NEONFLUX_SCOPE_DENIED" })
})

test("A manager of the server reads the member role picker and queues a request for their own roles", async () => {
    const f = await fixture()
    guilds = guilds.map((guild) => (guild.id === "10" ? { ...guild, permissions: "32" } : guild))
    await f.manage({ type: "module", enabled: true })
    await f.manage({ type: "menu-add", name: "colors", mode: "single" })
    const admitted = await f.admit()
    assert.ok(admitted.servers.some((server) => server.id === "10"))
    assert.deepEqual(
        (await f.view(admitted.sessionToken)).menus.map((menu) => menu.name),
        ["colors"],
    )
    const asked = await f.ask(admitted.sessionToken, { type: "lookup" })
    const jobs = (await f.view(admitted.sessionToken)).requests
    assert.deepEqual(
        jobs.map((job) => [job.id, job.state, job.operation]),
        [[asked.jobId, "queued", { type: "lookup" }]],
    )
    // Members are sent to the website once there is a role to choose, and no longer when it is off
    assert.deepEqual(await f.http("/rolepicker/offer", {}), { open: false })
    await f.manage({ type: "menu-role-add", name: "colors", roleIds: ["40"] })
    assert.deepEqual(await f.http("/rolepicker/offer", {}), { open: true })
    // The access lists and the module switch still apply to a manager
    await f.manage({ type: "module", enabled: false })
    assert.deepEqual(await f.http("/rolepicker/offer", {}), { open: false })
    await assert.rejects(f.ask(admitted.sessionToken, { type: "lookup" }), (error) => statusOf(error) === 403)
    await assert.rejects(f.view(admitted.sessionToken), (error) => statusOf(error) === 403)
})

test("Menus keep their limits, reject unsafe roles and share one revision between chat and the dashboard", async () => {
    const f = await fixture()
    guilds = guilds.map((guild) => (guild.id === "10" ? { ...guild, permissions: "32" } : guild))
    const settings = async () =>
        (await f.http("/rolepicker/settings", { actor: owner() })) as {
            revision: number
            settings: {
                enabled: boolean
                menus: Array<{
                    name: string
                    mode: string
                    description?: string
                    roleIds: string[]
                    display?: RolePickerRoleDisplay[]
                }>
            }
        }
    const names = async (menu: string) =>
        (await settings()).settings.menus.find((row) => row.name === menu)?.display?.map((role) => role.name)
    for (let index = 0; index < 10; index++) await f.manage({ type: "menu-add", name: `menu${index}`, mode: "multi" })
    assert.equal((await f.manageRequest({ type: "menu-add", name: "menu0", mode: "single" })).status, 409)
    await f.manage({
        type: "menu-role-add",
        name: "menu0",
        roleIds: Array.from({ length: 25 }, (_, index) => String(40 + index)),
    })
    const taken = await f.manageRequest({ type: "menu-role-add", name: "menu1", roleIds: ["40"] })
    assert.equal(taken.status, 409)
    // Staff read which role and which menu, however many menus there are
    assert.match(((await taken.json()) as { error: string }).error, /^Role 40 is already in the menu menu0/)
    // The shared self-service rules refuse roles above the bot, staff permissions and staff roles
    const unsafe = [
        snapshots("10", (role) => (role.roleId === "70" ? { ...role, botCanManage: false } : role)),
        snapshots("10", (role) => (role.roleId === "70" ? { ...role, permissions: "8" } : role)),
        snapshots("10", (role) => (role.roleId === "70" ? { ...role, permissions: String(1n << 28n) } : role)),
        snapshots("10", (role) => (role.roleId === "70" ? { ...role, actorCanManage: false } : role)),
    ]
    for (const roles of unsafe)
        assert.equal(
            (await f.manageRequest({ type: "menu-role-add", name: "menu1", roleIds: ["70"] }, "10", owner(), roles))
                .status,
            403,
        )
    assert.equal((await f.manageRequest({ type: "menu-role-add", name: "menu1", roleIds: ["10"] })).status, 403)
    assert.equal(
        (await f.manageRequest({ type: "menu-add", name: "other", mode: "multi" }, "10", member())).status,
        403,
    )
    await f.manage({ type: "menu-update", name: "menu1", mode: "single", description: "Pick one colour" })
    await f.manage({ type: "menu-role-remove", name: "menu0", roleIds: ["64"] })
    await f.manage({ type: "menu-remove", name: "menu9" })
    let current = await settings()
    assert.equal(current.revision, 14)
    assert.equal(current.settings.menus.length, 9)
    assert.deepEqual(
        current.settings.menus.find((menu) => menu.name === "menu1"),
        { name: "menu1", mode: "single", roleIds: [], description: "Pick one colour" },
    )
    assert.equal(current.settings.menus[0]!.roleIds.length, 24)
    // Each save stores the names the bot read for the menu roles only, as the member view's fallback
    assert.deepEqual(
        current.settings.menus[0]!.display,
        serverRoles().filter((role) => current.settings.menus[0]!.roleIds.includes(role.roleId)),
    )
    assert.equal(
        current.settings.menus.some((menu) => menu.display?.some((role) => ["90", "91"].includes(role.roleId))),
        false,
    )
    // The dashboard edits the same settings through a queued job that the bot executes with fresh native role snapshots
    const admitted = await f.admit(),
        sessionToken = admitted.sessionToken
    const queue = (operation: unknown, expectedConfigRevision: number, id: number) =>
        f.t.action(api.dashboardConfiguration.queue, {
            sessionToken,
            serverId: "10",
            family: "rolepicker",
            requestId: `00000000-0000-4000-8000-00000000010${id}`,
            expectedConfigRevision,
            operation,
        })
    const execute = (jobId: string, referenced: string[], roles?: RolesRoleSnapshot[]) =>
        f.t.mutation(internal.dashboardConfiguration.execute, {
            request: {
                serverId: "10",
                originServerId: "10",
                jobId,
                actorId: "20",
                managerAuthorized: true,
                observedAt: now,
                actor: member(),
                ...(roles ? { roles } : {}),
                display: serverRoles("New "),
                references: referenced.map((id) => ({ id, type: "role", serverId: "10", exists: true })),
            },
        })
    assert.deepEqual(await queue({ type: "module", enabled: true }, 0, 1), {
        queued: false,
        conflict: true,
        revision: 14,
    })
    const unsafeSave = await queue({ type: "menu-set", name: "menu1", mode: "single", roleIds: ["70"] }, 14, 2)
    await assert.rejects(
        execute(
            unsafeSave.jobId!,
            ["70"],
            snapshots("10", (role) => (role.roleId === "70" ? { ...role, permissions: "8" } : role)),
        ),
        (error) => statusOf(error) === 403,
    )
    await f.http("/dashboard-configuration/fail", { jobId: unsafeSave.jobId })
    const saved = await queue(
        { type: "menu-set", name: "menu1", mode: "single", description: "Colours", roleIds: ["70", "71"] },
        14,
        3,
    )
    assert.equal((await execute(saved.jobId!, ["70", "71"], snapshots())).job.state, "applied")
    const access = await queue(
        { type: "access-set", allowRoleIds: [], blockRoleIds: ["72"], allowUserIds: [], blockUserIds: ["21"] },
        15,
        4,
    )
    assert.equal((await execute(access.jobId!, ["72"])).job.state, "applied")
    current = await settings()
    assert.equal(current.revision, 16)
    assert.deepEqual(
        current.settings.menus.find((menu) => menu.name === "menu1"),
        {
            name: "menu1",
            mode: "single",
            roleIds: ["70", "71"],
            description: "Colours",
            display: [
                { roleId: "70", name: "New Role 70", color: 30 },
                { roleId: "71", name: "New Role 71", color: 31 },
            ],
        },
    )
    // Names refresh on every save, including saves that only change access lists
    assert.equal((await names("menu0"))?.[0], "New Role 40")
    const snapshot = await f.t.query(api.dashboardConfiguration.snapshot, {
        sessionToken,
        serverId: "10",
        family: "rolepicker",
    })
    assert.equal(snapshot.configRevision, 16)
    assert.deepEqual(snapshot.family === "rolepicker" && snapshot.data.access, {
        allowRoleIds: [],
        blockRoleIds: ["72"],
        allowUserIds: [],
        blockUserIds: ["21"],
    })
    // Chat sees the dashboard change and adds to the same lists without wall-clock rejection
    await f.manage(
        { type: "access-add", list: "allow", kind: "role", ids: ["73"] },
        "10",
        owner(),
        snapshots(),
        serverRoles("Chat "),
    )
    assert.deepEqual(((await settings()) as unknown as { access: unknown }).access, {
        allowRoleIds: ["73"],
        blockRoleIds: ["72"],
        allowUserIds: [],
        blockUserIds: ["21"],
    })
    assert.deepEqual(await names("menu1"), ["Chat Role 70", "Chat Role 71"])
    assert.equal((await f.manageRequest({ type: "access-add", list: "block", kind: "role", ids: ["10"] })).status, 400)
})

test("Menus hold 1,000 roles together across 100 menus, and a single-choice swap on a menu of all 1,000 fits one transaction", async () => {
    const f = await fixture()
    // The fixture's 40 roles, which members hold, and 960 more the server offers
    const ids = [
        ...snapshots().map((role) => role.roleId),
        ...Array.from({ length: 960 }, (_, index) => String(2000 + index)),
    ]
    const roles = ids.map((roleId) => ({ ...snapshots()[0]!, roleId }))
    const add = (name: string, roleIds: string[], offered = roles) =>
        f.manageRequest({ type: "menu-role-add", name, roleIds }, "10", owner(), offered, [])
    // A role the server offers that sits in no menu yet
    const spare = [{ ...snapshots()[0]!, roleId: "9999" }]
    await f.manage({ type: "module", enabled: true })
    for (let index = 0; index < 100; index++) await f.manage({ type: "menu-add", name: `menu${index}`, mode: "single" })
    assert.equal((await f.manageRequest({ type: "menu-add", name: "menu100", mode: "single" })).status, 429)
    for (let from = 0; from < 1000; from += 125)
        assert.equal((await add("menu0", ids.slice(from, from + 125))).status, 200)
    // The menus are full at 1,000 roles together
    assert.equal((await add("menu1", ["9999"], spare)).status, 400)
    await f.manage({ type: "menu-role-remove", name: "menu0", roleIds: [ids[999]!] })
    assert.equal((await add("menu1", ["9999"], spare)).status, 200)
    // Swapping in a single-choice menu of 999 roles considers each of them inside the backend's transaction limits
    const { sessionToken } = await f.admit()
    const claim = async (roleId: string, roleIds: string[]) =>
        f.run((await f.ask(sessionToken, { type: "claim", menu: "menu0", roleId })).jobId, roleIds)
    let result = await claim("40", [])
    assert.deepEqual([result.job.state, result.roleIds], ["applied", ["40"]])
    result = await claim("41", result.roleIds)
    assert.deepEqual([result.job.state, result.roleIds], ["applied", ["41"]])
})

test("The largest role picker the limits allow fits one backup segment", () => {
    // Every name and description at full length in three-byte characters, and 1,000 roles with the longest IDs
    const perMenu = ROLE_PICKER_ROLES / ROLE_PICKER_MENUS
    const settings = {
        enabled: true,
        menus: Array.from({ length: ROLE_PICKER_MENUS }, (_, menu) => {
            const roleIds = Array.from({ length: perMenu }, (_, index) =>
                String(9000000000000000000n + BigInt(menu * perMenu + index)),
            )
            return {
                name: `menu-${menu}`.padEnd(32, "x"),
                description: "\u20ac".repeat(200),
                mode: "single" as const,
                roleIds,
                display: roleIds.map((roleId) => ({ roleId, name: "\u20ac".repeat(100), color: 0xffffff })),
            }
        }),
    }
    assert.equal(Schema.is(RolePickerSettings)(settings), true)
    assert.ok(Buffer.byteLength(JSON.stringify(settings)) < BACKUP_RESTORE_LIMITS.segmentBytes)
    // One more menu or one more role is beyond the limits
    const [first, ...rest] = settings.menus
    for (const over of [
        [...settings.menus, { name: "extra", mode: "single" as const, roleIds: [] }],
        [{ ...first!, roleIds: [...first!.roleIds, "1"] }, ...rest],
    ])
        assert.equal(Schema.is(RolePickerSettings)({ ...settings, menus: over }), false)
})

test("Access lists hold 500 roles and 5,000 members each, within one bot request and half a backup segment", async () => {
    const f = await fixture()
    const id = (n: number) => String(1456074443980800000n + BigInt(n))
    const ids = (from: number, count: number) => Array.from({ length: count }, (_, index) => id(from + index))
    const lists = {
        allowRoleIds: ids(1, 500),
        blockRoleIds: ids(501, 500),
        allowUserIds: ids(10000, 5000),
        blockUserIds: ids(20000, 5000),
    }
    // The stored lists stay under half of one backup segment
    assert.ok(Buffer.byteLength(JSON.stringify(lists)) < BACKUP_RESTORE_LIMITS.segmentBytes / 2)
    // A website save sends a reference for each listed role and the names of up to 1,000 server roles
    const references = [...lists.allowRoleIds, ...lists.blockRoleIds].map((roleId) => ({
        id: roleId,
        type: "role",
        serverId: id(0),
        exists: true,
    }))
    const display = ids(1, 1000).map((roleId) => ({ roleId, name: "x".repeat(100), color: 0xffffff }))
    assert.ok(JSON.stringify({ references, display }).length < 262144 - 4096)
    const saved = await f.manage({ type: "access-set", ...lists }, "10", owner(), snapshots(), [])
    assert.equal(saved.access.blockUserIds.length, 5000)
    assert.equal(
        (
            await f.manageRequest(
                { type: "access-set", ...lists, blockUserIds: ids(20000, 5001) },
                "10",
                owner(),
                snapshots(),
                [],
            )
        ).status,
        400,
    )
})

test("Access lists let a block win, and an empty allow list admits everyone else", async () => {
    const f = await fixture()
    await f.manage({ type: "module", enabled: true })
    await f.manage({ type: "menu-add", name: "colors", mode: "multi" })
    await f.manage({ type: "menu-role-add", name: "colors", roleIds: ["40", "41"] })
    const { sessionToken } = await f.admit()
    const allowed = async (roleIds: string[]) => {
        const { jobId } = await f.ask(sessionToken, { type: "lookup" })
        assert.equal((await f.run(jobId, roleIds)).job.state, "applied")
        return (await f.view(sessionToken)).snapshot?.allowed
    }
    assert.equal(await allowed(["50"]), true)
    await f.manage({ type: "access-add", list: "allow", kind: "role", ids: ["51"] })
    assert.equal((await f.view(sessionToken)).snapshot?.allowed, false)
    assert.equal(await allowed(["51"]), true)
    await f.manage({ type: "access-add", list: "block", kind: "role", ids: ["52"] })
    assert.equal(await allowed(["51", "52"]), false)
    await f.manage({ type: "access-remove", list: "block", kind: "role", ids: ["52"] })
    await f.manage({ type: "access-add", list: "allow", kind: "user", ids: ["20"] })
    await f.manage({ type: "access-add", list: "block", kind: "user", ids: ["20"] })
    assert.equal(await allowed(["51"]), false)
    const { jobId } = await f.ask(sessionToken, { type: "claim", menu: "colors", roleId: "40" })
    const refused = await f.run(jobId, ["51"])
    assert.deepEqual(
        [refused.job.state, refused.job.error],
        ["failed", "You cannot use the role picker in this server"],
    )
    assert.equal(await f.t.run((ctx) => ctx.db.query("roleAttempts").first()), null)
})

test("Claims, drops and single-choice swaps use the shared role lifecycle and never strip roles they did not add", async () => {
    const f = await fixture()
    await f.manage({ type: "module", enabled: true })
    await f.manage({ type: "menu-add", name: "colors", mode: "single", description: "One colour" })
    await f.manage({ type: "menu-role-add", name: "colors", roleIds: ["40", "41"] })
    await f.manage({ type: "menu-add", name: "games", mode: "multi" })
    await f.manage({ type: "menu-role-add", name: "games", roleIds: ["45", "46"] })
    const { sessionToken } = await f.admit()
    const claim = async (menu: string, roleId: string, roleIds: string[], type: "claim" | "drop" = "claim") => {
        const { jobId } = await f.ask(sessionToken, { type, menu, roleId })
        assert.equal((await f.view(sessionToken)).requests.find((row) => row.id === jobId)?.state, "queued")
        return f.run(jobId, roleIds)
    }
    let result = await claim("colors", "40", [])
    assert.deepEqual([result.job.state, result.roleIds], ["applied", ["40"]])
    result = await claim("colors", "41", result.roleIds)
    assert.deepEqual([result.job.state, result.roleIds], ["applied", ["41"]])
    result = await claim("games", "45", result.roleIds)
    result = await claim("games", "46", result.roleIds)
    assert.deepEqual(result.roleIds, ["41", "45", "46"])
    result = await claim("games", "45", result.roleIds, "drop")
    assert.deepEqual([result.job.state, result.roleIds], ["applied", ["41", "46"]])
    // The website shows the selections from the member's latest read
    const shown = await f.view(sessionToken)
    assert.deepEqual(shown.snapshot?.roleIds, ["41", "46"])
    assert.deepEqual(
        shown.requests.map((row) => row.state),
        ["applied", "applied", "applied", "applied", "applied"],
    )
    // A role the member got elsewhere is never removed by a drop, and a swap refuses to strip it
    const manual = await claim("colors", "40", ["41", "46", "40"], "drop")
    assert.deepEqual(
        [manual.job.state, manual.job.error, manual.roleIds],
        ["failed", "Someone else gave you this role, so only staff can remove it", ["41", "46", "40"]],
    )
    const blocked = await claim("colors", "41", ["46", "40"])
    assert.equal(blocked.job.state, "failed")
    assert.match(blocked.job.error!, /Ask a moderator to remove it first/)
    // An uncertain native outcome fails the request and is never retried
    const { jobId } = await f.ask(sessionToken, { type: "claim", menu: "games", roleId: "45" })
    const uncertain = await f.run(jobId, ["46"], "uncertain")
    assert.deepEqual(
        [uncertain.job.state, uncertain.job.error],
        [
            "failed",
            "Fluxer did not confirm the role change, and it is never retried automatically. Check your roles before trying again",
        ],
    )
    const attempts = await f.t.run((ctx) => ctx.db.query("roleAttempts").collect())
    assert.ok(attempts.every((row) => row.consumerKey.startsWith("picker:")))
    assert.equal(attempts.filter((row) => row.sourceId === `picker_${jobId}`).length, 1)
})

test("Roles picked by reaction in chat and on the website are one choice, and the latest one counts", async () => {
    const f = await fixture()
    await f.manage({ type: "module", enabled: true })
    await f.manage({ type: "menu-add", name: "system", mode: "single" })
    await f.manage({ type: "menu-role-add", name: "system", roleIds: ["40", "41"] })
    const mappings = [
        ["🐧", "40"],
        ["🪟", "41"],
    ].map(([emoji, roleId]) => ({
        emoji: emoji!,
        roleId: roleId!,
        prerequisiteRoleIds: [],
        exclusionRoleIds: [],
    }))
    await f.t.run(async (ctx) => {
        await ctx.db.insert("roleSettings", {
            serverId: "10",
            config: {
                panelsEnabled: true,
                verificationEnabled: false,
                autoroleEnabled: false,
                humansOnly: true,
                autoroleIds: [],
                revision: 1,
            },
            dashboardRevision: 0,
            nextPanelRevision: 2,
        })
        await ctx.db.insert("rolePanels", {
            serverId: "10",
            name: "system",
            kind: "reaction",
            revision: 1,
            enabled: true,
            exclusive: true,
            mappings,
            withdrawing: false,
            published: {
                revision: 1,
                mappings,
                exclusive: true,
                messageId: "700",
                channelId: "600",
                postNo: 1,
                postGeneration: 1,
                publishedAt: now - 1000,
                content: { content: "Synthetic panel" },
                botId: "999",
            },
        })
    })
    const { sessionToken } = await f.admit()
    let source = 0
    /** What the bot does once the member's reactions on the panel are these */
    const react = async (roleIds: string[], ...presentEmojis: string[]) => {
        const sourceId = `reaction_${String(++source).padStart(32, "0")}`,
            createdAt = now
        let current = [...roleIds],
            continuationAttemptId: string | undefined
        for (let step = 0; step < 4; step++) {
            const { grant } = (await f.http("/roles/evaluate", {
                sourceId,
                createdAt,
                context: context(current),
                operation: {
                    type: "reaction",
                    name: "system",
                    revision: 1,
                    messageId: "700",
                    presentEmojis,
                    panelVerified: true,
                },
                ...(continuationAttemptId ? { continuationAttemptId } : {}),
            })) as { grant?: RolesGrant }
            if (!grant) break
            const { attemptId, ownershipId, generation } = grant,
                binding = { attemptId, ownershipId, generation, sourceId, claimToken: "c".repeat(32) }
            await f.http("/roles/dispatch", { ...binding, context: context(current) })
            await f.http("/roles/outcome", { ...binding, outcome: "succeeded" })
            current = grant.action === "add" ? [...current, grant.roleId] : current.filter((id) => id !== grant.roleId)
            continuationAttemptId = attemptId
        }
        return current
    }
    const pick = async (type: "claim" | "drop", roleId: string, roleIds: string[]) => {
        const done = await f.run((await f.ask(sessionToken, { type, menu: "system", roleId })).jobId, roleIds)
        assert.deepEqual([done.job.state, done.job.error], ["applied", undefined])
        return done.roleIds
    }
    /** Who reacted for a role on the panel and still waits for it, as far as the bot can tell after it was away */
    const missed = async (roleId: string) =>
        (
            (await f.http("/roles/reaction-jobs", {
                operation: {
                    type: "unhandled",
                    messageId: "700",
                    roleId,
                    members: ["20", "21"].map((userId) => ({ userId, joinedAt: context([]).joinedAt })),
                },
            })) as { userIds: string[] }
        ).userIds
    // Picked in chat, changed on the website, and the reaction that still says otherwise takes nothing when it goes
    let held = await react([], "🐧")
    assert.deepEqual(held, ["40"])
    held = await pick("claim", "41", held)
    assert.deepEqual(held, ["41"])
    // A reaction the bot could not take off is no new pick once it looks again
    assert.deepEqual(await missed("40"), ["21"])
    held = await react(held)
    assert.deepEqual(held, ["41"])
    // Picked on the website, changed in chat, then dropped on the website
    held = await react(held, "🐧")
    assert.deepEqual(held, ["40"])
    held = await pick("drop", "40", held)
    assert.deepEqual(held, [])
    assert.deepEqual(await missed("40"), ["21"])
    // Picked in both places, and the reaction taken off
    held = await react(await pick("claim", "40", held), "🐧")
    assert.deepEqual(held, ["40"])
    assert.deepEqual(await react(held), [])
})

test("A role change Fluxer refused and one its limit held back read differently, and both can be asked for again", async () => {
    const f = await fixture()
    await f.manage({ type: "module", enabled: true })
    await f.manage({ type: "menu-add", name: "games", mode: "multi" })
    await f.manage({ type: "menu-role-add", name: "games", roleIds: ["45"] })
    const { sessionToken } = await f.admit()
    const claim = async (...rest: Parameters<typeof f.run> extends [string, ...infer R] ? R : never) =>
        (await f.run((await f.ask(sessionToken, { type: "claim", menu: "games", roleId: "45" })).jobId, ...rest)).job
    assert.match((await claim([], "failed")).error!, /refused.*ranks above/)
    assert.match((await claim([], "failed", serverRoles(), true)).error!, /Try again shortly/)
    assert.equal((await claim([])).state, "applied")
})

test("A role deleted in Fluxer leaves the member page at the next look, and asking for it before says why", async () => {
    const f = await fixture()
    await f.manage({ type: "module", enabled: true })
    await f.manage({ type: "menu-add", name: "games", mode: "multi" })
    await f.manage({ type: "menu-role-add", name: "games", roleIds: ["45", "46"] })
    const { sessionToken } = await f.admit()
    const without = (...deleted: string[]) => serverRoles().filter((role) => !deleted.includes(role.roleId))
    const offered = async () => (await f.view(sessionToken)).menus[0]!.roleIds
    await f.run((await f.ask(sessionToken, { type: "lookup" })).jobId, [], "succeeded", without("46"))
    assert.deepEqual(await offered(), ["45"])
    // The other one goes while the page still shows it
    const late = await f.ask(sessionToken, { type: "claim", menu: "games", roleId: "45" })
    assert.match((await f.run(late.jobId, [], "succeeded", without("45", "46"))).job.error!, /was deleted/)
    assert.deepEqual(await offered(), [])
    // A role staff add meanwhile shows at once, although the last look is older
    await f.manage({ type: "menu-role-add", name: "games", roleIds: ["47"] })
    assert.deepEqual(await offered(), ["47"])
})

test("An administrator's reconcile after the dispatch window unblocks a role whose change was not confirmed", async () => {
    const f = await fixture()
    await f.manage({ type: "module", enabled: true })
    await f.manage({ type: "menu-add", name: "games", mode: "multi" })
    await f.manage({ type: "menu-role-add", name: "games", roleIds: ["45"] })
    const { sessionToken } = await f.admit()
    const first = await f.ask(sessionToken, { type: "claim", menu: "games", roleId: "45" })
    assert.equal((await f.run(first.jobId, [], "uncertain")).job.state, "failed")
    now += 190001
    // Without a recorded observation the role stays blocked, however long the member waits
    const blocked = await f.run((await f.ask(sessionToken, { type: "claim", menu: "games", roleId: "45" })).jobId, [])
    assert.equal(blocked.job.error, "An earlier change to this role is still unconfirmed. Ask a moderator to check it")
    const attempt = (await f.t.run((ctx) => ctx.db.query("roleAttempts").first()))!
    await f.http("/roles/reconcile", {
        messageId: "9001",
        createdAt: now,
        actor: owner(),
        attemptId: attempt._id,
        generation: attempt.generation,
        observation: {
            originServerId: "10",
            observedAt: now,
            userId: "20",
            joinedAt: "2023-11-14T22:13:19.000Z",
            roleId: "45",
            present: false,
        },
    })
    const next = await f.run((await f.ask(sessionToken, { type: "claim", menu: "games", roleId: "45" })).jobId, [])
    assert.deepEqual([next.job.state, next.roleIds], ["applied", ["45"]])
})

test("Lookups store role IDs and menu role names for ten minutes, and requests keep IDs and outcomes for one day", async () => {
    const f = await fixture()
    await f.manage({ type: "module", enabled: true })
    await f.manage({ type: "menu-add", name: "colors", mode: "multi" })
    await f.manage({ type: "menu-role-add", name: "colors", roleIds: ["40", "41"] })
    const { sessionToken } = await f.admit()
    // Without queued requests the work dispatcher wakes nothing, and a queued request wakes its server's dashboard worker
    assert.deepEqual(await f.dueDashboard(), [])
    const { jobId } = await f.ask(sessionToken, { type: "lookup" })
    assert.deepEqual(await f.dueDashboard(), ["10"])
    // The bot sends every server role it read. Only names of menu roles are kept, never roles outside the menus
    assert.equal((await f.run(jobId, ["40", "50", "90"], "succeeded", serverRoles("Fresh "))).job.state, "applied")
    assert.deepEqual(await f.dueDashboard(), [])
    const rows = await f.t.run((ctx) => ctx.db.query("rolePickerSnapshots").collect())
    const menuNames = [
        { roleId: "40", name: "Fresh Role 40", color: 0 },
        { roleId: "41", name: "Fresh Role 41", color: 1 },
    ]
    assert.deepEqual(
        rows.map((row) => [row.userId, row.roleIds, row.roles, row.expiresAt - row.observedAt]),
        [["20", ["40", "50", "90"], menuNames, 600000]],
    )
    const viewed = await f.view(sessionToken)
    assert.deepEqual([viewed.snapshot?.roleIds, viewed.snapshot?.roles], [["40"], menuNames])
    // The names stored with the menu stay as the fallback, and the member's token never reads server roles
    assert.deepEqual(viewed.menus[0]!.display, [
        { roleId: "40", name: "Role 40", color: 0 },
        { roleId: "41", name: "Role 41", color: 1 },
    ])
    assert.equal(JSON.stringify(viewed).includes("Hidden staff"), false)
    assert.equal(
        providerUrls.some((url) => url.includes("/v1/guilds/")),
        false,
    )
    // Removing a role from the menu removes its name from the member view at once
    await f.manage({ type: "menu-role-remove", name: "colors", roleIds: ["41"] })
    assert.deepEqual((await f.view(sessionToken)).snapshot?.roles, [menuNames[0]])
    // An open dashboard tab refreshes its sign-in every four minutes. The snapshot is gone once ten minutes pass
    for (const step of [4, 4, 2]) {
        now += step * MINUTE
        await f.t.action(api.dashboard.refresh, { sessionToken })
    }
    assert.equal((await f.view(sessionToken)).snapshot, null)
    await f.t.finishAllScheduledFunctions(() => currentTest!.mock.timers.tick(MINUTE))
    assert.deepEqual(await f.t.run((ctx) => ctx.db.query("rolePickerSnapshots").collect()), [])
    const job = (await f.t.run((ctx) => ctx.db.query("dashboardConfigurationJobs").collect()))[0]!
    assert.deepEqual(Object.keys(job).sort(), [
        "_creationTime",
        "_id",
        "actorId",
        "cleanupAt",
        "createdAt",
        "expectedConfigRevision",
        "expiresAt",
        "family",
        "operation",
        "requestId",
        "serverId",
        "sessionId",
        "state",
    ])
    assert.deepEqual(
        [job.state, job.operation, job.cleanupAt - job.createdAt],
        ["applied", { type: "lookup" }, 86400000],
    )
    // An unanswered request fails at its deadline instead of waiting for the bot
    const late = await f.ask(sessionToken, { type: "lookup" })
    assert.deepEqual(await f.dueDashboard(), ["10"])
    now += 2 * MINUTE
    // An expired request wakes nothing, as the bot's ready route would skip it
    assert.deepEqual([await f.dueDashboard(), (await f.http("/rolepicker/ready", {})).jobs], [[], []])
    await f.t.finishAllScheduledFunctions(() => currentTest!.mock.timers.tick(MINUTE))
    const expired = (await f.t.run((ctx) => ctx.db.get(late.jobId as never))) as { state: string; error: string }
    assert.deepEqual(
        [expired.state, expired.error],
        ["failed", "The bot did not handle this request in time. Try again"],
    )
    // The shared dashboard job cleanup removes the record after one day
    now = job.cleanupAt
    await f.t.mutation(internal.dashboardConfiguration.cleanup, { id: job._id })
    assert.equal(await f.t.run((ctx) => ctx.db.get(job._id)), null)
})

test("Roles that change elsewhere reach the page while its read is fresh, and nothing is kept for anyone else", async () => {
    const f = await fixture()
    await f.manage({ type: "module", enabled: true })
    await f.manage({ type: "menu-add", name: "colors", mode: "multi" })
    await f.manage({ type: "menu-role-add", name: "colors", roleIds: ["40", "41"] })
    const { sessionToken } = await f.admit()
    const rows = () => f.t.run((ctx) => ctx.db.query("rolePickerSnapshots").collect())
    await f.http("/rolepicker/observe", { userId: "20", roleIds: ["40"] })
    assert.deepEqual(await rows(), [], "nobody looks at the page")
    const { jobId } = await f.ask(sessionToken, { type: "lookup" })
    await f.http("/rolepicker/start", { jobId, actorId: "20", context: context(["40"]) })
    const before = (await f.view(sessionToken)).snapshot!
    assert.deepEqual(before.roleIds, ["40"])
    await f.http("/rolepicker/observe", { userId: "20", roleIds: ["41", "99"] })
    const after = (await f.view(sessionToken)).snapshot!
    assert.deepEqual(after.roleIds, ["41"], "only roles of the menus")
    assert.equal(after.expiresAt, before.expiresAt)
})

test("Member requests are rate limited per member and bounded per server", async () => {
    const f = await fixture()
    await f.manage({ type: "module", enabled: true })
    await f.manage({ type: "menu-add", name: "colors", mode: "multi" })
    await f.manage({ type: "menu-role-add", name: "colors", roleIds: ["40"] })
    const { sessionToken } = await f.admit()
    const settle = async (jobId: string) => f.http("/rolepicker/fail", { jobId })
    for (let index = 0; index < ROLE_PICKER_RATE; index++)
        await settle(
            (await f.ask(sessionToken, { type: index % 2 ? "drop" : "claim", menu: "colors", roleId: "40" })).jobId,
        )
    await assert.rejects(
        f.ask(sessionToken, { type: "claim", menu: "colors", roleId: "40" }),
        (error) => statusOf(error) === 429,
    )
    // Lookups have their own allowance, so a busy member can still refresh what they hold
    await settle((await f.ask(sessionToken, { type: "lookup" })).jobId)
    await assert.rejects(
        f.ask(sessionToken, { type: "claim", menu: "colors", roleId: "41" }),
        (error) => statusOf(error) === 400,
    )
    now += MINUTE + 1
    await f.t.action(api.dashboard.refresh, { sessionToken })
    for (let index = 0; index < ROLE_PICKER_PENDING; index++)
        await f.ask(sessionToken, { type: "claim", menu: "colors", roleId: "40" })
    // The page sees every request that waits, so none of its own gets out of sight
    assert.equal(
        (await f.view(sessionToken)).requests.filter((job) => job.state === "queued").length,
        ROLE_PICKER_PENDING,
    )
    await assert.rejects(
        f.ask(sessionToken, { type: "claim", menu: "colors", roleId: "40" }),
        (error) => statusOf(error) === 429,
    )
    // Other members' queued requests fill the server queue
    const session = (await f.t.run((ctx) => ctx.db.query("dashboardSessions").collect()))[0]!
    now += 1
    await f.t.run(async (ctx) => {
        for (let index = 0; index < ROLE_PICKER_QUEUE; index++)
            await ctx.db.insert("dashboardConfigurationJobs", {
                serverId: "10",
                family: "member",
                actorId: String(500 + index),
                sessionId: session._id,
                requestId: `synthetic-${index}`,
                expectedConfigRevision: 0,
                operation: { type: "lookup" },
                state: "queued",
                createdAt: now,
                expiresAt: now + 120000,
                cleanupAt: now + 86400000,
            })
    })
    const ready = async (limit?: number) =>
        ((await f.http("/rolepicker/ready", limit ? { limit } : {})) as { jobs: RolePickerJob[] }).jobs
    // A bot from before the limit was named gets a page it can read
    assert.equal((await ready()).length, 4)
    let waiting = await ready(ROLE_PICKER_PAGE)
    assert.equal(waiting.length, ROLE_PICKER_PAGE)
    while (waiting.some((job) => job.actorId === "20")) {
        for (const job of waiting.filter((row) => row.actorId === "20")) await settle(job.id)
        waiting = await ready(ROLE_PICKER_PAGE)
    }
    await assert.rejects(
        f.ask(sessionToken, { type: "lookup" }),
        (error: unknown) =>
            statusOf(error) === 429 && /busy/.test(String((error as ConvexError<{ error: string }>).data.error)),
    )
    // Manager configuration jobs ignore the member queue
    const configuration = (await f.http("/dashboard-configuration/ready", {})) as { jobs: unknown[] }
    assert.deepEqual(configuration.jobs, [])
})
