import assert from "node:assert/strict"
import test from "node:test"
import type { RolesStaffRequest } from "@neonflux/contracts/roles"
import type {
    VerificationDeskAnswerRequest,
    VerificationDeskBeginRequest,
    VerificationDeskBeginResult,
    VerificationDeskFinishRequest,
    VerificationDeskJob,
} from "@neonflux/contracts/verification"
import { Permissions } from "@neontechspace/fluxerly/effect"
import { createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect } from "effect"
import { createStaffReport, processVerificationDeskPass, type VerificationDeskStore } from "../src/verification-desk.ts"
import type { VerificationStore } from "../src/verification-store.ts"
import { token } from "./moderation-fixture.ts"
import { rolesBoundary } from "./roles-fixture.ts"
import { nativeRoles } from "./roles-native-fixture.ts"

/** The backend's side of the verification page: It hands out these jobs and keeps what the bot says to them */
function desk(jobs: VerificationDeskJob[], begun?: VerificationDeskBeginResult) {
    const answers: VerificationDeskAnswerRequest["answer"][] = [],
        begins: VerificationDeskBeginRequest[] = [],
        finished: VerificationDeskFinishRequest[] = [],
        staff: RolesStaffRequest[] = []
    const store: VerificationDeskStore = {
        ready: () => Effect.succeed({ jobs }),
        answer: (input) =>
            Effect.sync(() => {
                answers.push(input.answer)
                return null
            }),
        begin: (input) =>
            Effect.sync(() => {
                begins.push(input)
                return begun ?? { type: "ended" as const }
            }),
        finish: (input) =>
            Effect.sync(() => {
                finished.push(input)
                return null
            }),
        staff: (input) =>
            Effect.sync(() => {
                staff.push(input)
                return null
            }),
    }
    return { store, answers, begins, finished, staff }
}
const verification = {} as VerificationStore

test("The page lists who still has to verify, the newest first, and leaves the owner, administrators and bots out", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({}),
                    native = nativeRoles(bot, {
                        actorOwner: false,
                        actorPermissions: Permissions.ManageGuild,
                        botPermissions: Permissions.ManageRoles,
                    }),
                    server = bot.fixtures.ids.guild,
                    access = native.role.id,
                    admin = bot.fixtures.role({ position: 4, permissions: String(Permissions.Administrator) })
                bot.rest.respond("GET /guilds/:id/roles", { body: [...native.roles, native.role, admin] })
                const hit = (id: number, roles: string[] = []) => ({
                    id: `${server}:${id}`,
                    guild_id: server,
                    user_id: String(id),
                    username: `user_${id}`,
                    discriminator: "0001",
                    global_name: null,
                    nickname: id === 1003 ? "Mara" : null,
                    role_ids: roles,
                    joined_at: 1700000000 - id,
                    supplemental: { join_source_type: null, source_invite_code: null, inviter_id: null },
                    is_bot: false,
                })
                // 1001 is verified and 1002 an administrator. Then come 128 people who still have to
                const everyone = [
                    hit(1001, [access]),
                    hit(1002, [admin.id]),
                    ...Array.from({ length: 128 }, (_, index) => hit(1003 + index)),
                ]
                const search = bot.rest.respond(`POST /guilds/${server}/members-search`, (request) => {
                    const { offset = 0, limit = 25 } = request.body as { offset?: number; limit?: number },
                        members = everyone.slice(offset, offset + limit)
                    return {
                        body: {
                            guild_id: server,
                            members,
                            page_result_count: members.length,
                            total_result_count: everyone.length,
                            indexing: false,
                        },
                    }
                })
                const ask = (more: object, actorId: string = bot.fixtures.ids.user) =>
                    Effect.gen(function* () {
                        const job = {
                            id: "job-1",
                            actorId,
                            kind: "list" as const,
                            filter: "waiting" as const,
                            text: "",
                            offset: 0,
                            roleId: access,
                            ...more,
                        }
                        const f = desk([job])
                        yield* processVerificationDeskPass(
                            f.store,
                            verification,
                            rolesBoundary().store,
                            { token, serverId: server },
                            bot.client,
                        )
                        return f.answers[0]!
                    })
                const first = yield* ask({})
                assert.ok(first.ok)
                assert.equal(first.members.length, 25)
                assert.deepEqual(first.members[0], { id: "1003", name: "Mara", username: "user_1003", role: false })
                assert.equal(first.next, 27, "the next page starts after the last one shown")
                const last = yield* ask({ offset: 105 })
                assert.ok(last.ok)
                assert.deepEqual([last.members.length, last.next], [25, undefined])
                const named = yield* ask({ filter: "all", text: "user" })
                assert.ok(named.ok)
                assert.deepEqual(
                    named.members.slice(0, 2).map(({ role, staff }) => [role, staff]),
                    [
                        [true, undefined],
                        [false, true],
                    ],
                )
                assert.deepEqual(search.requests().at(-1)!.body, {
                    query: "user",
                    is_bot: false,
                    limit: 100,
                    offset: 0,
                })
                assert.deepEqual(yield* ask({}, native.targetId), { ok: false, failure: "access" })
            }),
        ),
    )
})

