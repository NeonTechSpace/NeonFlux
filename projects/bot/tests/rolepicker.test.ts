import assert from "node:assert/strict"
import test from "node:test"
import type { RolesEvaluateRequest, RolesOutcomeRequest, RolesReconcileRequest } from "@neonflux/contracts/roles"
import type { ServiceWork } from "@neonflux/contracts/service"
import type { RolesMemberContext } from "@neonflux/contracts/shared"
import type {
    RolePickerCompleteRequest,
    RolePickerJob,
    RolePickerManageRequest,
    RolePickerMemberOperation,
    RolePickerRoleDisplay,
    RolePickerStartRequest,
    RolePickerStartResult,
    RolePickerState,
} from "@neonflux/contracts/role-picker"
import type {
    DashboardConfigurationExecuteRequest,
    DashboardConfigurationReadyJob,
} from "@neonflux/contracts/dashboard"
import { Permissions } from "@neontechspace/fluxerly/effect"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Redacted, type Types } from "effect"
import { TestClock } from "effect/testing"
import { createBotOptions } from "../src/bot.ts"
import { processDashboardConfigurationPass } from "../src/dashboard-configuration.ts"
import {
    createRolePickerStore,
    rolePickerErrorMessage,
    RolePickerStoreError,
    type RolePickerStore,
} from "../src/rolepicker-store.ts"
import { processRolePickerPass } from "../src/rolepicker-worker.ts"
import { parseServerScope } from "@neonflux/contracts/service"
import { workKinds } from "../src/work-dispatcher.ts"
import { fakeClient, mockBackend, quietSignal } from "./backend-fake.ts"
import { platform, token } from "./moderation-fixture.ts"
import { rolesBoundary, uncertainClaim } from "./roles-fixture.ts"
import { nativeRoles, savedPanel } from "./roles-native-fixture.ts"
import { shown } from "./shown.ts"

