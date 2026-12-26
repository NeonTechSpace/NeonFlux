import assert from "node:assert/strict"
import test from "node:test"
import type { RolesEvaluateRequest } from "@neonflux/contracts/roles"
import type { RolesMemberContext } from "@neonflux/contracts/shared"
import type {
    OnboardingGetRequest,
    OnboardingManageRequest,
    OnboardingMemberRequest,
    OnboardingProgress,
    OnboardingSettings,
    OnboardingView,
} from "@neonflux/contracts/onboarding"
import type { PresetApplyRequest, PresetChange, PresetPlan } from "@neonflux/contracts/presets"
import { Permissions } from "@neontechspace/fluxerly/effect"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Deferred, Effect } from "effect"
import { TestClock } from "effect/testing"
import type { AnalyticsStore } from "../src/analytics-store.ts"
import { createBotOptions } from "../src/bot.ts"
import { audiences, helpCard } from "../src/help.ts"
import type { HelpDeskStore } from "../src/helpdesk-store.ts"
import { onboardingCritical, onboardingPublic, parseOnboardingCommand } from "../src/onboarding-command.ts"
import { OnboardingStoreError, type OnboardingStore } from "../src/onboarding-store.ts"
import { createOnboardingRuntime } from "../src/onboarding.ts"
import { withRoleMember } from "../src/roles.ts"
import { parsePresetCommand } from "../src/preset-command.ts"
import { PresetStoreError, type PresetStore } from "../src/preset-store.ts"
import { moderationRechecks } from "../src/protections.ts"
import { responsesRechecks } from "../src/responses.ts"
import type { ResponseStore } from "../src/responses-store.ts"
import { boundary, platform, token } from "./moderation-fixture.ts"
import { rolesBoundary } from "./roles-fixture.ts"
import { nativeRoles } from "./roles-native-fixture.ts"
import { greetingsBoundary } from "./welcome-fixture.ts"

// An in-memory onboarding backend. progress answers each member, and every request is kept
function onboardingBoundary(view: OnboardingView, progress: (context: RolesMemberContext) => OnboardingProgress) {
    const gets: OnboardingGetRequest[] = [],
        manages: OnboardingManageRequest[] = [],
        members: OnboardingMemberRequest[] = [],
        gone: string[][] = []
    const store: OnboardingStore = {
        get: (input) =>
            Effect.sync(() => {
                gets.push(input)
                return structuredClone(view)
            }),
        manage: (input) =>
            Effect.sync(() => {
                manages.push(structuredClone(input))
                return structuredClone(view)
            }),
        member: (input) =>
            Effect.sync(() => {
                members.push(structuredClone(input))
                return progress(input.context)
            }),
        gone: (input) =>
            Effect.sync(() => {
                gone.push([...input.channelIds])
                return null
            }),
    }
    return { store, gets, manages, members, gone }
}
const settings = (roleId: string): OnboardingSettings => ({
    enabled: true,
    delivery: "welcome",
    steps: [
        { type: "panel", name: "colors" },
        { type: "link", channelId: "70", text: "Say hello" },
    ],
    completionRoleId: roleId,
})

test("Commands parse as the help describes, and only the member checklist is public", () => {
    assert.deepEqual(parseOnboardingCommand([]), { type: "progress" })
    assert.deepEqual(parseOnboardingCommand(["reconcile", "<@123>"]), { type: "reconcile", userId: "123" })
    assert.deepEqual(parseOnboardingCommand(["add", "panel", "Colors"]), {
        type: "add",
        step: { type: "panel", name: "colors" },
    })
    assert.deepEqual(parseOnboardingCommand(["add", "link", "<#123>", "Say", "hello"]), {
        type: "add",
        step: { type: "link", channelId: "123", text: "Say hello" },
    })
    assert.deepEqual(parseOnboardingCommand(["role", "none"]), { type: "role", roleId: null })
    assert.deepEqual(parseOnboardingCommand(["remove", "2"]), { type: "remove", position: 2 })
    assert.deepEqual(parseOnboardingCommand(["delivery", "dm"]), { type: "delivery", delivery: "dm" })
    for (const invalid of [
        ["remove", "6"],
        ["add", "link", "<#123>", "x".repeat(101)],
        ["add", "panel"],
        ["delivery", "goodbye"],
    ])
        assert.equal("error" in parseOnboardingCommand(invalid), true)
    assert.deepEqual(
        [[], ["help"], ["on"], ["off"], ["status"]].map((args) => [
            onboardingPublic(parseOnboardingCommand(args)),
            onboardingCritical(parseOnboardingCommand(args)),
        ]),
        [
            [true, false],
            [true, false],
            [false, false],
            [false, true],
            [false, true],
        ],
    )
    assert.deepEqual(parsePresetCommand(["apply", "Strict", "0A1B2C3D"]), {
        type: "apply",
        name: "strict",
        token: "0a1b2c3d",
    })
    assert.deepEqual(parsePresetCommand([]), { type: "list" })
    assert.equal("error" in parsePresetCommand(["apply", "chaos"]), true)
    assert.deepEqual(parsePresetCommand(["show", "strict", "all"]), { type: "show", name: "strict", all: true })
    assert.deepEqual(parsePresetCommand(["show", "strict", "all", "next"]), {
        type: "show",
        name: "strict",
        all: true,
        next: true,
    })
    for (const invalid of [
        ["show", "strict", "next"],
        ["show", "strict", "all", "2"],
        ["show", "strict", "every"],
    ])
        assert.equal("error" in parsePresetCommand(invalid), true)
    // Every member sees their checklist command in help, and managers see presets
    assert.equal(JSON.stringify(helpCard("!", audiences(0n), "roles")).includes("!onboarding"), true)
    assert.equal(JSON.stringify(helpCard("!", audiences(Permissions.ManageGuild), "setup")).includes("!preset"), true)
})

