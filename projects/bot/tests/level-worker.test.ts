import assert from "node:assert/strict"
import test from "node:test"
import type { LevelingRewardAccount, LevelingWorkRequest } from "@neonflux/contracts/leveling"
import type { RolesAcknowledgment, RolesGrant } from "@neonflux/contracts/roles"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Clock, Deferred } from "effect"
import { TestClock } from "effect/testing"
import { createBotOptions } from "../src/bot.ts"
import { processLevelAccount, startLevelRoleWorker } from "../src/level-worker.ts"
import { LevelingStoreError } from "../src/level-store.ts"
import { RolesStoreError } from "../src/roles-store.ts"
import { levelsBoundary } from "./level-fixture.ts"
import { rolesBoundary } from "./roles-fixture.ts"
import { nativeRoles } from "./roles-native-fixture.ts"
import { token } from "./moderation-fixture.ts"

const acknowledgment: RolesAcknowledgment = { acknowledged: false, accessConfirmed: false, accessRolePresent: false }
const account = (
    userId: string,
    roleIds: string[],
    refs: LevelingRewardAccount["refs"] = [],
    mark = 3,
): LevelingRewardAccount => ({
    userId,
    mark,
    refs,
    targets: roleIds.map((roleId) => ({ roleId, sourceId: `level_synthetic_profile_${mark}_${roleId}` })),
    complete: true,
})
const operations = (calls: { method: string; input: unknown }[], type: LevelingWorkRequest["operation"]["type"]) =>
    calls
        .filter((c) => c.method === "work")
        .map((c) => (c.input as LevelingWorkRequest).operation)
        .filter((op) => op.type === type)

test("account reconciliation applies settled roles through the existing native executor and keeps a blocked account dirty", async () => {
    const f = createFixtures()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild })),
                    p = nativeRoles(bot),
                    roles = rolesBoundary()
                yield* bot.ready()
                const remote = levelsBoundary({ work: () => Effect.succeed({ type: "progress", recorded: true }) })
                let evaluated = 0
                roles.store.evaluate = (input) =>
                    Effect.sync(() => {
                        if (input.operation.type !== "level-sync") throw new Error("Expected level-sync")
                        evaluated++
                        if (input.operation.roleId === p.role.id)
                            return { duplicate: false, status: "blocked", acknowledgment }
                        const grant: RolesGrant = {
                            attemptId: "synthetic_level_attempt",
                            ownershipId: "synthetic_owner",
                            generation: 1,
                            sourceId: input.sourceId,
                            action: "add",
                            userId: p.targetId,
                            joinedAt: input.context.joinedAt,
                            roleId: p.second.id,
                            botId: f.ids.bot,
                            expectedPresent: false,
                            consumerKey: "level",
                            dispatchExpiresAt: 180000,
                            nativeDeadlineMs: 5000,
                        }
                        roles.attempts.set(grant.attemptId, { ...grant, createdAt: 0, outcome: "pending" })
                        return { duplicate: false, status: "reserved", acknowledgment, grant }
                    })
                yield* processLevelAccount(
                    remote.store,
                    roles.store,
                    f.ids.guild,
                    bot.client,
                    account(p.targetId, [p.role.id, p.second.id]),
                )
                assert.equal(evaluated, 2)
                assert.equal(p.add.requests().length, 1)
                assert(p.roleIds.has(p.second.id))
                assert.deepEqual(operations(remote.calls, "done"), [
                    { type: "done", userId: p.targetId, mark: 3, complete: false },
                ])
                roles.store.evaluate = () => Effect.succeed({ duplicate: false, status: "unchanged", acknowledgment })
                yield* processLevelAccount(
                    remote.store,
                    roles.store,
                    f.ids.guild,
                    bot.client,
                    account(p.targetId, [p.role.id], [], 4),
                )
                assert.deepEqual(operations(remote.calls, "done").at(-1), {
                    type: "done",
                    userId: p.targetId,
                    mark: 4,
                    complete: true,
                })
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("an account with many earned rewards reads the member once while no role changes", async () => {
    const f = createFixtures()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild })),
                    p = nativeRoles(bot),
                    roles = rolesBoundary()
                yield* bot.ready()
                const remote = levelsBoundary({ work: () => Effect.succeed({ type: "progress", recorded: true }) })
                let evaluated = 0
                roles.store.evaluate = () =>
                    Effect.sync(() => {
                        evaluated++
                        return { duplicate: false, status: "unchanged", acknowledgment }
                    })
                const pass = (count: number, mark: number) =>
                    Effect.gen(function* () {
                        const before = p.target.requests().length
                        yield* processLevelAccount(
                            remote.store,
                            roles.store,
                            f.ids.guild,
                            bot.client,
                            account(
                                p.targetId,
                                Array.from({ length: count }, (_, i) => String(1456074443980900000n + BigInt(i))),
                                [],
                                mark,
                            ),
                        )
                        return p.target.requests().length - before
                    })
                const one = yield* pass(1, 3)
                const many = yield* pass(250, 4)
                assert.equal(evaluated, 251)
                assert.equal(many, one)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("one rejected reward target keeps the account dirty and still evaluates later targets", async () => {
    const f = createFixtures()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild })),
                    p = nativeRoles(bot),
                    roles = rolesBoundary()
                yield* bot.ready()
                const remote = levelsBoundary({ work: () => Effect.succeed({ type: "progress", recorded: true }) })
                const evaluated: string[] = []
                roles.store.evaluate = (input) =>
                    input.operation.type === "level-sync" &&
                    (evaluated.push(input.operation.roleId), input.operation.roleId === p.role.id)
                        ? Effect.fail(new RolesStoreError({ operation: "evaluate", status: 403 }))
                        : Effect.succeed({ duplicate: false, status: "unchanged", acknowledgment })
                yield* processLevelAccount(
                    remote.store,
                    roles.store,
                    f.ids.guild,
                    bot.client,
                    account(p.targetId, [p.role.id, p.second.id]),
                )
                assert.deepEqual(evaluated, [p.role.id, p.second.id])
                // The backend refused the only target left unsettled, which DEFCON can do for an addition
                assert.deepEqual(operations(remote.calls, "done"), [
                    { type: "done", userId: p.targetId, mark: 3, complete: false, held: true },
                ])
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