test("Member requests run only after the work dispatcher wakes a server's dashboard worker, and idle servers make no role picker requests", async () => {
    const serverA = "1100000000000000001",
        serverB = "1100000000000000002",
        memberId = "1100000000000000077"
    const seen: { path: string; server: string | undefined; body: Record<string, unknown> }[] = [],
        waiters = new Map<string, () => void>()
    const called = (path: string, server: string) =>
        new Promise<void>((resolve) => {
            if (seen.some((row) => row.path === path && row.server === server)) resolve()
            else waiters.set(`${path} ${server}`, resolve)
        })
    let release!: (value: ServiceWork) => void,
        polls = 0
    const firstPoll = new Promise<ServiceWork>((resolve) => {
        release = resolve
    })
    const noWork = Object.fromEntries(workKinds.map((kind) => [kind, []])) as unknown as ServiceWork["kinds"]
    const job: RolePickerJob = {
        id: "synthetic_member_lookup",
        actorId: memberId,
        operation: { type: "lookup" },
        state: "queued",
        createdAt: 1,
        expiresAt: Number.MAX_SAFE_INTEGER,
    }
    const client = fakeClient(async (call) => {
        const { path } = call,
            body = call.body as Record<string, unknown>,
            server = call.serverId
        seen.push({ path, server, body })
        waiters.get(`${path} ${server}`)?.()
        if (path === "/service/scope") return { mode: "multi" }
        if (path === "/service/installations/list") return { serverIds: [serverA, serverB], nextCursor: null }
        if (path === "/service/work")
            return polls++ === 0 ? await firstPoll : { kinds: noWork, cursor: null, nextDueIn: null }
        if (path === "/publishing/observe" || path === "/roles/observe") return { uncertainAttempts: 0 }
        if (path === "/roles/reaction-jobs") return { type: "jobs", jobs: [] }
        if (path === "/moderation/gate")
            return {
                allowed: true,
                defcon: 3,
                messageProtectionEnabled: false,
                joinProtectionEnabled: false,
                botMessageProtectionEnabled: false,
            }
        if (path === "/afk/observe") return { cleared: false, statuses: [] }
        if (path === "/rolepicker/ready") return { jobs: [job] }
        if (path === "/rolepicker/start") return { proceed: false, job: { ...job, state: "applied" } }
        // Manager dashboard passes fail here, which must not hold back member requests
        return Response.json({ error: "Backend unavailable" }, { status: 503 })
    }, quietSignal)
    const backend = { url: "https://synthetic.invalid", secret: Redacted.make("synthetic-secret"), client }
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({
                            token: Redacted.make("synthetic-token"),
                            scope: parseServerScope({ NEONFLUX_SERVER_MODE: "multi" }),
                            backend,
                        }),
                    ),
                    f = bot.fixtures
                const botRole = f.role({ position: 20, permissions: Permissions.Administrator.toString() })
                bot.rest.respond("GET /users/@me/guilds", (request) => ({
                    body: request.query.after ? [] : [serverA, serverB].map((id) => f.guild({ id })),
                }))
                bot.rest.respond("GET /guilds/:id", (request) => ({
                    body: f.guild({ id: request.path.split("/")[2], owner_id: f.nextId() }),
                }))
                bot.rest.respond("GET /guilds/:id/roles", (request) => ({
                    body: [f.role({ id: request.path.split("/")[2], permissions: "0" }), botRole],
                }))
                bot.rest.respond("GET /guilds/:id/members/:id", (request) => {
                    const userId = request.path.split("/")[4]!
                    return {
                        body: f.member({
                            user: userId === f.ids.bot ? f.botUser() : f.user({ id: userId }),
                            roles: userId === f.ids.bot ? [botRole.id] : [],
                            communication_disabled_until: null,
                        }),
                    }
                })
                yield* bot.ready()
                for (const guild_id of [serverA, serverB]) {
                    yield* bot.emit("MESSAGE_CREATE", f.message({ content: "!ping", guild_id }))
                    yield* bot.idle()
                }
                // Started runtimes with no reported work make no role picker requests
                assert.equal(
                    seen.some((row) => row.path.startsWith("/rolepicker/")),
                    false,
                )
                release({ kinds: { ...noWork, dashboard: [serverA] }, cursor: null, nextDueIn: null })
                yield* Effect.promise(() => called("/rolepicker/start", serverA))
                const start = seen.find((row) => row.path === "/rolepicker/start")!
                assert.deepEqual(
                    [
                        start.body.jobId,
                        (start.body.context as RolesMemberContext).userId,
                        (start.body.context as RolesMemberContext).originServerId,
                    ],
                    [job.id, memberId, serverA],
                )
                assert.equal(
                    (start.body.display as RolePickerRoleDisplay[]).some((role) => role.roleId === botRole.id),
                    true,
                )
                assert.equal(
                    seen.some((row) => row.server === serverB && row.path.startsWith("/rolepicker/")),
                    false,
                )
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

// An in-memory backend boundary that keeps the chat operations and member request results it receives
function pickerBoundary(
    jobs: RolePickerJob[] = [],
    start: (input: RolePickerStartRequest, job: RolePickerJob) => RolePickerStartResult | "fail" = (_, job) => ({
        proceed: job.operation.type !== "lookup",
        job,
    }),
) {
    const state: Types.DeepMutable<RolePickerState> = {
        revision: 0,
        settings: { enabled: false, menus: [] },
        access: { allowRoleIds: [], blockRoleIds: [], allowUserIds: [], blockUserIds: [] },
    }
    const manages: RolePickerManageRequest[] = [],
        started: RolePickerStartRequest[] = [],
        completed: RolePickerCompleteRequest[] = [],
        failed: string[] = []
    const store: RolePickerStore = {
        manage: (input) =>
            Effect.sync(() => {
                manages.push(structuredClone(input))
                const op = input.operation,
                    menu = "name" in op ? state.settings.menus.find((row) => row.name === op.name) : undefined
                if (op.type === "module") state.settings.enabled = op.enabled
                if (op.type === "menu-add")
                    state.settings.menus.push({
                        name: op.name,
                        mode: op.mode,
                        roleIds: [],
                        ...(op.description ? { description: op.description } : {}),
                    })
                if (op.type === "menu-update" && menu && op.mode) menu.mode = op.mode
                if (op.type === "menu-role-add" && menu) menu.roleIds.push(...op.roleIds)
                if (op.type === "access-add")
                    state.access[`${op.list}${op.kind === "role" ? "RoleIds" : "UserIds"}`].push(...op.ids)
                state.revision++
                return structuredClone(state)
            }),
        settings: () => Effect.sync(() => structuredClone(state)),
        offer: () => Effect.sync(() => ({ open: state.settings.enabled })),
        ready: () => Effect.sync(() => ({ jobs: jobs.splice(0) })),
        start: (input) =>
            Effect.suspend(() => {
                started.push(structuredClone(input))
                const result = start(input, {
                    id: input.jobId,
                    actorId: input.actorId,
                    operation: { type: "lookup" },
                    state: "queued",
                    createdAt: 0,
                    expiresAt: Number.MAX_SAFE_INTEGER,
                    ...knownJobs.get(input.jobId),
                })
                return result === "fail"
                    ? Effect.fail(new RolePickerStoreError({ operation: "start", status: 503 }))
                    : Effect.succeed(result)
            }),
        complete: (input) =>
            Effect.sync(() => {
                completed.push(structuredClone(input))
                return { job: { ...knownJobs.get(input.jobId)!, state: "applied" as const } }
            }),
        fail: (input) =>
            Effect.sync(() => {
                failed.push(input.jobId)
                return null
            }),
        observe: () => Effect.succeed(null),
    }
    const knownJobs = new Map(jobs.map((job) => [job.id, job]))
    return { store, state, manages, started, completed, failed }
}
const job = (id: string, actorId: string, operation: RolePickerMemberOperation): RolePickerJob => ({
    id,
    actorId,
    operation,
    state: "queued",
    createdAt: 1,
    expiresAt: Number.MAX_SAFE_INTEGER,
})

test("Role picker commands configure menus and access lists for administrators and refuse other members", async () => {
    const b = pickerBoundary(),
        serverId = createFixtures().ids.guild
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const runtime = yield* createTestBot(createBotOptions({ token, serverId }, { rolePicker: b.store })),
                    f = runtime.fixtures
                const p = platform(runtime, {
                    actorOwner: false,
                    actorPermissions: Permissions.ViewChannel | Permissions.SendMessages,
                    botPermissions: Permissions.ManageRoles | Permissions.ViewChannel | Permissions.SendMessages,
                })
                yield* runtime.ready()
                const send = (content: string) =>
                    runtime.emit("MESSAGE_CREATE", f.message({ content })).pipe(Effect.andThen(runtime.idle()))
                // Text replies as their content, and cards as their embed title and fields
                const replies = () =>
                    p.replies.requests().map((row) => {
                        const body = row.body as {
                            content?: string
                            embeds?: {
                                title: string
                                description?: string
                                fields?: { name: string; value: string }[]
                                footer?: { text: string }
                            }[]
                        }
                        return body.content ?? body.embeds![0]!
                    })
                yield* send("!rolepicker on")
                assert.deepEqual(replies(), ["Only the server owner or an administrator can manage the role picker"])
                assert.equal(b.manages.length, 0)
                // An Administrator role makes the same member a role picker manager
                const adminRole = f.role({ position: 15, permissions: Permissions.Administrator.toString() })
                p.rolesRoute.remove()
                runtime.rest.respond("GET /guilds/:id/roles", { body: [...p.roles, adminRole] })
                p.actor.remove()
                runtime.rest.respond(`GET /guilds/${serverId}/members/${f.ids.user}`, {
                    body: f.member({ roles: [p.actorRole.id, adminRole.id], communication_disabled_until: null }),
                })
                const blocked = f.nextId()
                for (const command of [
                    "!rolepicker on",
                    '!rolepicker menu add Colors single "Pick one colour"',
                    `!rolepicker menu role add colors <@&${p.targetRole.id}>`,
                    `!rolepicker menu role add colors <@&${p.botRole.id}>`,
                    `!rolepicker access block user <@${blocked}>`,
                    `!rolepicker access allow role ${f.nextId()}`,
                    "!rolepicker menu set colors mode multi",
                    "!rolepicker menu list",
                    "!rolepicker menu show colors",
                    "!rolepicker menu show shapes",
                    "!rolepicker menu shuffle",
                ])
                    yield* send(command)
                assert.deepEqual(
                    b.manages.map((row) => row.operation),
                    [
                        { type: "module", enabled: true },
                        { type: "menu-add", name: "colors", mode: "single", description: "Pick one colour" },
                        { type: "menu-role-add", name: "colors", roleIds: [p.targetRole.id] },
                        { type: "access-add", list: "block", kind: "user", ids: [blocked] },
                        { type: "menu-update", name: "colors", mode: "multi" },
                    ],
                )
                // Menu roles carry fresh native snapshots for the shared role safety rules
                // Only the added roles' snapshots, which keep the request small on a server with many roles
                assert.deepEqual(
                    b.manages[2]!.roles?.map((role) => [role.roleId, role.botCanManage]),
                    [[p.targetRole.id, true]],
                )
                assert.equal(
                    b.manages.every((row) => row.actor.isAdministrator && row.actor.originServerId === serverId),
                    true,
                )
                // Every save carries the server's current role names from the bot's own read, without the everyone role
                assert.equal(
                    b.manages.every(
                        (row) =>
                            row.display?.some(
                                (role) => role.roleId === p.targetRole.id && role.name === p.targetRole.name,
                            ) && !row.display.some((role) => role.roleId === serverId),
                    ),
                    true,
                )
                const accent = { color: 0x5560e6 }
                assert.deepEqual(replies().slice(1), [
                    "Role picker on. Members choose roles on the website",
                    "Menu colors added with single choice. Add its roles with `!rolepicker menu role add colors @roles`",
                    `Added <@&${p.targetRole.id}> to menu colors, which has 1 role now`,
                    `Move the NeonFlux role above <@&${p.botRole.id}>`,
                    `Added <@${blocked}> to the block list for the role picker`,
                    "Name existing roles of this server. Leave the allow list empty for everyone instead of using the everyone role",
                    "Menu colors is multiple choice now",
                    {
                        ...accent,
                        title: "Role picker menus",
                        description: "**colors** Multiple choice, 1 role\nShow one with `!rolepicker menu show <name>`",
                    },
                    {
                        ...accent,
                        title: "Menu colors",
                        description: "Pick one colour",
                        fields: [
                            { name: "Mode", value: "Multiple choice" },
                            { name: "Roles", value: `<@&${p.targetRole.id}>` },
                        ],
                        footer: { text: "1 role" },
                    },
                    "No menu is named shapes. Check !rolepicker menu list",
                    'Use !rolepicker menu list [next], show <name> [next], add <name> single|multi ["description"], remove <name>, set <name> mode single|multi, set <name> description "text"|none, or role add|remove <name> @roles...',
                ])
                assert.equal(
                    p.replies
                        .requests()
                        .every(
                            (row) =>
                                (row.body as { allowed_mentions?: { parse?: unknown[] } }).allowed_mentions?.parse
                                    ?.length === 0,
                        ),
                    true,
                )
                assert.equal(runtime.failures().length, 0)
            }),
        ),
    )
})