test("A role change that may finish the checklist asks the backend once and adds the completion role through the role lifecycle", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const roles = rolesBoundary(),
                    serverId = createFixtures().ids.guild
                let done = false
                const remote = onboardingBoundary({ revision: 1, settings: settings("0"), roleSteps: [] }, () =>
                    done
                        ? {
                              enabled: true,
                              steps: [{ text: "Pick your colors roles", state: "done" }],
                              complete: true,
                              completedAt: 1,
                              grant: { sourceId: "onboarding_synthetic", roleId: completion },
                          }
                        : {
                              enabled: true,
                              steps: [{ text: "Pick your colors roles", state: "open" }],
                              complete: false,
                          },
                )
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId }, { roles: roles.store, onboarding: remote.store }),
                    ),
                    f = bot.fixtures,
                    p = nativeRoles(bot)
                const completion = p.second.id
                remote.store.get = (input) =>
                    Effect.sync(() => {
                        remote.gets.push(input)
                        return { revision: 1, settings: settings(completion), roleSteps: [[p.role.id]] }
                    })
                yield* bot.ready()
                const update = (roleIds: string[]) =>
                    bot
                        .emit("GUILD_MEMBER_UPDATE", {
                            ...f.member({ user: f.user({ id: p.targetId }), roles: roleIds }),
                            guild_id: f.ids.guild,
                        })
                        .pipe(Effect.andThen(bot.idle()))
                // Without a role of every step nothing is asked
                yield* update([p.targetRole.id])
                assert.deepEqual([remote.gets.length, remote.members.length], [1, 0])
                done = true
                yield* update([p.targetRole.id, p.role.id])
                assert.equal(remote.members.length, 1)
                assert.equal(remote.members[0]!.context.userId, p.targetId)
                // Startup reads the role state, then the completion role is one evaluate, dispatch and outcome
                const changes = roles.calls.filter(
                    (call) => call.method !== "observe" && call.method !== "reactionJobs",
                )
                assert.deepEqual(
                    changes.map((call) => call.method),
                    ["evaluate", "dispatch", "outcome"],
                )
                assert.deepEqual((changes[0]!.input as RolesEvaluateRequest).operation, {
                    type: "onboarding",
                    roleId: completion,
                })
                assert.equal(p.add.requests().length, 1)
                assert.equal(p.roleIds.has(completion), true)
                // A member seen finished costs nothing on later role changes
                yield* update([p.targetRole.id, p.role.id, completion])
                assert.deepEqual([remote.gets.length, remote.members.length, p.add.requests().length], [1, 1, 1])
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