// What the pass tells the backend when its evaluation of the first reward role fails with the given error and the second is blocked or
// unchanged, for an account with the given completeness
function unsettledDone(
    failure: RolesStoreError,
    options: { second: "unchanged" | "blocked"; complete?: boolean; unrecordedSkip?: boolean } = {
        second: "unchanged",
    },
) {
    const f = createFixtures()
    return Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild })),
                    p = nativeRoles(bot),
                    roles = rolesBoundary()
                yield* bot.ready()
                const remote = levelsBoundary({
                    work: (input) =>
                        Effect.succeed({
                            type: "progress",
                            recorded: !(options.unrecordedSkip && input.operation.type === "skip"),
                        }),
                })
                roles.store.evaluate = (input) =>
                    input.operation.type === "level-sync" && input.operation.roleId === p.role.id
                        ? Effect.fail(failure)
                        : Effect.succeed({ duplicate: false, status: options.second, acknowledgment })
                yield* processLevelAccount(remote.store, roles.store, f.ids.guild, bot.client, {
                    ...account(
                        p.targetId,
                        [p.role.id, p.second.id],
                        options.unrecordedSkip ? [{ roleId: p.role.id, joinedAt: "2020-01-01T00:00:00Z" }] : [],
                    ),
                    complete: options.complete ?? true,
                })
                return operations(remote.calls, "done").map((op) =>
                    op.type === "done" ? [op.complete, op.held, ...(op.ineligible ? ["ineligible"] : [])] : op,
                )
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
}
const minute = [[false, undefined]],
    hour = [[false, true]]

test("an account whose member may not have the roles yet waits instead of being tried every minute", async () => {
    assert.deepEqual(
        await unsettledDone(new RolesStoreError({ operation: "evaluate", status: 403, code: "MEMBER_NOT_READY" })),
        [[false, true, "ineligible"]],
    )
})

