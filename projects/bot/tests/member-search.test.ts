import assert from "node:assert/strict"
import test from "node:test"
import type { MemberSearchAnswer } from "@neonflux/contracts/dashboard"
import { Permissions } from "@neontechspace/fluxerly/effect"
import { createTestBot, type TestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect } from "effect"
import { platform } from "./moderation-fixture.ts"
import { processMemberSearchPass, type MemberSearchStore } from "../src/member-search.ts"

/** What someone who manages the server, or a member who does not, gets for each text */
function searched(texts: readonly [who: "manager" | "member", text: string][], prepare?: (bot: TestBot) => void) {
    return Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({}),
                    f = bot.fixtures,
                    server = f.ids.guild,
                    answers: MemberSearchAnswer[] = []
                const { targetId } = platform(bot, {
                    actorOwner: false,
                    actorPermissions: Permissions.ManageGuild,
                    botPermissions: Permissions.ManageRoles,
                })
                bot.rest.respond(`GET /guilds/${server}/members/300`, {
                    body: f.member({
                        user: f.user({ id: "300", username: "user_300", global_name: null }),
                        nick: "Mara",
                    }),
                })
                bot.rest.respond(`GET /guilds/${server}/members/404`, {
                    status: 404,
                    body: { code: "UNKNOWN_MEMBER", message: "Synthetic absent member" },
                })
                const hit = (id: string, name: string | null, bot = false) => ({
                    id: `${server}:${id}`,
                    guild_id: server,
                    user_id: id,
                    username: `user_${id}`,
                    discriminator: "0001",
                    global_name: name,
                    nickname: null,
                    role_ids: [],
                    joined_at: 1700000000,
                    supplemental: { join_source_type: null, source_invite_code: null, inviter_id: null },
                    is_bot: bot,
                })
                const search = bot.rest.respond(`POST /guilds/${server}/members-search`, {
                    body: {
                        guild_id: server,
                        members: [hit("300", "Mara"), hit("301", null, true)],
                        page_result_count: 2,
                        total_result_count: 2,
                        indexing: false,
                    },
                })
                prepare?.(bot)
                const store: MemberSearchStore = {
                    ready: () =>
                        Effect.succeed({
                            jobs: texts.map(([who, text]) => ({
                                userId: who === "manager" ? f.ids.user : targetId,
                                text,
                                requestedAt: 1,
                            })),
                        }),
                    answer: (_server, _user, _at, answer) =>
                        Effect.sync(() => {
                            answers.push(answer)
                            return { recorded: true }
                        }),
                }
                yield* processMemberSearchPass(store, server, bot.client)
                return { answers, searches: search.requests().map((request) => request.body) }
            }),
        ),
    )
}

test("a name is looked up in Fluxer's member search, and IDs in the server itself", async () => {
    const { answers, searches } = await searched([
        ["manager", "mar"],
        // Someone who left has no name here any more
        ["manager", "300 404"],
    ])
    assert.deepEqual(answers, [
        {
            ok: true,
            members: [
                { id: "300", name: "Mara", username: "user_300" },
                { id: "301", name: "user_301", username: "user_301", bot: true },
            ],
        },
        { ok: true, members: [{ id: "300", name: "Mara", username: "user_300" }] },
    ])
    assert.deepEqual(searches, [{ query: "mar", limit: 10, offset: 0 }])
})

test("nobody without Manage community gets names, and a search that could not run says why", async () => {
    const { answers, searches } = await searched([["member", "mar"]])
    assert.deepEqual(answers, [{ ok: false, failure: "access" }])
    assert.deepEqual(searches, [])
    const building = await searched([["manager", "mar"]], (bot) =>
        bot.rest.respond(`POST /guilds/${bot.fixtures.ids.guild}/members-search`, {
            body: {
                guild_id: bot.fixtures.ids.guild,
                members: [],
                page_result_count: 0,
                total_result_count: 0,
                indexing: true,
            },
        }),
    )
    assert.deepEqual(building.answers, [{ ok: false, failure: "indexing" }])
    const broken = await searched([["manager", "mar"]], (bot) =>
        bot.rest.respond(`POST /guilds/${bot.fixtures.ids.guild}/members-search`, { status: 500, body: {} }),
    )
    assert.deepEqual(broken.answers, [{ ok: false, failure: "error" }])
})