// The member's role line is held until the test releases it, as their autorole round holds it. The node timeout only guards a hang
test(
    "A checklist check for a member whose role work is running waits in their line, so the handlers and other members never wait for it",
    { timeout: 60000 },
    async () => {
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const roles = rolesBoundary(),
                        serverId = createFixtures().ids.guild
                    const remote = onboardingBoundary({ revision: 1, settings: settings("0"), roleSteps: [] }, () => ({
                        enabled: true,
                        steps: [{ text: "Pick your colors roles", state: "open" }],
                        complete: false,
                    }))
                    const bot = yield* createTestBot(
                            createBotOptions({ token, serverId }, { roles: roles.store, onboarding: remote.store }),
                        ),
                        f = bot.fixtures,
                        p = nativeRoles(bot),
                        held = yield* Deferred.make<void>(),
                        release = yield* Deferred.make<void>(),
                        otherChecked = yield* Deferred.make<void>()
                    const member = remote.store.member
                    remote.store.member = (input) =>
                        member(input).pipe(
                            Effect.tap(() =>
                                input.context.userId === f.ids.user
                                    ? Deferred.succeed(otherChecked, undefined)
                                    : Effect.void,
                            ),
                        )
                    remote.store.get = (input) =>
                        Effect.sync(() => {
                            remote.gets.push(input)
                            return { revision: 1, settings: settings(p.second.id), roleSteps: [[p.role.id]] }
                        })
                    // Each reply is kept, and reply(n) waits for the nth
                    const replies: { content?: string; embeds?: { title?: string }[] }[] = [],
                        sent: Deferred.Deferred<void>[] = []
                    p.send.remove()
                    bot.rest.respond("POST /channels/:id/messages", (request) => {
                        replies.push(request.body as (typeof replies)[number])
                        sent[replies.length - 1]?.pipe((waiting) => Deferred.doneUnsafe(waiting, Effect.void))
                        return { body: f.message({ channel_id: request.path.split("/")[2], author: f.botUser() }) }
                    })
                    const reply = (index: number) =>
                        Effect.suspend(() => {
                            while (sent.length <= index) sent.push(Deferred.makeUnsafe<void>())
                            if (replies.length > index) Deferred.doneUnsafe(sent[index]!, Effect.void)
                            return Deferred.await(sent[index]!)
                        })
                    yield* bot.ready()
                    yield* Effect.forkChild(
                        withRoleMember(
                            bot.client,
                            p.targetId,
                            Deferred.succeed(held, undefined).pipe(Effect.andThen(Deferred.await(release))),
                            serverId,
                        ),
                    )
                    yield* Deferred.await(held)
                    // A role change that may finish the checklist, then another member's, then the member's own !onboarding, then another
                    // member's command. Member updates run one at a time, as messages do
                    const update = (userId: string, roleIds: string[]) =>
                        bot.emit("GUILD_MEMBER_UPDATE", {
                            ...f.member({ user: f.user({ id: userId }), roles: roleIds }),
                            guild_id: f.ids.guild,
                        })
                    yield* update(p.targetId, [p.targetRole.id, p.role.id])
                    yield* update(p.targetId, [p.targetRole.id, p.role.id, p.second.id])
                    yield* update(f.ids.user, [p.role.id])
                    yield* Deferred.await(otherChecked)
                    yield* bot.emit(
                        "MESSAGE_CREATE",
                        f.message({ content: "!onboarding", author: f.user({ id: p.targetId }) }),
                    )
                    yield* reply(0)
                    yield* bot.emit("MESSAGE_CREATE", f.message({ content: "!onboarding help" }))
                    yield* reply(1)
                    assert.equal(
                        replies[0]!.content,
                        "Your other role changes finish first. NeonFlux replies here when your checklist is checked",
                    )
                    assert.equal(replies.length, 2)
                    assert.deepEqual(
                        remote.members.map((row) => row.context.userId),
                        [f.ids.user],
                    )
                    yield* Deferred.succeed(release, undefined)
                    yield* bot.idle()
                    // The member's checks ran after their line was released, one for both role changes, since it reads the member when it
                    // starts, and one for !onboarding, and their answer followed
                    assert.deepEqual(
                        remote.members.map((row) => row.context.userId),
                        [f.ids.user, p.targetId, p.targetId],
                    )
                    assert.equal(replies.at(-1)!.embeds?.[0]?.title, "Your newcomer checklist")
                    assert.equal(bot.failures().length, 0)
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        )
    },
)