test("an account stays on the minute retry unless the backend's refusal is all that left it unsettled", async () => {
    // A transient failure, such as a removal whose evaluation could not be reached, is not a refusal
    assert.deepEqual(await unsettledDone(new RolesStoreError({ operation: "evaluate", status: 503 })), minute)
    assert.deepEqual(await unsettledDone(new RolesStoreError({ operation: "evaluate", status: null })), minute)
    // Another target that did not settle keeps it too
    assert.deepEqual(
        await unsettledDone(new RolesStoreError({ operation: "evaluate", status: 403 }), { second: "blocked" }),
        minute,
    )
    // So do retained references that one pass could not list, which have nothing to do with DEFCON
    assert.deepEqual(
        await unsettledDone(new RolesStoreError({ operation: "evaluate", status: 403 }), {
            second: "unchanged",
            complete: false,
        }),
        minute,
    )
    // So does a retained reference from an earlier membership that could not be released
    assert.deepEqual(
        await unsettledDone(new RolesStoreError({ operation: "evaluate", status: 403 }), {
            second: "unchanged",
            unrecordedSkip: true,
        }),
        minute,
    )
    assert.deepEqual(await unsettledDone(new RolesStoreError({ operation: "evaluate", status: 403 })), hour)
    // A role NeonFlux may not give waits for staff, whatever the DEFCON
    assert.deepEqual(
        await unsettledDone(new RolesStoreError({ operation: "evaluate", status: 403, code: "ROLE_NOT_ELIGIBLE" })),
        [[false, true, "ineligible"]],
    )
})

