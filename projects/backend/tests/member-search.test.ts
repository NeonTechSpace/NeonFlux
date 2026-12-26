import assert from "node:assert/strict"
import { api } from "../convex/_generated/api.js"
import { tokenHash } from "../convex/dashboard.ts"
import { cleanupMemberSearches, MEMBER_SEARCH_MS, MEMBER_SEARCHES } from "../convex/memberSearch.ts"
import { botCall } from "./bot-service.ts"
import { convexBackend } from "./convex-backend.ts"
import { scopedTest } from "./test-env.ts"

const modules = {
    "../convex/dashboard.ts": () => import("../convex/dashboard.ts"),
    "../convex/memberSearch.ts": () => import("../convex/memberSearch.ts"),
    "../convex/installations.ts": () => import("../convex/installations.ts"),
    "../convex/botService.ts": () => import("../convex/botService.ts"),
    "../convex/_generated/api.js": () => import("../convex/_generated/api.js"),
    "../convex/_generated/server.js": () => import("../convex/_generated/server.js"),
}
const test = scopedTest({
    env: {
        NEONFLUX_SERVER_MODE: "single",
        NEONFLUX_SERVER_ID: "10",
        NEONFLUX_BOT_API_SECRET: "synthetic-secret-value-at-least-32-chars",
    },
})
const sessionToken = "a".repeat(64),
    member = "b".repeat(64)

async function dashboard(t: ReturnType<typeof convexBackend>) {
    for (const [token, userId, servers] of [
        [sessionToken, "20", [{ id: "10", name: "Guild" }]],
        [member, "21", []],
    ] as const) {
        const hash = await tokenHash(token)
        await t.run((ctx) =>
            ctx.db.insert("dashboardSessions", {
                tokenHash: hash,
                userId,
                userName: "Synthetic",
                servers: [...servers],
                memberServers: [{ id: "10", name: "Guild" }],
                expiresAt: Date.now() + 300000,
                lifetimeAt: Date.now() + 86400000,
            }),
        )
    }
    const ready = async () =>
        ((await (await botCall(t, "/member-search/ready", { serverId: "10" })).json()) as { jobs: any[] }).jobs
    return {
        search: (text: string, token = sessionToken) =>
            t.mutation(api.memberSearch.request, { sessionToken: token, serverId: "10", text }),
        view: () => t.query(api.memberSearch.view, { sessionToken, serverId: "10" }),
        ready,
        answer: async (requestedAt: number, answer: unknown) =>
            (
                await botCall(t, "/member-search/answer", {
                    originServerId: "10",
                    serverId: "10",
                    userId: "20",
                    requestedAt,
                    answer,
                })
            ).json(),
    }
}
const mara = { id: "300", name: "Mara", username: "mara_99" }

test("A name is asked of the bot once, only the newest search is answered, and nothing of it stays", async (test) => {
    let now = 1700000000000
    test.mock.method(Date, "now", () => now)
    const t = convexBackend(modules),
        f = await dashboard(t)
    assert.equal(await f.view(), null)
    await f.search(" Mar ")
    const [first] = await f.ready()
    assert.deepEqual(first, { userId: "20", requestedAt: now, text: "Mar" })
    now += 400
    await f.search("Mara")
    // The person typed on, so an answer for the shorter text comes too late
    assert.deepEqual(await f.answer(first.requestedAt, { ok: true, members: [] }), { recorded: false })
    assert.equal((await f.view())!.state, "queued")
    assert.deepEqual(await f.answer(now, { ok: true, members: [mara] }), { recorded: true })
    assert.deepEqual(await f.view(), { text: "Mara", requestedAt: now, state: "done", members: [mara] })
    assert.deepEqual(await f.ready(), [])

    // A later search takes the names of the one before with it, and so does the cleanup
    now += 1000
    await f.search("Kit")
    assert.deepEqual((await f.view())!.members, [])
    assert.deepEqual(await f.answer(now, { ok: false, failure: "indexing" }), { recorded: true })
    assert.equal((await f.view())!.failure, "indexing")
    now += 600000
    await t.run((ctx) => cleanupMemberSearches(ctx, now))
    assert.deepEqual(await t.run((ctx) => ctx.db.query("dashboardMemberJobs").collect()), [])
})

test("Only someone who manages the server can search, with two letters or more and not without end", async (test) => {
    let now = 1700000000000
    test.mock.method(Date, "now", () => now)
    const f = await dashboard(convexBackend(modules))
    await assert.rejects(f.search("Mara", member), /Manage community/)
    for (const text of ["", " a ", "x".repeat(201)]) await assert.rejects(f.search(text), /Invalid member search/)
    for (let index = 0; index < MEMBER_SEARCHES; index++) assert.equal((await f.search("Mara")).status, "queued")
    now += 1000
    assert.deepEqual(await f.search("Mara"), { status: "cooldown", retryAfterMs: 59000 })
    now += 59001
    assert.equal((await f.search("Mara")).status, "queued")
    // A search the bot did not get to in time is not handed out any more
    now += MEMBER_SEARCH_MS
    assert.deepEqual(await f.ready(), [])
})