test("A member who finishes the checklist, leaves and rejoins finishes it again as a new membership", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const roles = rolesBoundary(),
                    serverId = createFixtures().ids.guild
                const remote = onboardingBoundary({ revision: 1, settings: settings("0"), roleSteps: [] }, () => ({
                    enabled: true,
                    steps: [{ text: "Pick your colors roles", state: "done" }],
                    complete: true,
                    completedAt: 1,
                    grant: { sourceId: `onboarding_${remote.members.length}`, roleId: completion },
                }))
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId }, { roles: roles.store, onboarding: remote.store }),
                    ),
                    f = bot.fixtures,
                    p = nativeRoles(bot)
                const completion = p.second.id
                remote.store.get = (input) =>
                    Effect.sync(() => {
                        remote.gets.push(input)
                        return { revision: 1, settings: settings(completion), roleSteps: [[p.role.id]] }
                    })
                let joinedAt = "2026-10-10T00:00:00.000Z"
                const member = () =>
                    f.member({
                        user: f.user({ id: p.targetId }),
                        roles: [...p.roleIds],
                        joined_at: joinedAt,
                        communication_disabled_until: null,
                    })
                p.target.remove()
                bot.rest.respond(`GET /guilds/${serverId}/members/${p.targetId}`, () => ({ body: member() }))
                yield* bot.ready()
                const update = () =>
                    bot
                        .emit("GUILD_MEMBER_UPDATE", { ...member(), guild_id: serverId })
                        .pipe(Effect.andThen(bot.idle()))
                p.roleIds.add(p.role.id)
                yield* update()
                assert.deepEqual([remote.members.length, p.add.requests().length], [1, 1])
                // The same membership costs nothing more
                yield* update()
                assert.deepEqual([remote.members.length, p.add.requests().length], [1, 1])
                // The member leaves, rejoins later and finishes the steps again
                yield* bot.emit("GUILD_MEMBER_REMOVE", { guild_id: serverId, user: f.user({ id: p.targetId }) })
                p.roleIds.clear()
                p.roleIds.add(p.targetRole.id)
                joinedAt = "2026-10-20T00:00:00.000Z"
                yield* bot.emit("GUILD_MEMBER_ADD", { ...member(), guild_id: serverId })
                yield* bot.idle()
                p.roleIds.add(p.role.id)
                yield* update()
                assert.deepEqual(
                    remote.members.map((request) => request.context.joinedAt),
                    ["2026-10-10T00:00:00.000Z", joinedAt],
                )
                assert.equal(p.add.requests().length, 2)
                assert.equal(p.roleIds.has(completion), true)
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("The checklist is read again after ten minutes, and a changed checklist is used at once", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const remote = onboardingBoundary({ revision: 1, settings: settings("1"), roleSteps: [["5"]] }, () => ({
                    enabled: true,
                    steps: [],
                    complete: false,
                }))
                const runtime = createOnboardingRuntime(remote.store, undefined, "1")
                yield* runtime.current
                yield* runtime.current
                assert.equal(remote.gets.length, 1)
                yield* TestClock.adjust("10 minutes")
                yield* runtime.current
                assert.equal(remote.gets.length, 2)
                yield* runtime.updated({
                    revision: 2,
                    settings: { ...settings("1"), enabled: false },
                    roleSteps: [["5"]],
                })
                assert.equal((yield* runtime.current)?.settings.enabled, false)
                assert.equal(remote.gets.length, 2)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("A failed read keeps the last checklist, and members who changed roles before the first one are looked at later", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const remote = onboardingBoundary({ revision: 1, settings: settings("1"), roleSteps: [["5"]] }, () => ({
                        enabled: true,
                        steps: [],
                        complete: false,
                    })),
                    works = remote.store.get
                const bot = yield* createTestBot({ token: "synthetic-onboarding-token" }),
                    p = nativeRoles(bot),
                    runtime = createOnboardingRuntime(remote.store, undefined, bot.fixtures.ids.guild)
                const fails = () => Effect.fail(new OnboardingStoreError({ operation: "get", status: 503 }))
                const changed = (userId: string, roleIds: string[]) =>
                    runtime
                        .memberUpdated(bot.client, {
                            userId,
                            roleIds,
                            joinedAt: "2026-10-10T00:00:00.000Z",
                            isBot: false,
                        })
                        .pipe(Effect.andThen(bot.idle()))
                remote.store.get = fails
                yield* changed(p.targetId, ["5"])
                yield* changed(p.targetId, ["5"])
                assert.equal(remote.members.length, 0)
                // Staff who ask read it again at once, and the next role change of anyone brings the missed member along
                remote.store.get = works
                assert.equal((yield* runtime.read).revision, 1)
                yield* changed(bot.fixtures.ids.user, [])
                assert.deepEqual(
                    remote.members.map((row) => row.context.userId),
                    [p.targetId],
                )
                remote.store.get = fails
                yield* TestClock.adjust("10 minutes")
                assert.equal((yield* runtime.current)?.revision, 1)
                remote.store.get = works
                const reads = remote.gets.length
                yield* TestClock.adjust("1 minute")
                yield* runtime.current
                assert.equal(remote.gets.length, reads + 1)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("Staff read that the checklist's greeting is off and that a step's channel is gone, and settle an unconfirmed completion role", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const roles = rolesBoundary(),
                    serverId = createFixtures().ids.guild
                const remote = onboardingBoundary({ revision: 1, settings: settings("9"), roleSteps: [["9"]] }, () => ({
                    enabled: true,
                    steps: [],
                    complete: false,
                }))
                const greetings = greetingsBoundary()
                greetings.policy.welcome = false
                const bot = yield* createTestBot(
                        createBotOptions(
                            { token, serverId },
                            { roles: roles.store, onboarding: remote.store, greetings: greetings.store },
                        ),
                    ),
                    f = bot.fixtures,
                    p = nativeRoles(bot)
                bot.rest.respond("GET /guilds/:id/channels", { body: [f.channel({ id: f.ids.channel })] })
                yield* bot.ready()
                const send = (content: string) =>
                    bot.emit("MESSAGE_CREATE", f.message({ content })).pipe(
                        Effect.andThen(bot.idle()),
                        Effect.map(() => JSON.stringify(p.send.requests().at(-1)!.body)),
                    )
                assert.match(
                    yield* send("!onboarding on"),
                    /checklist is on\. The welcome greeting is off, so new members/,
                )
                const status = yield* send("!onboarding status")
                assert.match(status, /The welcome greeting is off/)
                assert.match(status, /2\. Say hello\. Its channel was deleted/)
                assert.deepEqual(remote.gone, [["70"]])
                greetings.policy.welcome = true
                assert.doesNotMatch(yield* send("!onboarding on"), /greeting is off/)
                // The channel's delete event takes the step off the list without a command
                yield* bot.emit("CHANNEL_DELETE", f.channel({ id: "70" })).pipe(Effect.andThen(bot.idle()))
                yield* bot.emit("CHANNEL_DELETE", f.channel({ id: f.nextId() })).pipe(Effect.andThen(bot.idle()))
                assert.deepEqual(remote.gone, [["70"], ["70"]])
                assert.match(
                    yield* send(`!onboarding reconcile <@${p.targetId}>`),
                    /No unconfirmed role change for this member/,
                )
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("Members see their checklist, and only the owner or an Administrator changes it", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const roles = rolesBoundary(),
                    serverId = createFixtures().ids.guild
                const remote = onboardingBoundary({ revision: 1, settings: settings("9"), roleSteps: [["9"]] }, () => ({
                    enabled: true,
                    complete: false,
                    steps: [
                        { text: "Pick your colors roles in <#31>", state: "done" },
                        { text: "Accept the server rules in <#30>", state: "open" },
                        { text: "<#32> Say hello", state: "info" },
                    ],
                }))
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId }, { roles: roles.store, onboarding: remote.store }),
                    ),
                    f = bot.fixtures,
                    p = platform(bot)
                yield* bot.ready()
                const send = (content: string) =>
                    bot.emit("MESSAGE_CREATE", f.message({ content })).pipe(Effect.andThen(bot.idle()))
                const replies = () => p.replies.requests().map((row) => (row.body as { embeds?: object[] }).embeds?.[0])
                yield* send("!onboarding")
                assert.deepEqual(replies().at(-1), {
                    color: 0x5560e6,
                    title: "Your newcomer checklist",
                    description:
                        "Done: Pick your colors roles in <#31>\nTo do: Accept the server rules in <#30>\nVisit: <#32> Say hello",
                })
                assert.equal(remote.members[0]!.context.userId, f.ids.user)
                yield* send("!onboarding add panel colors")
                assert.deepEqual(
                    remote.manages.map((row) => [row.operation, row.actor.userId]),
                    [[{ type: "step-add", step: { type: "panel", name: "colors" } }, f.ids.user]],
                )
                // A change answers with one line that names it, and the full checklist stays in !onboarding status
                assert.equal(
                    (p.replies.requests().at(-1)!.body as { content: string }).content,
                    "Step added: Roles from the colors reaction panel. The checklist has 2 steps now",
                )
                yield* send("!onboarding on")
                assert.equal(
                    (p.replies.requests().at(-1)!.body as { content: string }).content,
                    "The newcomer checklist is on",
                )
                yield* send("!onboarding status")
                assert.deepEqual(replies().at(-1), {
                    color: 0x5560e6,
                    title: "Newcomer checklist",
                    fields: [
                        { name: "Status", value: "On" },
                        { name: "Sent with", value: "The welcome greeting" },
                        { name: "Steps", value: "1. Roles from the colors reaction panel\n2. <#70> Say hello" },
                        { name: "Completion role", value: "<@&9>" },
                    ],
                })
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const remote = onboardingBoundary({ revision: 1, settings: settings("9"), roleSteps: [] }, () => ({
                        enabled: false,
                        steps: [],
                        complete: false,
                    })),
                    serverId = createFixtures().ids.guild
                const bot = yield* createTestBot(createBotOptions({ token, serverId }, { onboarding: remote.store })),
                    f = bot.fixtures
                const p = platform(bot, {
                    actorOwner: false,
                    actorPermissions:
                        Permissions.ViewChannel |
                        Permissions.SendMessages |
                        Permissions.ManageGuild |
                        Permissions.ManageRoles,
                })
                yield* bot.ready()
                yield* bot.emit("MESSAGE_CREATE", f.message({ content: "!onboarding on" }))
                yield* bot.idle()
                yield* bot.emit("MESSAGE_CREATE", f.message({ content: "!onboarding" }))
                yield* bot.idle()
                assert.deepEqual(
                    p.replies.requests().map((row) => (row.body as { content: string }).content),
                    [
                        "Only the server owner or an Administrator can change the newcomer checklist",
                        "This server has no newcomer checklist",
                    ],
                )
                assert.equal(remote.manages.length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("Presets show their changes with a confirmation code, and applying sends the code the manager confirmed", async () => {
    const plan: PresetPlan = {
        name: "gaming",
        kind: "community",
        description: "Leveling with quick XP and events for game nights",
        token: "0a1b2c3d",
        changes: [
            { family: "leveling", setting: "leveling", from: "off", to: "on" },
            { family: "events", setting: "events", from: "off", to: "on" },
        ],
    }
    const applied: PresetApplyRequest[] = []
    const presets: PresetStore = {
        plans: () => Effect.succeed({ presets: [plan] }),
        apply: (input) =>
            Effect.sync(() => {
                applied.push(input)
                return { plan }
            }),
    }
    for (const owner of [true, false])
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const bot = yield* createTestBot(
                            createBotOptions({ token, serverId: createFixtures().ids.guild }, { presets }),
                        ),
                        f = bot.fixtures
                    const p = platform(
                        bot,
                        owner
                            ? {}
                            : {
                                  actorOwner: false,
                                  actorPermissions:
                                      Permissions.ViewChannel | Permissions.SendMessages | Permissions.ManageGuild,
                              },
                    )
                    yield* bot.ready()
                    for (const content of ["!preset show gaming", "!preset apply gaming 0a1b2c3d"]) {
                        yield* bot.emit("MESSAGE_CREATE", f.message({ content }))
                        yield* bot.idle()
                    }
                    const replies = p.replies
                        .requests()
                        .map((row) => row.body as { content?: string; embeds?: object[] })
                    assert.deepEqual(replies[0]!.embeds, [
                        {
                            color: 0x5560e6,
                            title: "Preset gaming",
                            description:
                                "Leveling with quick XP and events for game nights\n`!preset show gaming all` lists each change",
                            fields: [
                                { name: "Kind", value: "Community" },
                                { name: "Changes", value: "Changes 2 settings" },
                                { name: "Confirm", value: "`!preset apply gaming 0a1b2c3d`" },
                            ],
                        },
                    ])
                    assert.equal(
                        replies[1]!.content,
                        owner
                            ? "Applied gaming. It changed 2 settings"
                            : "Only the server owner or an Administrator can apply a preset",
                    )
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        )
    assert.deepEqual(
        applied.map((row) => [row.name, row.token]),
        [["gaming", "0a1b2c3d"]],
    )
})

test("A preset preview counts its changes, and all lists each one ten to a page", async () => {
    const changes: PresetChange[] = [
        ...Array.from({ length: 8 }, (_, i): PresetChange => ({
            family: "moderation",
            setting: `setting ${i + 1}`,
            from: "off",
            to: "on",
        })),
        ...Array.from({ length: 4 }, (_, i): PresetChange => ({
            family: "moderation",
            setting: `rule preset-${i + 1}`,
            from: "none",
            to: "spam, delete at 6 in 10 seconds",
        })),
        {
            family: "moderation",
            setting: "rule preset-lookalikes",
            from: "deceptive-links, log",
            to: "deceptive-links, delete",
        },
    ]
    const plan: PresetPlan = {
        name: "strict",
        kind: "security",
        description: "Strong protection",
        token: "0a1b2c3d",
        changes,
    }
    const presets: PresetStore = {
        plans: () => Effect.succeed({ presets: [plan] }),
        apply: () => Effect.succeed({ plan }),
    }
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: createFixtures().ids.guild }, { presets }),
                    ),
                    f = bot.fixtures,
                    p = platform(bot)
                yield* bot.ready()
                const say = (content: string) =>
                    Effect.gen(function* () {
                        yield* bot.emit("MESSAGE_CREATE", f.message({ content }))
                        yield* bot.idle()
                        return p.replies.requests().at(-1)!.body as {
                            content?: string
                            embeds?: { description: string; fields?: { name: string; value: string }[] }[]
                        }
                    })
                const shown = (yield* say("!preset show strict")).embeds![0]!
                assert.equal(
                    shown.fields!.find((x) => x.name === "Changes")!.value,
                    "Changes 8 settings, adds 4 automod rules and updates 1 automod rule",
                )
                const first = (yield* say("!preset show strict all")).embeds![0]!
                assert.deepEqual(first.description.split("\n"), [
                    ...Array.from({ length: 8 }, (_, i) => `Setting ${i + 1}: off → on`),
                    "Adds automod rule preset-1: spam, delete at 6 in 10 seconds",
                    "Adds automod rule preset-2: spam, delete at 6 in 10 seconds",
                    "Confirm with `!preset apply strict 0a1b2c3d`",
                ])
                assert.deepEqual(first.fields, [{ name: "Next", value: "`!preset show strict all next`" }])
                const second = (yield* say("!preset show strict all next")).embeds![0]!
                assert.deepEqual(second.description.split("\n").slice(-2), [
                    "Automod rule preset-lookalikes: deceptive-links, log → deceptive-links, delete",
                    "Confirm with `!preset apply strict 0a1b2c3d`",
                ])
                assert.equal(
                    (yield* say("!preset show strict all next")).content,
                    "There is no next page to show. Send !preset show strict all to start the list again",
                )
                assert.equal(
                    (yield* say("!preset apply strict 0a1b2c3d")).content,
                    "Applied strict. It changed 8 settings, added 4 automod rules and updated 1 automod rule",
                )
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("Applying a preset in chat invalidates cached protection and autoresponder hints, and shutdown frees recheck hooks", async () => {
    const serverId = createFixtures().ids.guild
    const moderation = boundary()
    let responseEvaluateCalls = 0,
        presetApplied = false
    const responses = {
        evaluate: () =>
            Effect.sync(() => {
                responseEvaluateCalls++
                return presetApplied ? { send: false as const } : { send: false as const, autoIdle: true as const }
            }),
    } as unknown as ResponseStore
    const plan: PresetPlan = {
        name: "strict",
        kind: "security",
        description: "Strong protection",
        token: "0a1b2c3d",
        changes: [{ family: "moderation", setting: "automod", from: "off", to: "on" }],
    }
    const presets: PresetStore = {
        plans: () => Effect.succeed({ presets: [plan] }),
        apply: () =>
            Effect.sync(() => {
                presetApplied = true
                moderation.current.automodEnabled = true
                return { plan }
            }),
    }
    const messageChecks = () =>
        moderation.calls.filter((call) => call.method === "evaluate" || call.method === "gate").length
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId }, { presets, moderation: moderation.store, responses }),
                    ),
                    f = bot.fixtures
                platform(bot)
                yield* bot.ready()
                assert.equal(moderationRechecks.has(serverId), true)
                assert.equal(responsesRechecks.has(serverId), true)
                assert.equal(
                    moderation.calls.some((call) => call.method === "observe"),
                    true,
                )
                // Startup observe learned protection-off, so ordinary chat skips moderation and learns autoresponder-idle
                yield* bot.emit("MESSAGE_CREATE", f.message({ content: "ordinary one" }))
                yield* bot.idle()
                assert.equal(messageChecks(), 0)
                assert.equal(responseEvaluateCalls, 1)
                // Second message uses both caches (0 backend calls)
                yield* bot.emit("MESSAGE_CREATE", f.message({ content: "ordinary two" }))
                yield* bot.idle()
                assert.equal(messageChecks(), 0)
                assert.equal(responseEvaluateCalls, 1)
                // Applying a preset in chat invalidates both caches immediately
                yield* bot.emit("MESSAGE_CREATE", f.message({ content: "!preset apply strict 0a1b2c3d" }))
                yield* bot.idle()
                const checksBefore = messageChecks(),
                    respBefore = responseEvaluateCalls
                yield* bot.emit("MESSAGE_CREATE", f.message({ content: "ordinary three" }))
                yield* bot.idle()
                assert.equal(messageChecks() > checksBefore, true)
                assert.equal(responseEvaluateCalls, respBefore + 1)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
    // Runtime scope finalizers release both maps to prevent multi-server leaks
    assert.equal(moderationRechecks.has(serverId), false)
    assert.equal(responsesRechecks.has(serverId), false)
})

