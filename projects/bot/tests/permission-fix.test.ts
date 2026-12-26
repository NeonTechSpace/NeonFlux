import assert from "node:assert/strict"
import test from "node:test"
import { ChannelOperationError, Permissions } from "@neontechspace/fluxerly/effect"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Cause, Effect, Redacted } from "effect"
import { createBotOptions } from "../src/bot.ts"
import { causeFix, fixSentence, labelList, nativeFix, permissionNames } from "../src/permission-fix.ts"
import { RolePermissionError, rolePermissionFix } from "../src/role-permissions.ts"
import { createModerationStore, ModerationStoreError } from "../src/moderation-store.ts"
import { createRolesStore, rolesErrorMessage } from "../src/roles-store.ts"
import { SafetyPermissionError } from "../src/safety-permissions.ts"
import { boundary, platform, token } from "./moderation-fixture.ts"
import { fakeClient } from "./backend-fake.ts"

test("the fix sentence names the permissions to grant, the channel they must reach and the roles to rank above", () => {
    assert.equal(fixSentence({ permissions: ["KickMembers"] }), "Grant Kick members to the NeonFlux role")
    assert.equal(
        fixSentence({
            permissions: permissionNames(Permissions.ManageGuild | Permissions.BanMembers | Permissions.ManageRoles),
        }),
        "Grant Ban members, Manage community and Manage roles to the NeonFlux role",
    )
    assert.equal(
        fixSentence({ permissions: ["SendMessages"], channelId: "11" }),
        "Grant Send messages to the NeonFlux role and allow it in <#11>",
    )
    assert.equal(
        fixSentence({ permissions: ["KickMembers"], roles: ["21"] }),
        "Grant Kick members to the NeonFlux role and move it above <@&21>",
    )
    assert.equal(fixSentence({ roles: ["21", "22"] }), "Move the NeonFlux role above <@&21> and <@&22>")
    // A Fluxer refusal names the permissions the SDK knows the operation needs
    const missingChannelPerms = new ChannelOperationError({
        operation: "channels.edit",
        reason: "rejected",
        outcome: "rejected",
        status: 403,
        apiError: {
            code: "missingPermissions",
            providerCode: "MISSING_PERMISSIONS",
            explanation: "The bot lacks the required permission",
        },
    })
    assert.equal(
        nativeFix(missingChannelPerms, "31"),
        "Grant Manage channels to the NeonFlux role and allow it in <#31>",
    )
    assert.equal(nativeFix({ details: {} }), undefined)
})

test("a failed dashboard job names the fix of the first failure that has one, as chat does", () => {
    const refused = new ChannelOperationError({
        operation: "channels.create",
        reason: "rejected",
        outcome: "rejected",
        status: 403,
        apiError: {
            code: "missingPermissions",
            providerCode: "MISSING_PERMISSIONS",
            explanation: "The bot lacks the required permission",
        },
    })
    assert.deepEqual(causeFix(Cause.fail(refused), "31"), {
        reason: "Grant Manage channels to the NeonFlux role and allow it in <#31>",
    })
    const role = new RolePermissionError({ stage: "role", roleId: "41", reason: "privileged" })
    assert.deepEqual(
        causeFix(Cause.combine(Cause.fail(new Error("Unrelated")), Cause.fail(role)), undefined, (error) =>
            error instanceof RolePermissionError ? rolePermissionFix(error) : undefined,
        ),
        { reason: rolePermissionFix(role) },
    )
    assert.deepEqual(causeFix(Cause.fail(new Error("Unknown"))), {})
})

test("a pause Fluxer asked for is named with its wait, and no channel or permission gets the blame for it", () => {
    const paused = new ChannelOperationError({
        operation: "channels.fetch",
        reason: "rateLimit",
        outcome: "rejected",
        status: 429,
        retryAfterMs: 290000,
    })
    const fiveMinutes = "Fluxer makes NeonFlux wait after too many requests. Try again in about 5 minutes"
    assert.equal(nativeFix(paused, "31"), fiveMinutes)
    assert.deepEqual(
        causeFix(Cause.fail(paused), "31", () => "Check the channel"),
        { reason: fiveMinutes },
    )
    const read = { stage: "permissions", operation: "guild" } as const
    assert.deepEqual(causeFix(Cause.fail(new SafetyPermissionError({ ...read, retryAfterMs: 20000 }))), {
        reason: "Fluxer makes NeonFlux wait after too many requests. Try again in about 1 minute",
    })
    assert.deepEqual(causeFix(Cause.fail(new SafetyPermissionError(read))), {})
})