test("Role picker replies stay short at their limits: menus page at 20 with one line each, menu roles and access lists page at 10 and the access card shows counts", async () => {
    const b = pickerBoundary(),
        serverId = createFixtures().ids.guild
    const ids = (list: number, count: number) =>
        Array.from({ length: count }, (_, index) => String(1200000000000000000n + BigInt(list * 1000 + index)))
    b.state.settings.menus.push(
        ...Array.from({ length: 21 }, (_, index) => ({
            name: `menu-${index + 1}`,
            mode: "single" as const,
            roleIds: ids(index + 1, 25),
        })),
    )
    b.state.access.allowRoleIds.push(...ids(20, 100))
    b.state.access.allowUserIds.push(...ids(21, 100))
    b.state.access.blockRoleIds.push(...ids(22, 3))
    b.state.access.blockUserIds.push(...ids(23, 12))
    const roles = (list: number, from: number, to: number) =>
        ids(list, to)
            .slice(from)
            .map((id) => `<@&${id}>`)
            .join(", ")
    const users = (list: number, from: number, to: number) =>
        ids(list, to)
            .slice(from)
            .map((id) => `<@${id}>`)
            .join(", ")
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const runtime = yield* createTestBot(createBotOptions({ token, serverId }, { rolePicker: b.store })),
                    f = runtime.fixtures
                const p = platform(runtime)
                // The roles shown exist, except the blocked ones, which were deleted since
                runtime.rest.respond("GET /guilds/:id/roles", {
                    body: [...p.roles, ...[...ids(1, 25), ...ids(20, 100)].map((id) => f.role({ id }))],
                })
                yield* runtime.ready()
                const send = (content: string) =>
                    runtime.emit("MESSAGE_CREATE", f.message({ content })).pipe(Effect.andThen(runtime.idle()))
                const last = () => {
                    const body = p.replies.requests().at(-1)!.body as {
                        content?: string
                        embeds?: {
                            title: string
                            description?: string
                            fields?: { name: string; value: string }[]
                            footer?: { text: string }
                        }[]
                    }
                    return body.content ?? body.embeds![0]!
                }
                const accent = { color: 0x5560e6 }
                yield* send("!rolepicker menu list")
                assert.deepEqual(last(), {
                    ...accent,
                    title: "Role picker menus",
                    description: [
                        ...Array.from({ length: 20 }, (_, index) => `**menu-${index + 1}** Single choice, 25 roles`),
                        "Show one with `!rolepicker menu show <name>`",
                    ].join("\n"),
                    fields: [{ name: "Next", value: "`!rolepicker menu list next`" }],
                })
                yield* send("!rolepicker menu list next")
                assert.deepEqual(last(), {
                    ...accent,
                    title: "Role picker menus",
                    description: [
                        "**menu-21** Single choice, 25 roles",
                        "Show one with `!rolepicker menu show <name>`",
                    ].join("\n"),
                })
                yield* send("!rolepicker menu list next")
                assert.equal(
                    last(),
                    "There is no next page to show. Send !rolepicker menu list to start the list again",
                )
                yield* send("!rolepicker menu show menu-1")
                assert.deepEqual(last(), {
                    ...accent,
                    title: "Menu menu-1",
                    fields: [
                        { name: "Mode", value: "Single choice" },
                        { name: "Roles", value: roles(1, 0, 10) },
                        { name: "Next", value: "`!rolepicker menu show menu-1 next`" },
                    ],
                    footer: { text: "25 roles" },
                })
                yield* send("!rolepicker menu show menu-1 next")
                yield* send("!rolepicker menu show menu-1 next")
                assert.deepEqual(last(), {
                    ...accent,
                    title: "Menu menu-1",
                    fields: [
                        { name: "Mode", value: "Single choice" },
                        { name: "Roles", value: roles(1, 20, 25) },
                    ],
                    footer: { text: "25 roles" },
                })
                yield* send("!rolepicker menu show menu-1 next")
                assert.equal(
                    last(),
                    "There is no next page to show. Send !rolepicker menu show menu-1 to start the list again",
                )
                yield* send("!rolepicker")
                assert.deepEqual((last() as { fields: unknown[] }).fields.at(-1), { name: "Menus", value: "21" })
                // Full allow lists show only their counts, and the note names the commands that list them
                yield* send("!rolepicker access")
                assert.deepEqual(last(), {
                    ...accent,
                    title: "Role picker access",
                    description: "List them with `!rolepicker access allowed` or `!rolepicker access blocked`",
                    fields: [
                        { name: "Who can use it", value: "Only allowed members who are not blocked" },
                        { name: "Allowed", value: "100 roles, 100 members" },
                        { name: "Blocked", value: "3 roles, 12 members" },
                    ],
                    footer: { text: "A block always wins over an allow" },
                })
                // A list shows its roles first and then its members, 10 entries a page
                yield* send("!rolepicker access blocked")
                assert.deepEqual(last(), {
                    ...accent,
                    title: "Role picker block list",
                    fields: [
                        {
                            name: "Roles",
                            value: ids(22, 3)
                                .map((id) => `\`${id}\` (deleted)`)
                                .join(", "),
                        },
                        { name: "Members", value: users(23, 0, 7) },
                        { name: "Next", value: "`!rolepicker access blocked next`" },
                    ],
                    footer: { text: "3 roles, 12 members" },
                })
                yield* send("!rolepicker access blocked next")
                assert.deepEqual(last(), {
                    ...accent,
                    title: "Role picker block list",
                    fields: [{ name: "Members", value: users(23, 7, 12) }],
                    footer: { text: "3 roles, 12 members" },
                })
                yield* send("!rolepicker access allowed")
                assert.deepEqual(last(), {
                    ...accent,
                    title: "Role picker allow list",
                    fields: [
                        { name: "Roles", value: roles(20, 0, 10) },
                        { name: "Next", value: "`!rolepicker access allowed next`" },
                    ],
                    footer: { text: "100 roles, 100 members" },
                })
                // An allow list of deleted roles only lets nobody in, and the replies say so
                b.state.access.allowUserIds.length = 0
                b.state.access.allowRoleIds.splice(0, 100, ...ids(22, 3))
                yield* send("!rolepicker access")
                assert.match(JSON.stringify(last()), /Nobody, because every role on the allow list was deleted/)
                assert.equal(
                    p.replies
                        .requests()
                        .every(
                            (row) =>
                                (row.body as { allowed_mentions?: { parse?: unknown[] } }).allowed_mentions?.parse
                                    ?.length === 0,
                        ),
                    true,
                )
                assert.equal(runtime.failures().length, 0)
            }),
        ),
    )
})