test("Applying a preset in chat reloads analytics and help desk settings without reloading on preview commands", async () => {
    const serverId = createFixtures().ids.guild
    let analyticsSettingsCalls = 0,
        helpDeskGetCalls = 0,
        analyticsEnabled = false,
        nudgeHours = 24
    const analytics = {
        settings: () =>
            Effect.sync(() => {
                analyticsSettingsCalls++
                return { enabled: analyticsEnabled, revision: analyticsSettingsCalls }
            }),
        record: () => Effect.succeed({ enabled: analyticsEnabled, recorded: true }),
    } as unknown as AnalyticsStore
    const helpDesk = {
        get: () =>
            Effect.sync(() => {
                helpDeskGetCalls++
                return {
                    settings: {
                        forumIds: [],
                        greeting: null,
                        solvedTag: "Solved",
                        nudgeHours,
                        guardChannelId: null,
                        autoArchive: false,
                        revision: helpDeskGetCalls,
                    },
                }
            }),
        work: () => Effect.succeed({ nudges: [], more: false, guard: null }),
    } as unknown as HelpDeskStore
    const plan: PresetPlan = {
        name: "support",
        kind: "community",
        description: "Support setup",
        token: "0a1b2c3d",
        changes: [
            { family: "helpdesk", setting: "help desk reply reminder hours", from: "24", to: "12" },
            { family: "analytics", setting: "analytics", from: "off", to: "on" },
        ],
    }
    const presets: PresetStore = {
        plans: () => Effect.succeed({ presets: [plan] }),
        apply: () =>
            Effect.sync(() => {
                analyticsEnabled = true
                nudgeHours = 12
                return { plan }
            }),
    }
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                        createBotOptions({ token, serverId }, { presets, analytics, helpDesk }),
                    ),
                    f = bot.fixtures
                platform(bot)
                yield* bot.ready()
                // Warm up analytics lazy initial settings read so the worker caches off state
                yield* bot.emit("MESSAGE_CREATE", f.message({ content: "hello" }))
                yield* bot.idle()
                const analyticsAfterWarmup = analyticsSettingsCalls,
                    helpDeskAfterStart = helpDeskGetCalls
                assert.equal(analyticsAfterWarmup, 1)
                // Preview commands do not reload analytics or help desk
                yield* bot.emit("MESSAGE_CREATE", f.message({ content: "!preset show support" }))
                yield* bot.idle()
                assert.equal(analyticsSettingsCalls, analyticsAfterWarmup)
                assert.equal(helpDeskGetCalls, helpDeskAfterStart)
                // Applying a preset reloads both immediately
                yield* bot.emit("MESSAGE_CREATE", f.message({ content: "!preset apply support 0a1b2c3d" }))
                yield* bot.idle()
                assert.equal(analyticsSettingsCalls, analyticsAfterWarmup + 1)
                assert.equal(helpDeskGetCalls, helpDeskAfterStart + 1)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("Preset apply surfaces actionable REFUSED errors instead of looping on !preset show for non-token 409 refusals", async () => {
    const plan: PresetPlan = {
        name: "gaming",
        kind: "community",
        description: "Leveling with quick XP and events for game nights",
        token: "0a1b2c3d",
        changes: [{ family: "events", setting: "events", from: "off", to: "on" }],
    }
    const cases: Array<[PresetStoreError, string]> = [
        [
            new PresetStoreError({
                operation: "apply",
                status: 409,
                code: "REFUSED",
                reason: "A custom command named event already exists. Rename or remove it before enabling events",
            }),
            "A custom command named event already exists. Rename or remove it before enabling events",
        ],
        [
            new PresetStoreError({
                operation: "apply",
                status: 409,
                code: "REFUSED",
                reason: "Settings changed since this preview. Review the updated changes and confirm again",
            }),
            "Settings changed since this preview, or a change on the website came later. Run `!preset show <name>` again and confirm its new code",
        ],
        [
            new PresetStoreError({ operation: "apply", status: 409 }),
            "Settings changed since this preview, or a change on the website came later. Run `!preset show <name>` again and confirm its new code",
        ],
        [
            new PresetStoreError({
                operation: "apply",
                status: 429,
                code: "REFUSED",
                reason: "This server is at its 100 automod rule limit. Remove rules before adding more",
            }),
            "This server is at its 100 automod rule limit. Remove rules before adding more",
        ],
    ]
    for (const [failure, expected] of cases) {
        const presets: PresetStore = {
            plans: () => Effect.succeed({ presets: [plan] }),
            apply: () => Effect.fail(failure),
        }
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const bot = yield* createTestBot(
                            createBotOptions({ token, serverId: createFixtures().ids.guild }, { presets }),
                        ),
                        f = bot.fixtures,
                        p = platform(bot)
                    yield* bot.ready()
                    yield* bot.emit("MESSAGE_CREATE", f.message({ content: "!preset apply gaming 0a1b2c3d" }))
                    yield* bot.idle()
                    const reply = p.replies.requests().at(-1)!.body as { content?: string }
                    assert.equal(reply.content, expected)
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        )
    }
})