test("backend reason codes reach the stores, so a refusal can name its fix", async () => {
    const serverId = "123456789012345678"
    const backend = (code: string) => ({
        url: "https://synthetic.invalid",
        secret: Redacted.make("synthetic-secret"),
        serverId,
        client: fakeClient(() => Response.json({ error: "Synthetic refusal", code }, { status: 403 })),
    })
    const moderation = await Effect.runPromise(
        Effect.flip(
            createModerationStore(backend("BOT_BELOW_TARGET")).query({
                serverId,
                actor: {
                    userId: "2",
                    roleIds: [],
                    isOwner: true,
                    isAdministrator: true,
                    nativePermissionAuthorized: true,
                },
                operation: { type: "settings" },
            }),
        ),
    )
    assert.equal(moderation.code, "BOT_BELOW_TARGET")
    const roles = await Effect.runPromise(
        Effect.flip(
            createRolesStore(backend("BOT_PERMISSION")).query({ serverId, operation: { type: "settings" } } as never),
        ),
    )
    assert.equal(rolesErrorMessage(roles), "Grant Manage roles to the NeonFlux role")
})

test("a moderation action refused for the bot's permission or rank replies with what to change", async () => {
    for (const code of ["BOT_PERMISSION", "BOT_BELOW_TARGET", "ACTOR_BELOW_TARGET"]) {
        const f = createFixtures()
        const b = boundary({
            manage: () => Effect.fail(new ModerationStoreError({ operation: "/moderation/manage", status: 403, code })),
        })
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { moderation: b.store }),
                    )
                    const p = platform(bot, { botPermissions: Permissions.ViewChannel | Permissions.SendMessages })
                    yield* bot.ready()
                    yield* bot
                        .emit("MESSAGE_CREATE", bot.fixtures.message({ content: `!mod kick ${p.targetId} reason` }))
                        .pipe(Effect.andThen(bot.idle()))
                    const replies = p.replies.requests().map((row) => (row.body as { content: string }).content)
                    assert.deepEqual(replies, [
                        code === "BOT_PERMISSION"
                            ? "Grant Kick members to the NeonFlux role"
                            : code === "BOT_BELOW_TARGET"
                              ? `Move the NeonFlux role above <@&${p.targetRole.id}>`
                              : `Your highest role must rank above <@&${p.targetRole.id}> to act on this member`,
                    ])
                }),
            ),
        )
    }
})

test("a purge the bot lacks Manage messages for names the permission and the channel", async () => {
    const f = createFixtures(),
        b = boundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                    createBotOptions({ token, serverId: f.ids.guild }, { moderation: b.store }),
                )
                const p = platform(bot, {
                    botPermissions: Permissions.ViewChannel | Permissions.SendMessages | Permissions.ReadMessageHistory,
                })
                yield* bot.ready()
                yield* bot
                    .emit("MESSAGE_CREATE", bot.fixtures.message({ content: "!mod purge 5 reason" }))
                    .pipe(Effect.andThen(bot.idle()))
                assert.deepEqual(
                    p.replies.requests().map((row) => (row.body as { content: string }).content),
                    [`Grant Manage messages to the NeonFlux role and allow it in <#${f.ids.channel}>`],
                )
                assert.equal(
                    b.calls.some((call) => call.method === "manage"),
                    false,
                )
            }),
        ),
    )
})

test("a permission key the SDK does not know shows as it is instead of failing the sentence", () => {
    assert.equal(labelList(["KickMembers", "ManageEvents"]), "Kick members and ManageEvents")
    assert.equal(fixSentence({ permissions: ["ManageEvents"] }), "Grant ManageEvents to the NeonFlux role")
})