test("Taking verification back removes a role that staff gave by hand, and says when Fluxer keeps it", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({}),
                    native = nativeRoles(bot, {
                        actorOwner: false,
                        actorPermissions: Permissions.ManageGuild,
                        botPermissions: Permissions.ManageRoles,
                    }),
                    message = { channelId: "500", messageId: "600", emoji: "✅" },
                    job = {
                        id: "job-2",
                        actorId: bot.fixtures.ids.user,
                        kind: "revoke" as const,
                        memberId: native.targetId,
                    }
                native.roleIds.add(native.role.id)
                const reaction = bot.rest.respond("DELETE /channels/:id/messages/:id/reactions/:id/:id", {
                    status: 204,
                })
                const run = () =>
                    Effect.gen(function* () {
                        const f = desk([job], { type: "revoke", roleId: native.role.id, consumerKeys: [], message })
                        yield* processVerificationDeskPass(
                            f.store,
                            verification,
                            rolesBoundary().store,
                            { token, serverId: bot.fixtures.ids.guild },
                            bot.client,
                        )
                        return f
                    })
                const f = yield* run()
                assert.deepEqual([f.begins[0]!.allowed, f.begins[0]!.context.userId], [true, native.targetId])
                assert.equal(native.roleIds.has(native.role.id), false)
                assert.equal(reaction.requests().length, 1, "they can react to the rules again")
                assert.deepEqual(f.finished, [{ serverId: bot.fixtures.ids.guild, id: job.id }])
                // Fluxer answers as if it worked, but the role is still there
                native.roleIds.add(native.role.id)
                native.remove.remove()
                bot.rest.respond("DELETE /guilds/:id/members/:id/roles/:id", { status: 204 })
                assert.match((yield* run()).finished[0]!.error!, /kept the role/)
            }),
        ),
    )
})

test("The backend hears who the owner and the administrators are once, and again only when that changed", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({}),
                    f = desk([]),
                    server = bot.fixtures.ids.guild,
                    admin = bot.fixtures.role({ position: 4, permissions: String(Permissions.Administrator) }),
                    plain = bot.fixtures.role({ position: 3, permissions: "0" })
                bot.rest.respond("GET /guilds/:id", { body: bot.fixtures.guild({ owner_id: "77" }) })
                bot.rest.respond("GET /guilds/:id/roles", { body: [admin, plain] })
                const report = createStaffReport(f.store, server)
                yield* report(bot.client)
                yield* report(bot.client)
                assert.deepEqual(f.staff, [{ serverId: server, ownerId: "77", adminRoleIds: [admin.id] }])
            }),
        ),
    )
})
