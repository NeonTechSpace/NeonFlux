import assert from "node:assert/strict"
import test from "node:test"
import type { VerificationWaitsRequest, VerificationWaitsResult } from "@neonflux/contracts/verification"
import { Permissions } from "@neontechspace/fluxerly/effect"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Clock, Effect } from "effect"
import { createBotOptions } from "../src/bot.ts"
import { parseRoleCommand } from "../src/role-command.ts"
import type { VerificationStore } from "../src/verification-store.ts"
import { createVerificationWaits } from "../src/verification-waits.ts"
import { token } from "./moderation-fixture.ts"
import { rolesBoundary } from "./roles-fixture.ts"
import { nativeRoles, savedPanel } from "./roles-native-fixture.ts"
import { shown } from "./shown.ts"

type Operation = VerificationWaitsRequest["operation"]
/** A backend whose list holds the given members, all of them due and to be kicked after so many hours */
function waitsBoundary(options: { since?: number | null; roleId?: string; hours?: number | null } = {}) {
    const calls: Operation[] = [],
        due: { userId: string; joinedAt: string }[] = []
    const answer = (operation: Operation): VerificationWaitsResult => {
        if (operation.type === "add")
            return {
                type: "added",
                added: operation.members.length,
                since: options.since === undefined ? 0 : options.since,
                roleId: options.roleId ?? null,
            }
        if (operation.type === "due") return { type: "due", members: [...due] }
        if (operation.type === "judge")
            return { type: "judged", hours: options.hours === undefined ? 24 : options.hours }
        const at = due.findIndex((row) => row.userId === operation.userId)
        if (at >= 0) due.splice(at, 1)
        return { type: "settled" }
    }
    const unused = () => Effect.die("Not used here")
    const store: VerificationStore = {
        ready: () => Effect.succeed({ requests: [] }),
        issue: unused,
        claim: unused,
        delivery: unused,
        request: unused,
        review: unused,
        waits: ({ operation }) =>
            Effect.sync(() => {
                calls.push(operation)
                return answer(operation)
            }),
    }
    return { store, calls, due, settled: () => calls.filter((call) => call.type === "settle").map((c) => c.outcome) }
}
const joinedAt = "2026-12-29T21:29:41.855Z"