test("backend dispatch refusal fences a reward without native mutation and keeps the account dirty", async () => {
    const f = createFixtures()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild })),
                    p = nativeRoles(bot),
                    roles = rolesBoundary()
                yield* bot.ready()
                const remote = levelsBoundary({ work: () => Effect.succeed({ type: "progress", recorded: true }) })
                roles.store.evaluate = (input) =>
                    Effect.succeed({
                        duplicate: false,
                        status: "reserved",
                        acknowledgment,
                        grant: {
                            attemptId: "synthetic_fenced",
                            ownershipId: "synthetic_owner",
                            generation: 1,
                            sourceId: input.sourceId,
                            action: "add",
                            userId: p.targetId,
                            joinedAt: input.context.joinedAt,
                            roleId: p.role.id,
                            botId: f.ids.bot,
                            expectedPresent: false,
                            consumerKey: "level",
                            dispatchExpiresAt: 180000,
                            nativeDeadlineMs: 5000,
                        },
                    })
                roles.store.dispatch = () =>
                    Effect.succeed({ claimed: false, dispatchExpiresAt: 180000, nativeDeadlineMs: 5000 })
                yield* processLevelAccount(
                    remote.store,
                    roles.store,
                    f.ids.guild,
                    bot.client,
                    account(p.targetId, [p.role.id]),
                )
                assert.equal(p.add.requests().length, 0)
                assert.equal(p.remove.requests().length, 0)
                assert.deepEqual(operations(remote.calls, "done"), [
                    { type: "done", userId: p.targetId, mark: 3, complete: false },
                ])
                assert.equal(roles.calls.filter((c) => c.method === "outcome").length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("reward work skips only typed absent or different raw membership epochs and defers rejected reads", async () => {
    const f = createFixtures()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild })),
                    p = nativeRoles(bot),
                    roles = rolesBoundary()
                yield* bot.ready()
                const remote = levelsBoundary({ work: () => Effect.succeed({ type: "progress", recorded: true }) })
                const departed = account(p.targetId, [], [{ roleId: p.role.id, joinedAt: "2020-01-01T00:00:00Z" }])
                yield* processLevelAccount(remote.store, roles.store, f.ids.guild, bot.client, departed)
                const changedEpoch = operations(remote.calls, "skip")[0]
                assert.equal(changedEpoch?.type, "skip")
                if (changedEpoch?.type === "skip") {
                    assert.equal(changedEpoch.originServerId, f.ids.guild)
                    assert.equal(changedEpoch.joinedAt, "2020-01-01T00:00:00Z")
                }
                assert.deepEqual(operations(remote.calls, "done").at(-1), {
                    type: "done",
                    userId: p.targetId,
                    mark: 3,
                    complete: true,
                })
                p.target.remove()
                const absent = bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${p.targetId}`, {
                    status: 404,
                    body: { code: "UNKNOWN_MEMBER", message: "Synthetic absent" },
                })
                yield* processLevelAccount(remote.store, roles.store, f.ids.guild, bot.client, departed)
                const skip = (remote.calls.at(-2)!.input as LevelingWorkRequest).operation
                assert.equal(skip.type, "skip")
                if (skip.type === "skip") {
                    assert.equal(skip.currentJoinedAt, null)
                    assert.equal(skip.memberAbsent, true)
                    assert.equal(skip.originServerId, f.ids.guild)
                }
                absent.remove()
                bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${p.targetId}`, {
                    status: 403,
                    body: { message: "Synthetic denied" },
                })
                yield* processLevelAccount(remote.store, roles.store, f.ids.guild, bot.client, departed)
                assert.deepEqual(operations(remote.calls, "done").at(-1), {
                    type: "done",
                    userId: p.targetId,
                    mark: 3,
                    complete: false,
                })
                assert.equal(operations(remote.calls, "skip").length, 2)
                assert.equal(roles.calls.filter((c) => c.method === "evaluate").length, 0)
                assert.equal(p.add.requests().length, 0)
                assert.equal(p.remove.requests().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("a woken reward pass resumes dirty accounts and continues past a failed account, with no periodic pass", async () => {
    const f = createFixtures()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const first = yield* Deferred.make<void>(),
                    later = yield* Deferred.make<void>(),
                    secondPass = yield* Deferred.make<void>()
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild })),
                    p = nativeRoles(bot),
                    roles = rolesBoundary()
                yield* bot.ready()
                let lists = 0
                const remote = levelsBoundary({
                    work: (input) =>
                        Effect.gen(function* () {
                            const op = input.operation
                            if (op.type === "list") {
                                lists++
                                if (lists === 1)
                                    return {
                                        type: "accounts" as const,
                                        accounts: [account(p.targetId, [], [], 1), account(p.targetId, [], [], 2)],
                                        sweepPending: false,
                                    }
                                assert.equal(yield* Clock.currentTimeMillis, 60000)
                                yield* Deferred.succeed(secondPass, undefined)
                                return { type: "accounts" as const, accounts: [], sweepPending: false }
                            }
                            if (op.type === "done" && op.mark === 1) {
                                yield* Deferred.succeed(first, undefined)
                                return yield* Effect.fail(new LevelingStoreError({ operation: "work", status: 409 }))
                            }
                            if (op.type === "done") yield* Deferred.succeed(later, undefined)
                            return { type: "progress" as const, recorded: true }
                        }),
                })
                const worker = yield* startLevelRoleWorker(remote.store, roles.store, f.ids.guild, bot.client)
                yield* worker.notify()
                yield* Deferred.await(first)
                yield* Deferred.await(later)
                yield* TestClock.adjust("60 seconds")
                assert.equal(lists, 1)
                yield* worker.notify()
                yield* Deferred.await(secondPass)
                assert.equal(lists, 2)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("replace pass adds the new highest reward and removes the older owned reward with a fresh member read between them", async () => {
    const f = createFixtures()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild })),
                    p = nativeRoles(bot),
                    roles = rolesBoundary()
                // Member holds the older reward role (p.role) and an unrelated role (p.targetRole)
                p.roleIds.add(p.role.id)
                yield* bot.ready()
                const remote = levelsBoundary({ work: () => Effect.succeed({ type: "progress", recorded: true }) })
                const seenSnapshots: Array<{ roleId: string; present: string[] }> = []
                let nextAttempt = 0
                roles.store.evaluate = (input) =>
                    Effect.sync(() => {
                        if (input.operation.type !== "level-sync") throw new Error("Expected level-sync")
                        const targetRoleId = input.operation.roleId
                        seenSnapshots.push({ roleId: targetRoleId, present: [...input.context.roleIds].sort() })
                        const action = targetRoleId === p.second.id ? ("add" as const) : ("remove" as const)
                        const grant: RolesGrant = {
                            attemptId: `synthetic_replace_${++nextAttempt}`,
                            ownershipId: `synthetic_owner_${targetRoleId}`,
                            generation: 1,
                            sourceId: input.sourceId,
                            action,
                            userId: p.targetId,
                            joinedAt: input.context.joinedAt,
                            roleId: targetRoleId,
                            botId: f.ids.bot,
                            expectedPresent: action === "remove",
                            consumerKey: "level",
                            dispatchExpiresAt: 180000,
                            nativeDeadlineMs: 5000,
                        }
                        roles.attempts.set(grant.attemptId, { ...grant, createdAt: 0, outcome: "pending" })
                        return { duplicate: false, status: "reserved", acknowledgment, grant }
                    })
                yield* processLevelAccount(
                    remote.store,
                    roles.store,
                    f.ids.guild,
                    bot.client,
                    account(
                        p.targetId,
                        [p.second.id, p.role.id],
                        [{ roleId: p.role.id, joinedAt: "2026-01-01T00:00:00.000Z" }],
                    ),
                )
                assert.equal(p.add.requests().length, 1)
                assert.equal(p.remove.requests().length, 1)
                // The second evaluation read fresh roles showing the newly granted role before removing the old one
                assert.equal(seenSnapshots[0]!.roleId, p.second.id)
                assert.equal(seenSnapshots[0]!.present.includes(p.second.id), false)
                assert.equal(seenSnapshots[1]!.roleId, p.role.id)
                assert.equal(seenSnapshots[1]!.present.includes(p.second.id), true)
                assert.equal(seenSnapshots[1]!.present.includes(p.role.id), true)
                // Final live roles hold the new highest reward and the unrelated role, without the older reward
                assert.equal(p.roleIds.has(p.second.id), true)
                assert.equal(p.roleIds.has(p.role.id), false)
                assert.equal(p.roleIds.has(p.targetRole.id), true)
                assert.deepEqual(operations(remote.calls, "done"), [
                    { type: "done", userId: p.targetId, mark: 3, complete: true },
                ])
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("a refused old-reward removal in replace mode still adds the new highest reward and keeps the account dirty until retry", async () => {
    const f = createFixtures()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(createBotOptions({ token, serverId: f.ids.guild })),
                    p = nativeRoles(bot),
                    roles = rolesBoundary()
                p.roleIds.add(p.role.id)
                yield* bot.ready()
                const remote = levelsBoundary({ work: () => Effect.succeed({ type: "progress", recorded: true }) })
                let blockRemoval = true,
                    nextAttempt = 0
                roles.store.evaluate = (input) => {
                    if (input.operation.type !== "level-sync") throw new Error("Expected level-sync")
                    const targetRoleId = input.operation.roleId
                    if (targetRoleId === p.role.id && blockRemoval)
                        return Effect.fail(new RolesStoreError({ operation: "evaluate", status: 403 }))
                    if (targetRoleId === p.second.id && input.context.roleIds.includes(p.second.id))
                        return Effect.succeed({ duplicate: false, status: "unchanged", acknowledgment })
                    const action = targetRoleId === p.second.id ? ("add" as const) : ("remove" as const)
                    const grant: RolesGrant = {
                        attemptId: `synthetic_replace_retry_${++nextAttempt}`,
                        ownershipId: `synthetic_owner_${targetRoleId}`,
                        generation: 1,
                        sourceId: input.sourceId,
                        action,
                        userId: p.targetId,
                        joinedAt: input.context.joinedAt,
                        roleId: targetRoleId,
                        botId: f.ids.bot,
                        expectedPresent: action === "remove",
                        consumerKey: "level",
                        dispatchExpiresAt: 180000,
                        nativeDeadlineMs: 5000,
                    }
                    roles.attempts.set(grant.attemptId, { ...grant, createdAt: 0, outcome: "pending" })
                    return Effect.succeed({ duplicate: false, status: "reserved", acknowledgment, grant })
                }
                yield* processLevelAccount(
                    remote.store,
                    roles.store,
                    f.ids.guild,
                    bot.client,
                    account(
                        p.targetId,
                        [p.second.id, p.role.id],
                        [{ roleId: p.role.id, joinedAt: "2026-01-01T00:00:00.000Z" }],
                        3,
                    ),
                )
                assert.equal(p.roleIds.has(p.second.id), true)
                assert.equal(p.roleIds.has(p.role.id), true)
                assert.deepEqual(operations(remote.calls, "done"), [
                    { type: "done", userId: p.targetId, mark: 3, complete: false, held: true },
                ])
                // Once hierarchy is fixed, the retry keeps the new role and removes the old one
                blockRemoval = false
                yield* processLevelAccount(
                    remote.store,
                    roles.store,
                    f.ids.guild,
                    bot.client,
                    account(
                        p.targetId,
                        [p.second.id, p.role.id],
                        [{ roleId: p.role.id, joinedAt: "2026-01-01T00:00:00.000Z" }],
                        4,
                    ),
                )
                assert.equal(p.roleIds.has(p.second.id), true)
                assert.equal(p.roleIds.has(p.role.id), false)
                assert.deepEqual(operations(remote.calls, "done").at(-1), {
                    type: "done",
                    userId: p.targetId,
                    mark: 4,
                    complete: true,
                })
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})