test("Website member requests read the member fresh and change roles only through the shared role lifecycle", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: Redacted.value(token) }),
                    f = bot.fixtures,
                    native = nativeRoles(bot),
                    roles = rolesBoundary()
                const absent = f.nextId()
                bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${absent}`, {
                    status: 404,
                    body: { code: 10007, message: "Unknown Member" },
                })
                const jobs = [
                    job("synthetic_lookup", native.targetId, { type: "lookup" }),
                    job("synthetic_claim", native.targetId, { type: "claim", menu: "colors", roleId: native.role.id }),
                    job("synthetic_refused", native.targetId, {
                        type: "claim",
                        menu: "colors",
                        roleId: native.second.id,
                    }),
                    job("synthetic_drop", native.targetId, { type: "drop", menu: "colors", roleId: native.role.id }),
                    job("synthetic_departed", absent, { type: "claim", menu: "colors", roleId: native.role.id }),
                    job("synthetic_unavailable", native.targetId, {
                        type: "drop",
                        menu: "colors",
                        roleId: native.second.id,
                    }),
                ]
                const b = pickerBoundary(jobs, (input, current) =>
                    current.id === "synthetic_unavailable"
                        ? "fail"
                        : current.id === "synthetic_refused"
                          ? {
                                proceed: false,
                                job: {
                                    ...current,
                                    state: "failed",
                                    error: "You cannot use the role picker in this server",
                                },
                            }
                          : {
                                proceed: current.operation.type !== "lookup",
                                job: {
                                    ...current,
                                    ...(current.operation.type === "lookup" ? { state: "applied" as const } : {}),
                                },
                            },
                )
                yield* processRolePickerPass(b.store, roles.store, f.ids.guild, bot.client)
                // Every request starts from a native read of that member. Different roles run beside each other, the requests for one role in
                // their order, and a lookup answers with what they left
                const order = b.started.map((row) => row.jobId),
                    started = (id: string) => b.started.find((row) => row.jobId === id)!
                assert.deepEqual(order.toSorted(), [
                    "synthetic_claim",
                    "synthetic_drop",
                    "synthetic_lookup",
                    "synthetic_refused",
                    "synthetic_unavailable",
                ])
                assert.ok(order.indexOf("synthetic_claim") < order.indexOf("synthetic_drop"))
                assert.equal(order.at(-1), "synthetic_lookup")
                assert.ok(
                    b.started.every(
                        (row) => row.context.userId === native.targetId && row.context.originServerId === f.ids.guild,
                    ),
                )
                assert.deepEqual(started("synthetic_claim").context.roleIds, [native.targetRole.id])
                // The same read supplies the server's role names and colors for the backend to keep for menu roles only
                assert.deepEqual(
                    b.started[0]!.display?.find((role) => role.roleId === native.role.id),
                    { roleId: native.role.id, name: native.role.name, color: native.role.color },
                )
                assert.equal(
                    b.started.every(
                        (row) => row.display?.length && !row.display.some((role) => role.roleId === f.ids.guild),
                    ),
                    true,
                )
                assert.equal(
                    b.completed.every((row) => row.display?.some((role) => role.roleId === native.second.id)),
                    true,
                )
                // Claims and drops go through evaluate, a one-time dispatch claim and a recorded native outcome
                const evaluations = roles.calls
                    .filter((call) => call.method === "evaluate")
                    .map((call) => call.input as RolesEvaluateRequest)
                assert.equal(evaluations.length, 4)
                assert.deepEqual(
                    evaluations.filter((row) => !row.continuationAttemptId).map((row) => [row.sourceId, row.operation]),
                    [
                        [
                            "picker_synthetic_claim",
                            {
                                type: "pick",
                                jobId: "synthetic_claim",
                                menu: "colors",
                                roleId: native.role.id,
                                selected: true,
                            },
                        ],
                        [
                            "picker_synthetic_drop",
                            {
                                type: "pick",
                                jobId: "synthetic_drop",
                                menu: "colors",
                                roleId: native.role.id,
                                selected: false,
                            },
                        ],
                    ],
                )
                assert.deepEqual(
                    roles.calls
                        .filter((call) => call.method === "outcome")
                        .map((call) => (call.input as RolesOutcomeRequest).outcome),
                    ["succeeded", "succeeded"],
                )
                assert.deepEqual([native.add.requests().length, native.remove.requests().length], [1, 1])
                assert.equal(native.roleIds.has(native.role.id), false)
                // The member's roles after each change decide the recorded result
                assert.deepEqual(
                    b.completed.map((row) => [row.jobId, row.context.roleIds.includes(native.role.id)]),
                    [
                        ["synthetic_claim", true],
                        ["synthetic_drop", false],
                    ],
                )
                assert.deepEqual(b.failed.toSorted(), ["synthetic_departed", "synthetic_unavailable"])
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("Several roles in a row share their reads, and one member's long list leaves the rest for the next pass", async (t) => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: createFixtures().ids.guild })),
                    f = bot.fixtures,
                    native = nativeRoles(bot),
                    roles = rolesBoundary()
                const games = Array.from({ length: 6 }, () => f.role({ position: 2, permissions: "0" }))
                const known = [...native.roles, native.role, native.second, ...games]
                bot.rest.respond("GET /guilds/:id/roles", { body: known })
                const claim = (role: { id: string }, index: number) =>
                    job(`synthetic_${index}`, native.targetId, { type: "claim", menu: "games", roleId: role.id })
                const b = pickerBoundary(games.map(claim))
                const reads = () => bot.requests().filter((row) => row.method === "GET").length
                yield* bot.ready()
                yield* bot.emit(
                    "GUILD_CREATE",
                    f.guildCreate({
                        roles: known,
                        members: [f.member({ user: f.botUser(), roles: [native.botRole.id] })],
                        channels: [],
                        voice_states: [],
                    }),
                )
                yield* bot.idle()
                const before = reads()
                assert.equal(yield* processRolePickerPass(b.store, roles.store, f.ids.guild, bot.client), undefined)
                assert.deepEqual(
                    b.completed.map((row) => row.context.roleIds.length),
                    [2, 3, 4, 5, 6, 7],
                )
                // The server, its roles and the bot once, the member at the start and right before each change
                assert.ok(reads() - before <= 3 + 1 + games.length, `${reads() - before} reads`)
                // A member whose requests take long keeps the server's other dashboard work waiting for one request at most
                let clock = Date.now()
                t.mock.method(Date, "now", () => (clock += 1500))
                const slow = pickerBoundary(games.map(claim))
                const left = yield* processRolePickerPass(slow.store, roles.store, f.ids.guild, bot.client)
                assert.ok(left && slow.started.length > 0 && slow.started.length < games.length)
            }),
        ),
    )
})

test("A role dropped on the website takes the member's reaction off the role panel in chat", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: Redacted.value(token) }),
                    f = bot.fixtures,
                    native = nativeRoles(bot),
                    roles = rolesBoundary(),
                    panel = savedPanel(bot, native, roles)
                native.roleIds.add(native.role.id)
                const taken = bot.rest.respond(
                    (request) => request.method === "DELETE" && request.path.includes("/reactions/"),
                    { status: 204 },
                )
                const pass = (type: "claim" | "drop", roleId: string) =>
                    processRolePickerPass(
                        pickerBoundary([job(`synthetic_${type}`, native.targetId, { type, menu: "colors", roleId })])
                            .store,
                        roles.store,
                        f.ids.guild,
                        bot.client,
                    )
                yield* pass("claim", native.second.id)
                assert.equal(taken.requests().length, 0)
                yield* pass("drop", native.role.id)
                const { channelId, messageId } = panel.published!
                assert.deepEqual(
                    taken.requests().map((request) => decodeURIComponent(request.path)),
                    [`/channels/${channelId}/messages/${messageId}/reactions/✅/${native.targetId}`],
                )
            }),
        ),
    )
})

test("A member who cannot be read after a change gets a failed lookup, and everyone else's changes go on", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: Redacted.value(token) }),
                    f = bot.fixtures,
                    native = nativeRoles(bot),
                    roles = rolesBoundary()
                const other = f.nextId(),
                    otherRoles = new Set<string>()
                bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${other}`, () => ({
                    body: f.member({ user: f.user({ id: other }), roles: [...otherRoles] }),
                }))
                bot.rest.respond(`PUT /guilds/${f.ids.guild}/members/${other}/roles/:id`, (request) => {
                    otherRoles.add(request.path.split("/").at(-1)!)
                    return { status: 204 }
                })
                const b = pickerBoundary([
                    job("synthetic_claim", native.targetId, { type: "claim", menu: "colors", roleId: native.role.id }),
                    job("synthetic_lookup", native.targetId, { type: "lookup" }),
                    job("synthetic_first", other, { type: "claim", menu: "colors", roleId: native.role.id }),
                    job("synthetic_next", other, { type: "drop", menu: "colors", roleId: native.role.id }),
                ])
                const store: RolePickerStore = {
                    ...b.store,
                    complete: (input) =>
                        b.store.complete(input).pipe(
                            Effect.tap(() =>
                                Effect.sync(() => {
                                    if (input.jobId !== "synthetic_claim") return
                                    native.target.remove()
                                    bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${native.targetId}`, {
                                        status: 403,
                                        body: { code: "MISSING_ACCESS", message: "Synthetic refusal" },
                                    })
                                }),
                            ),
                        ),
                }
                yield* processRolePickerPass(store, roles.store, f.ids.guild, bot.client)
                assert.deepEqual(b.failed, ["synthetic_lookup"])
                assert.deepEqual(b.completed.map((row) => row.jobId).toSorted(), [
                    "synthetic_claim",
                    "synthetic_first",
                    "synthetic_next",
                ])
            }),
        ),
    )
})

test("A choice in a menu switched to single releases all 24 other roles before it grants the new one", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: Redacted.value(token) }),
                    f = bot.fixtures,
                    native = nativeRoles(bot)
                const menu = Array.from({ length: 25 }, () => f.role({ position: 2, permissions: "0" })),
                    menuIds = new Set(menu.map((role) => role.id)),
                    wanted = menu[24]!
                bot.rest.respond("GET /guilds/:id/roles", {
                    body: [...native.roles, native.role, native.second, ...menu],
                })
                for (const role of menu.slice(0, 24)) native.roleIds.add(role.id)
                // The backend releases one held menu role per evaluation, then the requested one, then settles
                const base = rolesBoundary()
                const roles = {
                    ...base.store,
                    evaluate: (input: RolesEvaluateRequest) => {
                        const op = input.operation
                        const held = input.context.roleIds.find((id) => menuIds.has(id) && id !== wanted.id)
                        return op.type === "pick" && op.selected && held
                            ? base.store.evaluate({ ...input, operation: { ...op, roleId: held, selected: false } })
                            : base.store.evaluate(input)
                    },
                }
                const b = pickerBoundary([
                    job("synthetic_swap", native.targetId, { type: "claim", menu: "games", roleId: wanted.id }),
                ])
                yield* processRolePickerPass(b.store, roles, f.ids.guild, bot.client)
                assert.deepEqual(
                    [native.remove.requests().length, native.add.requests().length],
                    [24, 1],
                    "Every other menu role is released, then the requested role is granted",
                )
                assert.equal(native.roleIds.has(wanted.id), true)
                assert.deepEqual(
                    b.completed.map((row) => row.jobId),
                    ["synthetic_swap"],
                )
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("An administrator's reconcile records what Fluxer shows for the picker's unconfirmed role change", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const roles = rolesBoundary(),
                    b = pickerBoundary(),
                    reconciled: RolesReconcileRequest[] = [],
                    serverId = createFixtures().ids.guild
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId }, { rolePicker: b.store, roles: roles.store }),
                    ),
                    f = bot.fixtures,
                    p = nativeRoles(bot)
                const claims = [
                    uncertainClaim(p.targetId, p.role.id, "level"),
                    uncertainClaim(p.targetId, p.targetRole.id, "picker:colors"),
                ]
                roles.store.query = (input) =>
                    Effect.succeed(
                        input.operation.type === "claim-list"
                            ? { type: "claims", claims }
                            : { type: "settings", settings: { ...roles.current } },
                    )
                roles.store.reconcile = (input) =>
                    Effect.sync(() => {
                        reconciled.push(input)
                        return { recorded: true, claim: { ...claims[1]!, status: "idle" as const } }
                    })
                yield* bot.ready()
                yield* bot.emit("MESSAGE_CREATE", f.message({ content: `!rolepicker reconcile <@${p.targetId}>` }))
                const reply = yield* p.send.next()
                yield* bot.idle()
                assert.deepEqual(
                    reconciled.map((row) => [row.attemptId, row.observation.roleId, row.observation.present]),
                    [["synthetic_uncertain", p.targetRole.id, true]],
                )
                assert.equal(
                    (reply.body as { content: string }).content,
                    `Recorded that <@&${p.targetRole.id}> is on <@${p.targetId}>`,
                )
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("Dashboard role picker saves read menu roles natively and refuse unsafe roles before the backend", async (t) => {
    const now = Date.parse("2026-10-05T10:00:00Z")
    for (const unsafe of [false, true])
        await t.test(unsafe ? "Unsafe role" : "Safe role", async (st) => {
            const executions: DashboardConfigurationExecuteRequest[] = [],
                failures: unknown[] = []
            await Effect.runPromise(
                Effect.scoped(
                    Effect.gen(function* () {
                        yield* TestClock.setTime(now)
                        const bot = yield* createTestBot({ token: Redacted.value(token) }),
                            f = bot.fixtures
                        const p = platform(bot, {
                            actorOwner: false,
                            actorPermissions: Permissions.ManageGuild | Permissions.ViewChannel,
                            botPermissions:
                                Permissions.ManageRoles | Permissions.ViewChannel | Permissions.SendMessages,
                        })
                        bot.rest.respond(`GET /users/${f.ids.user}`, {
                            body: f.user({ bot: undefined, system: undefined }),
                        })
                        const roleId = unsafe ? p.botRole.id : p.targetRole.id
                        const job: DashboardConfigurationReadyJob = {
                            family: "rolepicker",
                            operation: { type: "menu-set", name: "colors", mode: "single", roleIds: [roleId] },
                            native: { roleIds: [roleId] },
                            id: "synthetic_picker_job",
                            actorId: f.ids.user,
                            expectedConfigRevision: 0,
                            state: "queued",
                            createdAt: now,
                            expiresAt: now + 120000,
                        }
                        mockBackend(st, (call) => {
                            if (call.path === "/dashboard-configuration/ready") return { jobs: [job] }
                            if (call.path === "/dashboard-configuration/fail") {
                                failures.push(call.body)
                                return null
                            }
                            assert.equal(call.path, "/dashboard-configuration/execute")
                            executions.push(call.body as DashboardConfigurationExecuteRequest)
                            const { native: _native, ...stored } = job
                            return { job: { ...stored, state: "applied" } }
                        })
                        yield* processDashboardConfigurationPass(
                            {
                                token,
                                serverId: f.ids.guild,
                                backend: { url: "https://synthetic.invalid", secret: Redacted.make("synthetic") },
                            },
                            bot.client,
                        )
                    }),
                ).pipe(Effect.provide(TestClock.layer())),
            )
            assert.deepEqual([executions.length, failures.length], unsafe ? [0, 1] : [1, 0])
            if (!unsafe) {
                const execution = executions[0]!
                assert.equal(execution.managerAuthorized, true)
                assert.equal(
                    execution.roles?.some((role) => role.botCanManage && role.actorCanManage),
                    true,
                )
                // A menu save carries only the snapshots of the menu's roles
                assert.equal(execution.roles?.length, execution.references?.length)
                assert.deepEqual(
                    execution.references?.map((reference) => reference.type),
                    ["role"],
                )
                assert.equal(
                    execution.display?.some((role) => role.roleId === execution.references![0]!.id),
                    true,
                )
            }
        })
})

test("A menu role the backend refuses as ineligible is explained as a role choice, not as missing permissions", async (t) => {
    mockBackend(t, () =>
        Response.json({ error: "Role is not eligible for self service", code: "ROLE_NOT_ELIGIBLE" }, { status: 403 }),
    )
    const store = createRolePickerStore({ url: "https://synthetic.invalid", secret: Redacted.make("synthetic-secret") })
    const error = await Effect.runPromise(
        Effect.flip(
            store.manage({
                serverId: "1100000000000000001",
                messageId: "1100000000000000002",
                createdAt: 1,
                actor: { userId: "1100000000000000003", roleIds: [], isOwner: false, isAdministrator: true },
                operation: { type: "menu-role-add", name: "colors", roleIds: ["1100000000000000004"] },
            } as unknown as RolePickerManageRequest),
        ),
    )
    assert.equal(
        rolePickerErrorMessage(error),
        "Choose a role below the NeonFlux role and your own highest role, with only ordinary member permissions and not a staff role",
    )
})

test("rolepicker help, status and enable replies include the direct website link in single and multi mode when websiteUrl is set", async () => {
    const websiteUrl = "https://dashboard.synthetic.invalid"
    for (const multi of [false, true]) {
        const f = createFixtures(),
            serverId = f.ids.guild,
            pickerLink = multi ? `${websiteUrl}/servers/${serverId}/me/roles` : `${websiteUrl}/me/roles`
        const state: RolePickerState = {
            revision: 1,
            settings: { enabled: true, menus: [] },
            access: { allowRoleIds: [], blockRoleIds: [], allowUserIds: [], blockUserIds: [] },
        }
        const rolePicker = {
            settings: () => Effect.succeed(state),
            manage: () => Effect.succeed(state),
        } as unknown as RolePickerStore
        const client = fakeClient((call) => {
            if (call.path === "/service/scope") return { mode: "multi" }
            if (call.path === "/service/installations/list") return { serverIds: [serverId], nextCursor: null }
            if (call.path === "/moderation/gate")
                return {
                    allowed: true,
                    defcon: 3,
                    messageProtectionEnabled: false,
                    joinProtectionEnabled: false,
                    botMessageProtectionEnabled: false,
                }
            if (call.path === "/afk/observe") return { cleared: false, statuses: [] }
            if (call.path === "/rolepicker/settings" || call.path === "/rolepicker/manage") return state
            return Response.json({ error: "Backend unavailable" }, { status: 503 })
        }, quietSignal)
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const bot = yield* createTestBot(
                        multi
                            ? createBotOptions({
                                  token,
                                  scope: parseServerScope({ NEONFLUX_SERVER_MODE: "multi" }),
                                  websiteUrl,
                                  backend: {
                                      url: "https://synthetic.invalid",
                                      secret: Redacted.make("synthetic-secret"),
                                      client,
                                  },
                              })
                            : createBotOptions({ token, serverId, websiteUrl }, { rolePicker }),
                    )
                    const p = platform(bot, { actorOwner: true })
                    if (multi)
                        bot.rest.respond("GET /users/@me/guilds", (request) => ({
                            body: request.query.after ? [] : [bot.fixtures.guild({ id: serverId })],
                        }))
                    yield* bot.ready()
                    yield* bot.idle()
                    const send = (content: string) =>
                        bot.emit("MESSAGE_CREATE", bot.fixtures.message({ content })).pipe(Effect.andThen(bot.idle()))
                    yield* send("!rolepicker help")
                    yield* send("!rolepicker status")
                    yield* send("!rolepicker on")
                    const bodies = p.replies.requests().map(
                        (row) =>
                            row.body as {
                                content?: string
                                embeds?: { fields?: { name: string; value: string }[] }[]
                            },
                    )
                    assert.ok(shown(bodies[0]).includes(`Members choose roles on the website: ${pickerLink}`))
                    assert.equal(
                        bodies[1]!.embeds![0]!.fields![0]!.value,
                        `On. Members choose roles from these menus on the website: ${pickerLink}`,
                    )
                    assert.equal(
                        bodies[2]!.content,
                        `Role picker on. Members choose roles on the website: ${pickerLink}`,
                    )
                    assert.equal(bot.failures().length, 0)
                }),
            ),
        )
    }
})

test("A member who sends !rolepicker gets the way to the menus, and staff settings stay with staff", async () => {
    for (const open of [true, false]) {
        const serverId = createFixtures().ids.guild,
            refuse = () => Effect.die("A member never reads the settings")
        const rolePicker = {
            settings: refuse,
            manage: refuse,
            offer: () => Effect.succeed({ open }),
        } as unknown as RolePickerStore
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const bot = yield* createTestBot(
                        createBotOptions(
                            { token, serverId, websiteUrl: "https://dashboard.synthetic.invalid" },
                            { rolePicker },
                        ),
                    )
                    const p = platform(bot, {
                        actorOwner: false,
                        actorPermissions: Permissions.ViewChannel | Permissions.SendMessages,
                    })
                    yield* bot.ready()
                    for (const content of ["!rolepicker", "!rolepicker menu list"])
                        yield* bot
                            .emit("MESSAGE_CREATE", bot.fixtures.message({ content }))
                            .pipe(Effect.andThen(bot.idle()))
                    assert.deepEqual(
                        p.replies.requests().map((row) => (row.body as { content?: string }).content),
                        [
                            open
                                ? "Choose your roles here: https://dashboard.synthetic.invalid/me/roles"
                                : "This server has no roles to choose on the website",
                            "Only the server owner or an administrator can manage the role picker",
                        ],
                    )
                    assert.equal(bot.failures().length, 0)
                }),
            ),
        )
    }
})