/** One waiting member on a server with posted rules, and what NeonFlux does about them */
function kicking(
    options: Parameters<typeof waitsBoundary>[0],
    arrange: (scene: {
        bot: Effect.Success<ReturnType<typeof createTestBot>>
        native: ReturnType<typeof nativeRoles>
        remote: ReturnType<typeof rolesBoundary>
    }) => void,
    check: (scene: {
        native: ReturnType<typeof nativeRoles>
        waits: ReturnType<typeof waitsBoundary>
        /** The direct message, a note to staff and the kick, as they happened */
        order: string[]
        sent: () => string[]
        kicked: () => (string | undefined)[]
    }) => void,
) {
    const remote = rolesBoundary(),
        waits = waitsBoundary(options),
        order: string[] = []
    return Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token }),
                    f = bot.fixtures,
                    native = nativeRoles(bot)
                savedPanel(bot, native, remote, "verification")
                native.target.remove()
                bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${native.targetId}`, () => ({
                    body: f.member({
                        user: f.user({ id: native.targetId }),
                        joined_at: joinedAt,
                        roles: [],
                        communication_disabled_until: null,
                    }),
                }))
                const sent = bot.rest.respond("POST /channels/:id/messages", (request) => {
                    const channelId = request.path.split("/")[2]!
                    order.push(channelId === native.dmId ? "message" : "note")
                    return { body: f.message({ channel_id: channelId, author: f.botUser() }) }
                })
                bot.rest.respond("GET /guilds/:id/channels", { body: [f.channel({ type: 0 })] })
                const kicks = bot.rest.respond("DELETE /guilds/:id/members/:id", () => {
                    order.push("kick")
                    return { status: 204 }
                })
                arrange({ bot, native, remote })
                yield* bot.ready()
                waits.due.push({ userId: native.targetId, joinedAt })
                const { notify } = yield* createVerificationWaits(waits.store, remote.store, {
                    token,
                    serverId: f.ids.guild,
                }).start(bot.client)
                yield* notify()
                yield* bot.idle()
                yield* Effect.promise(() =>
                    waitFor(() => !waits.due.length || waits.calls.some((c) => c.type === "judge")),
                )
                yield* bot.idle()
                check({
                    native,
                    waits,
                    order,
                    sent: () => sent.requests().map((request) => shown(request.body)),
                    kicked: () => kicks.requests().map((request) => request.path.split("/").at(-1)),
                })
            }),
        ),
    )
}
async function waitFor(done: () => boolean) {
    for (let tries = 0; tries < 200 && !done(); tries++) await new Promise((resolve) => setTimeout(resolve, 5))
    await new Promise((resolve) => setTimeout(resolve, 20))
}

test("someone whose time is up reads why in a direct message and is kicked right after it", async () => {
    await kicking(
        { hours: 24 },
        () => {},
        ({ native, waits, order, sent, kicked }) => {
            assert.deepEqual(order, ["message", "kick"])
            const [card] = sent()
            assert.match(card!, /You were removed from/)
            assert.match(card!, /New members have 24 hours to verify there, and that time is up/)
            assert.match(card!, /Join again whenever you like and verify to stay/)
            assert.deepEqual(kicked(), [native.targetId])
            assert.deepEqual(waits.settled(), ["kicked"])
        },
    )
})

test("closed direct messages keep nobody in, and a member the backend lets stay hears nothing", async () => {
    await kicking(
        {},
        ({ bot, native }) => {
            native.open.remove()
            bot.rest.respond("POST /users/@me/channels", { status: 403, body: { code: 50007, message: "Closed" } })
        },
        ({ waits, order }) => {
            assert.deepEqual(order, ["kick"])
            assert.deepEqual(waits.settled(), ["kicked"])
        },
    )
    await kicking(
        { hours: null },
        () => {},
        ({ waits, order }) => {
            assert.deepEqual(order, [])
            assert.deepEqual(waits.settled(), [])
        },
    )
})

test("nobody goes for rules they could not accept: a deleted rules message, or a role NeonFlux cannot give", async () => {
    await kicking(
        {},
        ({ native }) => native.messages.clear(),
        ({ waits, order }) => {
            assert.deepEqual(order, [])
            assert.deepEqual(waits.settled(), ["wait"])
        },
    )
    await kicking(
        {},
        ({ remote }) => {
            for (const panel of remote.panels.values())
                Object.assign(panel.published!.mappings[0]!, { roleId: "123456789012345678" })
        },
        ({ waits, order }) => {
            assert.deepEqual(order, [])
            assert.deepEqual(waits.settled(), ["wait"])
        },
    )
})

test("without Kick members nobody is told they were removed, and staff read what to change", async () => {
    await kicking(
        {},
        ({ bot, native }) => {
            const f = bot.fixtures
            bot.rest.respond("GET /guilds/:id/roles", {
                body: [...native.roles, native.role, native.second].map((role) =>
                    role.id === native.botRole.id
                        ? f.role({
                              id: role.id,
                              position: 20,
                              permissions: String(
                                  Permissions.ManageRoles |
                                      Permissions.ViewChannel |
                                      Permissions.SendMessages |
                                      Permissions.EmbedLinks |
                                      Permissions.ReadMessageHistory,
                              ),
                          })
                        : role,
                ),
            })
        },
        ({ waits, order, sent }) => {
            assert.deepEqual(waits.settled(), ["wait"])
            assert.deepEqual(order, ["note"])
            assert.match(sent()[0]!, /Grant Kick members to the NeonFlux role/)
        },
    )
})

test("a join starts the member's time only while the server kicks, and never for a bot", async () => {
    for (const [kick, isBot, added] of [
        [true, false, 1],
        [true, true, 0],
        [false, false, 0],
    ] as const) {
        const f = createFixtures(),
            remote = rolesBoundary(),
            waits = waitsBoundary({ since: null })
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const bot = yield* createTestBot(
                            createBotOptions(
                                { token, serverId: f.ids.guild },
                                { roles: remote.store, verification: waits.store },
                            ),
                        ),
                        native = nativeRoles(bot)
                    savedPanel(bot, native, remote, "verification")
                    Object.assign(remote.current, { verificationEnabled: true, verificationKickEnabled: kick })
                    const joined = new Date(yield* Clock.currentTimeMillis).toISOString(),
                        member = f.member({
                            user: f.user({ id: native.targetId, bot: isBot }),
                            joined_at: joined,
                            roles: [],
                            communication_disabled_until: null,
                        })
                    native.target.remove()
                    bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${native.targetId}`, () => ({ body: member }))
                    yield* bot.ready()
                    yield* bot.emit("GUILD_MEMBER_ADD", { ...member, guild_id: f.ids.guild })
                    yield* bot.idle()
                    const adds = waits.calls.filter((call) => call.type === "add" && call.members.length > 0)
                    assert.equal(adds.length, added, JSON.stringify([kick, isBot]))
                    if (added)
                        assert.deepEqual(adds[0], {
                            type: "add",
                            members: [{ userId: native.targetId, joinedAt: joined, roleIds: [] }],
                        })
                    assert.equal(bot.failures().length, 0, JSON.stringify(bot.failures()))
                }),
            ),
        )
    }
})

test("verify kick takes on, off or a time in whole hours", () => {
    for (const [value, expected] of [
        ["on", { type: "kick", enabled: true }],
        ["off", { type: "kick", enabled: false }],
        ["12h", { type: "kick", enabled: true, hours: 12 }],
        ["3d", { type: "kick", enabled: true, hours: 72 }],
        ["24", { type: "kick", enabled: true, hours: 24 }],
    ] as const)
        assert.deepEqual(parseRoleCommand("verify", ["kick", value]), expected)
    for (const value of ["90m", "31d", "0", "721", "soon"])
        assert.match((parseRoleCommand("verify", ["kick", value]) as { error: string }).error, /from 1h to 30d/, value)
    assert.ok("error" in parseRoleCommand("verify", ["kick"]))
})
