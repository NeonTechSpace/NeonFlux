import assert from "node:assert/strict"
import type { TestContext } from "node:test"
import { api } from "../convex/_generated/api.js"
import { defaultRolesSettings } from "../convex/rolesDomain.ts"
import { verificationHash } from "../convex/captchaDomain.ts"
import { decodeMotionFrames, MOTION_CAPTCHA_LOOP, MOTION_CAPTCHA_VERSION } from "@neonflux/contracts/motion-captcha"
import type { VerificationView } from "../verification-contracts.js"
import { motionChallenge, whirlAt, whirlWay } from "../convex/motionCaptcha.ts"
import { convexBackend } from "./convex-backend.ts"
import { botCall } from "./bot-service.ts"
import { turnstileHostnames } from "../convex/turnstile.ts"
import { fluxerDiscovery, fluxerOAuthMe, scopedTest, setTestEnv } from "./test-env.ts"

const secret = "synthetic-verification-service-secret-not-real-000"
const test = scopedTest({
    env: {
        NEONFLUX_SERVER_ID: "1",
        NEONFLUX_BOT_API_SECRET: secret,
        FLUXER_CLIENT_ID: "123",
        TURNSTILE_SECRET_KEY: "synthetic-turnstile-secret-not-real",
        TURNSTILE_HOSTNAMES: "localhost, synthetic.example.invalid",
    },
})
const modules = {
    "../convex/schema.ts": () => import("../convex/schema.ts"),
    "../convex/botService.ts": () => import("../convex/botService.ts"),
    "../convex/verification.ts": () => import("../convex/verification.ts"),
    "../convex/dashboard.ts": () => import("../convex/dashboard.ts"),
    "../convex/roleParticipation.ts": () => import("../convex/roleParticipation.ts"),
    "../convex/roleLifecycle.ts": () => import("../convex/roleLifecycle.ts"),
    "../convex/greetingLifecycle.ts": () => import("../convex/greetingLifecycle.ts"),
    "../convex/_generated/api.js": () => import("../convex/_generated/api.js"),
    "../convex/_generated/server.js": () => import("../convex/_generated/server.js"),
}
async function fixture(test: TestContext) {
    test.mock.timers.enable({ apis: ["setTimeout"] })
    let now = 1700000000000,
        providerUser = "20",
        tokenSequence = 0,
        turnstileCalls = 0,
        guildCalls = 0
    let providerBarrier: { reached: () => void; wait: Promise<void> } | undefined
    let turnstileResponse: ((signal: AbortSignal) => Promise<Response>) | undefined
    const usedTokens = new Set<string>()
    test.mock.method(Date, "now", () => now)
    test.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
            turnstileCalls++
            assert.equal(init?.method, "POST")
            assert.ok(init?.body instanceof URLSearchParams)
            assert.equal(init.body.get("secret"), "synthetic-turnstile-secret-not-real")
            assert.equal(init.body.has("remoteip"), false)
            assert.equal(init.body.size, 2)
            assert.ok(init.signal instanceof AbortSignal)
            if (turnstileResponse) return turnstileResponse(init.signal)
            const token = init.body.get("response")!
            const success = !usedTokens.has(token)
            usedTokens.add(token)
            return Response.json(
                success
                    ? { success: true, action: "verification_start", hostname: "localhost" }
                    : { success: false, "error-codes": ["timeout-or-duplicate"] },
            )
        }
        if (providerBarrier) {
            const barrier = providerBarrier
            providerBarrier = undefined
            barrier.reached()
            await barrier.wait
        }
        if (url.includes("/users/@me/guilds")) guildCalls++
        const body = url.includes(".well-known")
            ? fluxerDiscovery()
            : url.includes("oauth2/@me")
              ? fluxerOAuthMe({ clientId: "123", user: { id: providerUser, username: "Synthetic member" } })
              : []
        return new Response(JSON.stringify(body), { status: 200 })
    })
    const t = convexBackend(modules),
        joinedAt = new Date(now - 1000).toISOString()
    const context = {
        originServerId: "1",
        userId: "20",
        joinedAt,
        roleIds: [],
        isBot: false,
        timeoutUntil: null,
        botId: "999",
        botAuthorized: true,
        roles: [{ roleId: "40", permissions: "0", botCanManage: true, actorCanManage: true }],
    }
    const sessionToken = "a".repeat(64),
        linkToken = "b".repeat(32)
    const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sessionToken))).toString(
        "hex",
    )
    await t.run(async (ctx) => {
        await ctx.db.insert("roleSettings", {
            dashboardRevision: 0,
            serverId: "1",
            config: { ...defaultRolesSettings(), verificationEnabled: true, turnstileEnabled: true },
            nextPanelRevision: 2,
        })
        const mappings = [{ emoji: "✅", roleId: "40", prerequisiteRoleIds: [], exclusionRoleIds: [] }]
        await ctx.db.insert("rolePanels", {
            serverId: "1",
            name: "rules",
            kind: "verification",
            revision: 1,
            enabled: true,
            exclusive: false,
            mappings,
            withdrawing: false,
            published: {
                revision: 1,
                publishedAt: now - 1000,
                postNo: 1,
                postGeneration: 1,
                channelId: "30",
                messageId: "50",
                botId: "999",
                content: { content: "Synthetic rules" },
                mappings,
                exclusive: false,
            },
        })
        await ctx.db.insert("dashboardSessions", {
            memberServers: [],
            tokenHash: hash,
            accessToken: "synthetic-oauth-token-not-real",
            userId: "20",
            userName: "Synthetic member",
            servers: [],
            expiresAt: now + 3600000,
            lifetimeAt: now + 3600000,
        })
    })
    const http = (route: string, body: unknown, authenticated = true) =>
        botCall(t, route, body, authenticated ? {} : { secret: null })
    const issueRequest = () => ({
        serverId: "1",
        createdAt: now,
        context,
        panelName: "rules",
        revision: 1,
        messageId: "50",
        panelVerified: true,
        reactionPresent: true,
        linkToken,
    })
    const issue = async () => {
        const response = await http("/verification/issue", issueRequest())
        assert.equal(response.status, 200)
        const result = (await response.json()) as { issued: boolean; challengeId: string }
        assert.equal(result.issued, true)
        return result.challengeId
    }
    const privateRow = () =>
        t.run((ctx) =>
            ctx.db
                .query("verificationLinks")
                .withIndex("by_hash", (q) => q.eq("linkHash", awaitHash))
                .unique(),
        )
    const awaitHash = await verificationHash(linkToken)
    const start = (turnstileToken = `synthetic-turnstile-token-${++tokenSequence}`) =>
        t.action(api.verification.start, {
            sessionToken,
            linkToken,
            turnstileToken,
            version: MOTION_CAPTCHA_VERSION,
        })
    const kept = () =>
        t.run(async (ctx) => (await ctx.db.query("dashboardSessionSecrets").first())!.verificationRide ?? null)
    const begin = (challengeId: string, from = 0) =>
        t.mutation(api.verification.ride, { sessionToken, challengeId, from })
    /** The next check of a ride, with the spark in the whirl or in a corner it never reaches */
    const check = async (challengeId: string, inside = true, ms = 400) => {
        const ride = (await kept())!,
            way = whirlWay((await privateRow())!.motionSeed!, ride.attempt, ride.way)
        const path = Array.from({ length: ms / 50 }, (_, index) => {
            const t = ride.t + (index + 1) * 50
            // Out of the whirl at the pace a hand could have
            return { ...(inside ? whirlAt(way, t) : { x: Math.max(0, ride.x - (index + 1) * 7), y: ride.y }), t }
        })
        now += ms
        return t.mutation(api.verification.ride, {
            sessionToken,
            challengeId,
            ride: ride.startedAt,
            // What the last answer reached to
            frames: Math.ceil(((ride.t + 1500) / 1000) * 30) + 1,
            path,
        })
    }
    const play = async (challengeId: string, inside = true): Promise<VerificationView> => {
        const begun = await begin(challengeId)
        for (let view = begun.view; ; view = (await check(challengeId, inside)).view) if (view) return view
    }
    const solve = (challengeId: string) => play(challengeId)
    const pauseProvider = () => {
        let release!: () => void, reached!: () => void
        const entered = new Promise<void>((resolve) => {
                reached = resolve
            }),
            wait = new Promise<void>((resolve) => {
                release = resolve
            })
        providerBarrier = { reached, wait }
        return { entered, release }
    }
    return {
        t,
        http,
        issueRequest,
        issue,
        privateRow,
        start,
        solve,
        kept,
        begin,
        check,
        play,
        context,
        sessionToken,
        linkToken,
        pauseProvider,
        turnstileCalls: () => turnstileCalls,
        guildCalls: () => guildCalls,
        turnstileResponse: (response: (signal: AbortSignal) => Promise<Response>) => {
            turnstileResponse = response
        },
        now: () => now,
        advance: (ms: number) => {
            now += ms
        },
        providerUser: (id: string) => {
            providerUser = id
        },
    }
}

test("Turnstile hostnames default to the website origin's host, and an explicit list must hold bare hostnames", (test) => {
    test.mock.method(console, "error", () => {})
    assert.deepEqual(turnstileHostnames(), ["localhost", "synthetic.example.invalid"])
    setTestEnv({ TURNSTILE_HOSTNAMES: undefined, NEONFLUX_WEBSITE_URL: undefined })
    // No website and no list leaves verification starts unavailable rather than open to localhost
    assert.deepEqual(turnstileHostnames(), [])
    setTestEnv({ NEONFLUX_WEBSITE_URL: "https://dashboard.synthetic.example" })
    assert.deepEqual(turnstileHostnames(), ["dashboard.synthetic.example"])
    for (const listed of [
        "https://dashboard.synthetic.example",
        "dashboard.synthetic.example:443",
        "dashboard.synthetic.example/verify",
        "Dashboard.Synthetic.Example",
    ]) {
        setTestEnv({ TURNSTILE_HOSTNAMES: listed })
        assert.throws(() => turnstileHostnames())
    }
})

test("a session revoked or expired during provider verification or a ride ends the start and the ride", async (test) => {
    for (const operation of ["start", "ride"] as const)
        for (const invalidation of ["revoked", "expired", "lifetime"] as const)
            await test.test(`${operation}: ${invalidation}`, async (test) => {
                const f = await fixture(test),
                    challengeId = await f.issue()
                let resume = () => {},
                    pending: Promise<unknown> | undefined
                if (operation === "ride") {
                    await f.start()
                    await f.begin(challengeId)
                } else {
                    const barrier = f.pauseProvider()
                    resume = barrier.release
                    pending = f.start()
                    await barrier.entered
                }
                if (invalidation === "revoked")
                    await f.t.mutation(api.dashboard.logout, { sessionToken: f.sessionToken })
                else
                    await f.t.run(async (ctx) => {
                        const session = (await ctx.db.query("dashboardSessions").first())!
                        await ctx.db.patch(
                            session._id,
                            invalidation === "expired" ? { expiresAt: f.now() } : { lifetimeAt: f.now() },
                        )
                    })
                resume()
                await assert.rejects(pending ?? f.begin(challengeId), /Sign in again/)
                const row = (await f.privateRow())!
                assert.equal(row.status, operation === "start" ? "issued" : "started")
                assert.equal(row.attempts, operation === "start" ? 0 : 1)
                assert.equal(row.solvedAt, undefined)
            })
})

test("completed human proof survives sign-out before its one-time native delivery claim", async (test) => {
    const f = await fixture(test),
        challengeId = await f.issue()
    await f.start()
    await f.solve(challengeId)
    await f.t.mutation(api.dashboard.logout, { sessionToken: f.sessionToken })
    const response = await f.http("/verification/claim", {
        serverId: "1",
        challengeId,
        context: f.context,
        panelVerified: true,
    })
    assert.equal(response.status, 200)
    const claim = (await response.json()) as { claimed: boolean; sourceId: string; createdAt: number }
    assert.equal(claim.claimed, true)
    const evaluation = await f.http("/roles/evaluate", {
        serverId: "1",
        sourceId: claim.sourceId,
        createdAt: claim.createdAt,
        context: f.context,
        operation: {
            type: "verify",
            name: "rules",
            revision: 1,
            messageId: "50",
            panelVerified: true,
            reactionPresent: true,
        },
    })
    assert.equal(evaluation.status, 200)
    assert.equal((await f.privateRow())!.status, "redeemed")
})

test("public advanced verification binds fresh ordinary-member OAuth, private field, immutable start and single-use role proof", async (test) => {
    const f = await fixture(test),
        challengeId = await f.issue()
    const before = await f.t.action(api.verification.inspect, { sessionToken: f.sessionToken, linkToken: f.linkToken })
    assert.equal(before.status, "issued")
    assert.equal(before.motion, undefined)
    assert.equal(before.turnstile, true)
    const started = await f.start()
    assert.equal(started.status, "started")
    assert.equal(started.expiresAt, f.now() + 120000)
    assert.deepEqual(Object.keys(started).sort(), [
        "attemptsRemaining",
        "challengeId",
        "expiresAt",
        "linkExpiresAt",
        "motion",
        "panelName",
        "prefix",
        "serverId",
        "status",
    ])
    assert.equal(decodeMotionFrames(started.motion!).length, MOTION_CAPTCHA_LOOP)
    const stored = (await f.privateRow())!,
        regenerated = motionChallenge(stored.motionSeed!, stored.motionDraw!)
    assert.match(stored.motionSeed!, /^[0-9a-f]{32}$/)
    assert.ok(JSON.stringify(stored).length < 2048)
    assert.equal(started.motion, regenerated.motion)
    assert.equal(JSON.stringify(started).includes(stored.motionSeed!), false)
    f.advance(10000)
    const duplicate = await f.start()
    assert.equal(duplicate.expiresAt, started.expiresAt)
    assert.equal(duplicate.motion, started.motion)
    const solved = await f.solve(challengeId)
    assert.equal(solved.status, "solved")
    assert.equal(solved.motion, undefined)
    const cleared = (await f.privateRow())!
    assert.equal(cleared.motionSeed, undefined)
    assert.equal(cleared.motionDraw, undefined)
    assert.equal(await f.kept(), null)
    assert.equal((await f.begin(challengeId)).view?.status, "solved")
    const binding = { serverId: "1", challengeId, context: f.context, panelVerified: true }
    const claim = (await (await f.http("/verification/claim", binding)).json()) as {
        claimed: boolean
        sourceId: string
        createdAt: number
    }
    assert.equal(claim.claimed, true)
    const operation = {
        type: "verify",
        name: "rules",
        revision: 1,
        messageId: "50",
        panelVerified: true,
        reactionPresent: true,
    }
    const evaluation = await f.http("/roles/evaluate", {
        serverId: "1",
        sourceId: claim.sourceId,
        createdAt: claim.createdAt,
        context: f.context,
        operation,
    })
    assert.equal(evaluation.status, 200)
    assert.equal((await f.privateRow())!.status, "redeemed")
    assert.equal((await f.t.run((ctx) => ctx.db.query("roleAcknowledgments").first()))!.advancedVerified, true)
    // A redeemed proof stays claimable until the bot records the confirmed role
    assert.equal(((await (await f.http("/verification/claim", binding)).json()) as { claimed: boolean }).claimed, true)
    assert.deepEqual(
        await (await f.http("/verification/delivery", { serverId: "1", challengeId, outcome: "succeeded" })).json(),
        { recorded: true },
    )
    assert.equal(((await (await f.http("/verification/claim", binding)).json()) as { claimed: boolean }).claimed, false)
    assert.equal(
        (await f.t.action(api.verification.inspect, { sessionToken: f.sessionToken, linkToken: f.linkToken }))
            .deliveryOutcome,
        "succeeded",
    )
})

test("a member who lost the access role after a delivered proof can request a new link", async (test) => {
    const f = await fixture(test),
        challengeId = await f.issue()
    await f.start()
    await f.solve(challengeId)
    const claim = (await (
        await f.http("/verification/claim", { serverId: "1", challengeId, context: f.context, panelVerified: true })
    ).json()) as { sourceId: string; createdAt: number }
    await f.http("/roles/evaluate", {
        serverId: "1",
        sourceId: claim.sourceId,
        createdAt: claim.createdAt,
        context: f.context,
        operation: {
            type: "verify",
            name: "rules",
            revision: 1,
            messageId: "50",
            panelVerified: true,
            reactionPresent: true,
        },
    })
    await f.http("/verification/delivery", { serverId: "1", challengeId, outcome: "succeeded" })
    f.advance(61000)
    const again = await f.http("/verification/issue", { ...f.issueRequest(), linkToken: "d".repeat(32) })
    assert.equal(((await again.json()) as { issued: boolean }).issued, true)
})

async function reservedProof(f: Awaited<ReturnType<typeof fixture>>) {
    const challengeId = await f.issue()
    await f.start()
    await f.solve(challengeId)
    const claim = (await (
        await f.http("/verification/claim", {
            serverId: "1",
            challengeId,
            context: f.context,
            panelVerified: true,
        })
    ).json()) as { sourceId: string; createdAt: number }
    const evaluate = async () =>
        (
            await f.http("/roles/evaluate", {
                serverId: "1",
                sourceId: claim.sourceId,
                createdAt: claim.createdAt,
                context: f.context,
                operation: {
                    type: "verify",
                    name: "rules",
                    revision: 1,
                    messageId: "50",
                    panelVerified: true,
                    reactionPresent: true,
                },
            })
        ).json() as Promise<{ status: string; grant?: { attemptId: string; dispatchExpiresAt: number } }>
    const first = await evaluate()
    assert.equal(first.status, "reserved")
    assert.ok(first.grant)
    assert.equal((await evaluate()).status, "blocked")
    return { evaluate, first: first.grant }
}

test("a bot restart releases an undispatched verification grant so the proof reserves it again", async (test) => {
    const f = await fixture(test),
        { evaluate, first } = await reservedProof(f)
    f.advance(60000)
    assert.equal((await f.http("/roles/observe", { serverId: "1", mode: "restart" })).status, 200)
    const retried = await evaluate()
    assert.equal(retried.status, "reserved")
    assert.notEqual(retried.grant?.attemptId, first.attemptId)
})

test("a retried verification grant expires with its proof", async (test) => {
    const f = await fixture(test),
        { evaluate } = await reservedProof(f)
    f.advance(150000)
    await f.t.run(async (ctx) => {
        const attempt = (await ctx.db.query("roleAttempts").first())!
        await ctx.db.patch(attempt._id, { outcome: "failed", noDispatch: true, finishedAt: f.now() })
        await ctx.db.patch(attempt.ownershipId, { status: "idle" })
    })
    const retried = await evaluate()
    assert.equal(retried.status, "reserved")
    assert.equal(retried.grant?.dispatchExpiresAt, (await f.privateRow())!.solveExpiresAt! + 180000)
})

test("public lifecycle rejects wrong identity, invalid service auth, copied sources and simple rules bypass", async (test) => {
    const f = await fixture(test)
    assert.equal((await f.http("/verification/issue", f.issueRequest(), false)).status, 401)
    await f.issue()
    f.providerUser("21")
    await assert.rejects(f.start())
    f.providerUser("20")
    const denied = await f.http("/roles/evaluate", {
        serverId: "1",
        sourceId: "ordinary_reaction",
        createdAt: f.now(),
        context: f.context,
        operation: {
            type: "verify",
            name: "rules",
            revision: 1,
            messageId: "50",
            panelVerified: true,
            reactionPresent: true,
        },
    })
    assert.equal(denied.status, 403)
    assert.equal(await f.t.run((ctx) => ctx.db.query("roleAcknowledgments").first()), null)
    assert.equal((await f.http("/verification/issue", { ...f.issueRequest(), serverId: "2" })).status, 403)
})

test("a lost ride uses up a try, shows where the whirl was and leaves the deadline and the waiting field alone", async (test) => {
    const f = await fixture(test),
        challengeId = await f.issue(),
        started = await f.start(),
        begun = await f.begin(challengeId, 30)
    assert.deepEqual(Object.keys(begun).sort(), ["light", "motion", "ride"])
    assert.equal(begun.light, 0.25)
    // A second and a half of motion, and no word about the way
    assert.equal(decodeMotionFrames(begun.motion!).length, 46)
    const inside = await f.check(challengeId)
    assert.deepEqual(Object.keys(inside).sort(), ["light", "motion"])
    assert.ok(inside.light > begun.light)
    let answer = inside
    while (!answer.view) answer = await f.check(challengeId, false)
    assert.equal(answer.light, 0)
    assert.ok(Math.hypot(answer.whirl!.x - 128, answer.whirl!.y - 128) < 180)
    assert.equal(answer.view.status, "started")
    assert.equal(answer.view.attemptsRemaining, 2)
    assert.equal(answer.view.expiresAt, started.expiresAt)
    assert.equal(answer.view.motion, undefined)
    assert.equal(await f.kept(), null)
    assert.equal((await f.start()).motion, started.motion)
    assert.equal((await f.play(challengeId, false)).attemptsRemaining, 1)
    const first = (await f.privateRow())!.motionSeed!,
        last = await f.play(challengeId, false)
    assert.equal(last.status, "failed")
    assert.equal(last.attemptsRemaining, 0)
    assert.notDeepEqual(whirlWay(first, 1), whirlWay(first, 2))
    assert.notDeepEqual(whirlWay(first, 2), whirlWay(first, 3))
    assert.equal((await f.privateRow())!.motionSeed, undefined)
    assert.equal((await f.begin(challengeId)).view?.status, "failed")
})

test("a ride is answered once for every 400 ms, repeats lost answers and never runs ahead of the backend's clock", async (test) => {
    const f = await fixture(test),
        challengeId = await f.issue()
    await f.start()
    const begun = await f.begin(challengeId)
    // The answer to the beginning was lost, so the page begins again without using up a try
    f.advance(300)
    const again = await f.begin(challengeId)
    assert.deepEqual(again, begun)
    assert.equal((await f.privateRow())!.attempts, 1)
    await assert.rejects(f.check(challengeId, true, 350), /Invalid ride/)
    const answer = await f.check(challengeId),
        ride = (await f.kept())!
    const repeated = await f.t.mutation(api.verification.ride, {
        sessionToken: f.sessionToken,
        challengeId,
        ride: ride.startedAt,
        frames: 46,
        path: [{ x: 128, y: 128, t: 400 }],
    })
    assert.deepEqual(repeated, answer)
    assert.deepEqual(await f.kept(), ride)
    // Only what is missing is sent, and only up to a moment past the check
    const rest = await f.t.mutation(api.verification.ride, {
        sessionToken: f.sessionToken,
        challengeId,
        ride: ride.startedAt,
        frames: 46,
        path: [{ x: 128, y: 128, t: 400 }],
    })
    assert.equal(decodeMotionFrames(rest.motion!).length, 12)
    // A check of another ride changes nothing
    const stale = await f.t.mutation(api.verification.ride, {
        sessionToken: f.sessionToken,
        challengeId,
        ride: ride.startedAt - 1,
        frames: 0,
        path: [{ x: 128, y: 128, t: 800 }],
    })
    assert.equal(stale.view?.status, "started")
    assert.deepEqual(await f.kept(), ride)
    // Samples from a moment that has not come yet end the try
    f.advance(-700)
    const early = await f.check(challengeId, true, 800)
    assert.equal(early.view?.attemptsRemaining, 2)
})

test("a ride left behind counts as a try, and the last one cannot be taken up again after a reload", async (test) => {
    const f = await fixture(test),
        challengeId = await f.issue()
    await f.start()
    for (const attempts of [1, 2, 3]) {
        await f.begin(challengeId)
        await f.check(challengeId)
        assert.equal((await f.privateRow())!.attempts, attempts)
    }
    const view = await f.t.action(api.verification.inspect, { sessionToken: f.sessionToken, linkToken: f.linkToken })
    assert.equal(view.status, "failed")
    assert.equal(view.motion, undefined)
    assert.equal((await f.begin(challengeId)).view?.status, "failed")
    // The wait before the next link runs from the start of the check, and the page counts it down
    assert.ok(view.retryAt! > f.now())
    const next = await f.http("/verification/issue", { ...f.issueRequest(), linkToken: "f".repeat(32) })
    assert.deepEqual(await next.json(), { issued: false, outOfTries: true })
})

test("a won ride is refused when the rules changed while it ran", async (test) => {
    const f = await fixture(test),
        challengeId = await f.issue()
    await f.start()
    await f.begin(challengeId)
    await f.check(challengeId)
    await f.t.run(async (ctx) => {
        const panel = (await ctx.db.query("rolePanels").first())!
        await ctx.db.patch(panel._id, { revision: 2, published: { ...panel.published!, revision: 2 } })
    })
    await assert.rejects(async () => {
        for (;;) if ((await f.check(challengeId)).view) return
    }, /rules changed/)
    assert.equal((await f.privateRow())!.solvedAt, undefined)
})

test("a page from before the whirl gets a check without a picture, and its link still works after a reload", async (test) => {
    const f = await fixture(test),
        challengeId = await f.issue(),
        old = { sessionToken: f.sessionToken, linkToken: f.linkToken }
    const view = await f.t.action(api.verification.start, { ...old, turnstileToken: "synthetic-old-page-token" })
    // The page reads this as moving dots it could not show and asks to reload
    assert.equal(view.status, "started")
    assert.equal(view.motion, undefined)
    assert.equal((view as { motionFrames?: string }).motionFrames, undefined)
    assert.equal(f.turnstileCalls(), 0)
    assert.equal((await f.privateRow())!.status, "issued")
    await f.start()
    const answered = await f.t.action(api.verification.answer, {
        sessionToken: f.sessionToken,
        challengeId,
        path: [{ x: 24, y: 128, t: 0 }],
    })
    assert.equal(answered.status, "started")
    assert.equal(answered.motion, undefined)
    assert.equal((await f.privateRow())!.attempts, 0)
    assert.equal((await f.solve(challengeId)).status, "solved")
})

test("public challenge deadline equality expires and refreshing start does not extend it", async (test) => {
    const f = await fixture(test),
        challengeId = await f.issue()
    await f.start()
    await f.begin(challengeId)
    f.advance(120000)
    const expired = await f.start()
    assert.equal(expired.status, "expired")
    assert.equal(expired.motion, undefined)
    assert.equal((await f.check(challengeId)).view?.status, "expired")
    assert.equal((await f.begin(challengeId)).view?.status, "expired")
})

test("reissue and staff review clear a started motion challenge's private payload", async (test) => {
    for (const operation of ["reissue", "review"] as const)
        await test.test(operation, async (test) => {
            const f = await fixture(test),
                challengeId = await f.issue()
            await f.start()
            assert.match((await f.privateRow())!.motionSeed!, /^[0-9a-f]{32}$/)
            if (operation === "reissue") {
                f.advance(120000)
                assert.equal(
                    (
                        (await (
                            await f.http("/verification/issue", { ...f.issueRequest(), linkToken: "d".repeat(32) })
                        ).json()) as { issued: boolean }
                    ).issued,
                    true,
                )
            } else {
                const actor = {
                    originServerId: "1",
                    userId: "10",
                    roleIds: [],
                    isOwner: true,
                    isAdministrator: false,
                    nativePermissionAuthorized: true,
                }
                assert.equal(
                    (
                        await f.http("/verification/review", {
                            serverId: "1",
                            challengeId,
                            actor,
                            context: f.context,
                            panelVerified: true,
                        })
                    ).status,
                    200,
                )
            }
            const row = (await f.privateRow())!
            assert.equal(row.status, operation === "reissue" ? "expired" : "solved")
            assert.equal(row.motionSeed, undefined)
        })
})

test("manual review requires fresh native administrator and exact current member epoch", async (test) => {
    const f = await fixture(test),
        challengeId = await f.issue()
    const actor = {
        originServerId: "1",
        userId: "10",
        roleIds: [],
        isOwner: false,
        isAdministrator: false,
        nativePermissionAuthorized: true,
    }
    const input = { serverId: "1", challengeId, actor, context: f.context, panelVerified: true }
    assert.equal((await f.http("/verification/review", input)).status, 403)
    assert.equal(
        (
            await f.http("/verification/review", {
                ...input,
                actor: { ...actor, isOwner: true },
                context: { ...f.context, joinedAt: new Date(f.now()).toISOString() },
            })
        ).status,
        409,
    )
    assert.equal((await f.http("/verification/review", { ...input, actor: { ...actor, isOwner: true } })).status, 200)
    const row = await f.privateRow()
    assert.equal(row!.status, "solved")
    assert.equal(row!.reviewedBy, "10")
    assert.equal(row!.motionSeed, undefined)
})

test("two tabs cannot ride for one another", async (test) => {
    const f = await fixture(test),
        challengeId = await f.issue()
    await f.start()
    await f.begin(challengeId)
    await f.check(challengeId)
    const first = (await f.kept())!.startedAt
    await f.begin(challengeId)
    const left = await f.t.mutation(api.verification.ride, {
        sessionToken: f.sessionToken,
        challengeId,
        ride: first,
        frames: 0,
        path: [{ x: 128, y: 128, t: 800 }],
    })
    assert.ok(left.view)
    assert.equal((await f.kept())!.t, 0)
})

test("rejoin epoch and disabled verification invalidate an in-flight proof, unrelated role saves do not", async (test) => {
    const f = await fixture(test),
        challengeId = await f.issue()
    await f.start()
    await f.solve(challengeId)
    const binding = {
        serverId: "1",
        challengeId,
        context: { ...f.context, joinedAt: new Date(f.now()).toISOString() },
        panelVerified: true,
    }
    assert.equal((await f.http("/verification/claim", binding)).status, 409)
    // Any roles dashboard save bumps the shared revision, which must not affect verification links or proofs
    await f.t.run(async (ctx) => {
        const settings = (await ctx.db.query("roleSettings").first())!
        await ctx.db.patch(settings._id, { dashboardRevision: 7 })
    })
    assert.equal(
        (await f.t.action(api.verification.inspect, { sessionToken: f.sessionToken, linkToken: f.linkToken })).status,
        "solved",
    )
    assert.deepEqual(
        (
            (await (await f.http("/verification/ready", { serverId: "1" })).json()) as {
                requests: Array<{ challengeId: string }>
            }
        ).requests.map((request) => request.challengeId),
        [challengeId],
    )
    await f.t.run(async (ctx) => {
        const settings = (await ctx.db.query("roleSettings").first())!
        await ctx.db.patch(settings._id, { config: { ...settings.config, verificationEnabled: false } })
    })
    await assert.rejects(f.t.action(api.verification.inspect, { sessionToken: f.sessionToken, linkToken: f.linkToken }))
    assert.equal((await f.http("/verification/claim", { ...binding, context: f.context })).status, 403)
})

test("public issuance cooldown prevents link farming and link expires after ten minutes", async (test) => {
    const f = await fixture(test)
    await f.issue()
    assert.equal(
        (
            (await (
                await f.http("/verification/issue", { ...f.issueRequest(), linkToken: "d".repeat(32) })
            ).json()) as { issued: boolean }
        ).issued,
        false,
    )
    f.advance(600000)
    const expired = await f.start()
    assert.equal(expired.status, "expired")
})

test("three lost tries hold the next link for five minutes, and a link that never reached the member holds none, up to five an hour", async (test) => {
    const f = await fixture(test)
    const next = async (token: string) =>
        (await (await f.http("/verification/issue", { ...f.issueRequest(), linkToken: token.repeat(32) })).json()) as {
            issued: boolean
            challengeId: string
        }
    const report = async (challengeId: string) =>
        (await f.http("/verification/delivery", { serverId: "1", challengeId, outcome: "failed" })).json()
    await f.issue()
    const started = f.now(),
        { challengeId } = await f.start()
    assert.equal((await f.play(challengeId, false)).status, "started")
    assert.equal((await f.play(challengeId, false)).status, "started")
    assert.deepEqual(await next("1"), { issued: false }, "the third try is still open")
    const lost = await f.play(challengeId, false)
    assert.equal(lost.status, "failed")
    assert.equal(lost.retryAt, started + 300000)
    f.advance(started + 299999 - f.now())
    assert.deepEqual(await next("1"), { issued: false, outOfTries: true })
    f.advance(1)
    const second = await next("2")
    assert.equal(second.issued, true)
    assert.equal((await next("3")).issued, false, "a link that is on its way holds the next one")
    assert.deepEqual(await report(second.challengeId), { recorded: true })
    for (const token of ["4", "5", "6"]) {
        const link = await next(token)
        assert.equal(link.issued, true)
        await report(link.challengeId)
    }
    assert.equal((await f.http("/verification/issue", { ...f.issueRequest(), linkToken: "7".repeat(32) })).status, 429)
})

test("a link reported as undelivered still works for a member who got it, and their role is waited for", async (test) => {
    const f = await fixture(test)
    const challengeId = await f.issue()
    await f.http("/verification/delivery", { serverId: "1", challengeId, outcome: "failed" })
    await f.start()
    const solved = await f.solve(challengeId)
    assert.deepEqual([solved.status, solved.deliveryOutcome], ["solved", undefined])
    const { requests } = (await (await f.http("/verification/ready", { serverId: "1" })).json()) as {
        requests: Array<{ challengeId: string }>
    }
    assert.deepEqual(
        requests.map((row) => row.challengeId),
        [challengeId],
    )
})

test("repeated native reactions cannot replace an active challenge to reset its solving clock", async (test) => {
    const f = await fixture(test)
    await f.issue()
    const started = await f.start()
    f.advance(60000)
    const response = await f.http("/verification/issue", { ...f.issueRequest(), linkToken: "f".repeat(32) })
    assert.deepEqual(await response.json(), { issued: false })
    const fresh = await f.start()
    assert.equal(fresh.challengeId, started.challengeId)
    assert.equal(fresh.expiresAt, started.expiresAt)
})

test("started challenge rejects another session for the same account and invalid input does not consume attempts", async (test) => {
    const f = await fixture(test),
        challengeId = await f.issue()
    await f.start()
    const token = "e".repeat(64),
        hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))).toString("hex")
    await f.t.run((ctx) =>
        ctx.db.insert("dashboardSessions", {
            memberServers: [],
            tokenHash: hash,
            accessToken: "synthetic-second-session",
            userId: "20",
            userName: "Synthetic member",
            servers: [],
            expiresAt: f.now() + 3600000,
            lifetimeAt: f.now() + 3600000,
        }),
    )
    await assert.rejects(
        f.t.action(api.verification.start, {
            sessionToken: token,
            linkToken: f.linkToken,
            turnstileToken: "synthetic-second-session-token",
            version: MOTION_CAPTCHA_VERSION,
        }),
    )
    await assert.rejects(f.t.mutation(api.verification.ride, { sessionToken: token, challengeId, from: 0 }))
    for (const from of [-1, 0.5, MOTION_CAPTCHA_LOOP]) await assert.rejects(f.begin(challengeId, from), /Invalid ride/)
    await assert.rejects(f.t.mutation(api.verification.ride, { sessionToken: f.sessionToken, challengeId }))
    await assert.rejects(
        f.t.mutation(api.verification.ride, {
            sessionToken: f.sessionToken,
            challengeId,
            ride: 1,
            frames: 0,
            path: [],
        }),
    )
    assert.equal((await f.privateRow())!.attempts, 0)
})

test("ready discovery skips settled proofs, keeps redeemed ones until settled and expires obsolete panel proofs", async (test) => {
    const f = await fixture(test),
        challengeId = await f.issue()
    await f.start()
    await f.solve(challengeId)
    const proof = (await f.privateRow())!,
        ready = async () =>
            (
                (await (await f.http("/verification/ready", { serverId: "1" })).json()) as {
                    requests: Array<{ challengeId: string }>
                }
            ).requests.map((request) => request.challengeId)
    // Ten older proofs for members who left hide the newest until the bot settles them as failed
    const departed = await f.t.run(async (ctx) => {
        const { _id, _creationTime, ...copy } = proof,
            ids: string[] = []
        for (let index = 0; index < 10; index++)
            ids.push(
                await ctx.db.insert("verificationLinks", {
                    ...copy,
                    createdAt: copy.createdAt - 1000 + index,
                    userId: String(100 + index),
                    linkHash: String(index).padStart(64, "0"),
                }),
            )
        return ids
    })
    assert.equal((await ready()).includes(challengeId), false)
    for (const id of departed)
        assert.deepEqual(
            await (
                await f.http("/verification/delivery", { serverId: "1", challengeId: id, outcome: "failed" })
            ).json(),
            { recorded: true },
        )
    assert.deepEqual(await ready(), [challengeId])
    // A proof redeemed before a restart stays discoverable until its role is confirmed
    await f.t.run((ctx) => ctx.db.patch(proof._id, { status: "redeemed", redeemedAt: f.now() }))
    assert.deepEqual(await ready(), [challengeId])
    await f.t.run(async (ctx) => {
        const panel = (await ctx.db.query("rolePanels").first())!
        await ctx.db.patch(panel._id, { enabled: false })
    })
    const obsolete = await f.http("/verification/ready", { serverId: "1" })
    assert.deepEqual(await obsolete.json(), { requests: [] })
    assert.equal((await f.privateRow())!.status, "expired")
})

test("scheduled retention erases exact transient challenges after twenty-four hours", async (test) => {
    const f = await fixture(test)
    await f.issue()
    await f.start()
    f.advance(86400000)
    test.mock.timers.tick(86400000)
    await f.t.finishInProgressScheduledFunctions()
    assert.equal(await f.privateRow(), null)
})

test("Simple acknowledgment cannot authorize dependent roles or advanced dispatch", async (test) => {
    const f = await fixture(test)
    await f.t.run((ctx) =>
        ctx.db.insert("roleAcknowledgments", {
            advancedVerified: false,
            serverId: "1",
            userId: "20",
            joinedAt: f.context.joinedAt,
            rulesRevision: 1,
            panelName: "rules",
            acknowledgedAt: f.now(),
        }),
    )
    const reaction = await f.http("/roles/evaluate", {
        serverId: "1",
        sourceId: "ordinary_reaction",
        createdAt: f.now(),
        context: f.context,
        operation: {
            type: "verify",
            name: "rules",
            revision: 1,
            messageId: "50",
            panelVerified: true,
            reactionPresent: true,
        },
    })
    assert.equal(reaction.status, 403)
    await f.t.run(async (ctx) => {
        const settings = (await ctx.db.query("roleSettings").first())!
        await ctx.db.patch(settings._id, { config: { ...settings.config, autoroleEnabled: true, autoroleIds: ["40"] } })
    })
    const join = await f.http("/roles/evaluate", {
        serverId: "1",
        sourceId: "synthetic_join",
        createdAt: Date.parse(f.context.joinedAt),
        context: f.context,
        operation: { type: "join" },
    })
    assert.equal(join.status, 403)
})

/** What a server chose for Cloudflare. Undefined is a server from before there was a choice */
const choose = (f: Awaited<ReturnType<typeof fixture>>, turnstileEnabled: boolean | undefined) =>
    f.t.run(async (ctx) => {
        const row = (await ctx.db.query("roleSettings").first())!
        await ctx.db.patch(row._id, {
            config: { ...row.config, ...(turnstileEnabled === undefined ? {} : { turnstileEnabled }) },
        })
    })
const startWithout = (f: Awaited<ReturnType<typeof fixture>>) =>
    f.t.action(api.verification.start, {
        sessionToken: f.sessionToken,
        linkToken: f.linkToken,
        version: MOTION_CAPTCHA_VERSION,
    })
test("Cloudflare is asked exactly when the host has keys and the server did not turn it off", async (test) => {
    const cases = [
        { key: true, chosen: undefined, asks: true },
        { key: true, chosen: true, asks: true },
        { key: true, chosen: false, asks: false },
        { key: false, chosen: undefined, asks: false },
        { key: false, chosen: true, asks: false },
        { key: false, chosen: false, asks: false },
    ]
    for (const { key, chosen, asks } of cases)
        await test.test(
            `${key ? "keys" : "no keys"}, ${chosen === undefined ? "never chosen" : chosen}`,
            async (test) => {
                const f = await fixture(test),
                    challengeId = await f.issue()
                if (!key) setTestEnv({ TURNSTILE_SECRET_KEY: undefined, TURNSTILE_HOSTNAMES: undefined })
                await choose(f, chosen)
                const view = await f.t.action(api.verification.inspect, {
                    sessionToken: f.sessionToken,
                    linkToken: f.linkToken,
                })
                assert.equal(view.turnstile, asks ? true : undefined)
                if (asks) {
                    // A page that leaves the token out is refused, whatever it was shown
                    await assert.rejects(startWithout(f), /Complete the Turnstile verification/)
                    assert.equal((await f.privateRow())!.status, "issued")
                } else {
                    // A token nobody asked for is never sent to Cloudflare
                    assert.equal((await f.start()).status, "started")
                    assert.equal(f.turnstileCalls(), 0)
                    assert.equal((await f.solve(challengeId)).status, "solved")
                }
            },
        )
})
test("a server that turns Cloudflare on during a start without it still gets its answer checked", async (test) => {
    const f = await fixture(test)
    await f.issue()
    await choose(f, false)
    const barrier = f.pauseProvider(),
        pending = startWithout(f)
    await barrier.entered
    await choose(f, true)
    barrier.release()
    await assert.rejects(pending, /Complete the Turnstile verification/)
    assert.equal((await f.privateRow())!.status, "issued")
})

test("public start requires a bounded Turnstile token and usable hostnames where Cloudflare is asked", async (test) => {
    const f = await fixture(test)
    await f.issue()
    await assert.rejects(startWithout(f))
    for (const token of ["", " ", "x".repeat(2049)])
        await assert.rejects(f.start(token), /Complete the Turnstile verification/)
    setTestEnv({ TURNSTILE_HOSTNAMES: undefined })
    await assert.rejects(f.start(), /Turnstile verification unavailable/)
    setTestEnv({ TURNSTILE_HOSTNAMES: " , " })
    await assert.rejects(f.start(), /Turnstile verification unavailable/)
    assert.equal(f.turnstileCalls(), 0)
    const row = (await f.privateRow())!
    assert.equal(row.status, "issued")
    assert.equal(row.startedAt, undefined)
    assert.equal(row.attempts, 0)
})

test("public start fails closed on invalid, expired, replayed and mismatched Turnstile results", async (test) => {
    const results = [
        { success: false, "error-codes": ["invalid-input-response"] },
        { success: false, "error-codes": ["timeout-or-duplicate"] },
        { success: "true", action: "verification_start", hostname: "localhost" },
        { success: true, action: "login", hostname: "localhost" },
        { success: true, hostname: "localhost" },
        { success: true, action: "verification_start", hostname: "localhost.attacker.invalid" },
        { success: true, action: "verification_start", hostname: "sub.synthetic.example.invalid" },
        { success: true, action: "verification_start" },
        null,
        [],
    ]
    for (const [index, result] of results.entries())
        await test.test(`response ${index}`, async (test) => {
            const f = await fixture(test)
            await f.issue()
            f.turnstileResponse(async () => Response.json(result))
            await assert.rejects(f.start(), /Turnstile verification failed/)
            assert.equal(f.turnstileCalls(), 1)
            const row = (await f.privateRow())!
            assert.equal(row.status, "issued")
            assert.equal(row.startedAt, undefined)
            assert.equal(row.attempts, 0)
        })
})

test("public start rejects provider failures without leaking provider content", async (test) => {
    for (const failure of ["network", "http", "json"] as const)
        await test.test(failure, async (test) => {
            const f = await fixture(test)
            await f.issue()
            f.turnstileResponse(async () => {
                if (failure === "network") throw new Error("synthetic-private-provider-detail")
                return new Response("synthetic-private-provider-detail", { status: failure === "http" ? 503 : 200 })
            })
            await assert.rejects(f.start(), (error) => {
                assert.match(String(error), /Turnstile verification unavailable/)
                assert.doesNotMatch(String(error), /synthetic-private-provider-detail|synthetic-turnstile-secret/)
                return true
            })
            assert.equal((await f.privateRow())!.status, "issued")
        })
})

test("public start accepts an exact configured hostname and fences token replay without extending the timer", async (test) => {
    const f = await fixture(test)
    await f.issue()
    const token = "synthetic-single-use-turnstile-token",
        started = await f.start(token)
    f.advance(10000)
    // Starting again only shows the running check, so Cloudflare is not asked about it
    assert.equal((await f.start(token)).expiresAt, started.expiresAt)
    assert.equal(f.turnstileCalls(), 1)
    f.advance(110000)
    const next = { linkToken: "d".repeat(32) }
    assert.equal((await f.http("/verification/issue", { ...f.issueRequest(), ...next })).status, 200)
    const input = { sessionToken: f.sessionToken, ...next, version: MOTION_CAPTCHA_VERSION }
    await assert.rejects(
        f.t.action(api.verification.start, { ...input, turnstileToken: token }),
        /Turnstile verification failed/,
    )
    f.turnstileResponse(async () =>
        Response.json({ success: true, action: "verification_start", hostname: "synthetic.example.invalid" }),
    )
    const other = await f.t.action(api.verification.start, { ...input, turnstileToken: "x".repeat(2048) })
    assert.equal(other.status, "started")
})

test("public start rejects wrong account, stale session and policy before consuming a Turnstile token", async (test) => {
    for (const invalidation of ["account", "session", "settings", "link"] as const)
        await test.test(invalidation, async (test) => {
            const f = await fixture(test)
            await f.issue()
            if (invalidation === "link") f.advance(600000)
            else
                await f.t.run(async (ctx) => {
                    if (invalidation === "account") {
                        const row = (await ctx.db.query("verificationLinks").first())!
                        await ctx.db.patch(row._id, { userId: "21" })
                    } else if (invalidation === "session") {
                        const row = (await ctx.db.query("dashboardSessions").first())!
                        await ctx.db.patch(row._id, { expiresAt: f.now() })
                    } else {
                        const row = (await ctx.db.query("roleSettings").first())!
                        await ctx.db.patch(row._id, { config: { ...row.config, verificationEnabled: false } })
                    }
                })
            if (invalidation === "link") assert.equal((await f.start()).status, "expired")
            else if (invalidation === "account")
                // The website tells this member to switch accounts, since a new link would go to the same account
                await assert.rejects(
                    f.start(),
                    (error: { data?: { error?: unknown } }) =>
                        error.data?.error === "Verification request belongs to another account",
                )
            else await assert.rejects(f.start())
            assert.equal(f.turnstileCalls(), 0)
            assert.equal((await f.privateRow())!.startedAt, undefined)
        })
})

test("pending Turnstile success cannot override changed account, session, policy or link expiry", async (test) => {
    for (const invalidation of ["account", "revoked", "expired", "lifetime", "settings", "panel", "link"] as const)
        await test.test(invalidation, async (test) => {
            const f = await fixture(test)
            await f.issue()
            let reached!: () => void, release!: () => void
            const entered = new Promise<void>((resolve) => {
                    reached = resolve
                }),
                wait = new Promise<void>((resolve) => {
                    release = resolve
                })
            f.turnstileResponse(async () => {
                reached()
                await wait
                return Response.json({ success: true, action: "verification_start", hostname: "localhost" })
            })
            const pending = f.start()
            await entered
            if (invalidation === "revoked") await f.t.mutation(api.dashboard.logout, { sessionToken: f.sessionToken })
            else if (invalidation === "link") f.advance(600000)
            else
                await f.t.run(async (ctx) => {
                    if (invalidation === "account") {
                        const row = (await ctx.db.query("verificationLinks").first())!
                        await ctx.db.patch(row._id, { userId: "21" })
                    } else if (invalidation === "expired" || invalidation === "lifetime") {
                        const row = (await ctx.db.query("dashboardSessions").first())!
                        await ctx.db.patch(
                            row._id,
                            invalidation === "expired" ? { expiresAt: f.now() } : { lifetimeAt: f.now() },
                        )
                    } else if (invalidation === "settings") {
                        const row = (await ctx.db.query("roleSettings").first())!
                        await ctx.db.patch(row._id, { config: { ...row.config, verificationEnabled: false } })
                    } else {
                        const row = (await ctx.db.query("rolePanels").first())!
                        await ctx.db.patch(row._id, { revision: 2, published: { ...row.published!, revision: 2 } })
                    }
                })
            release()
            if (invalidation === "link") assert.equal((await pending).status, "expired")
            else await assert.rejects(pending)
            const row = (await f.privateRow())!
            assert.equal(row.startedAt, undefined)
            assert.equal(row.attempts, 0)
            assert.equal(row.motionSeed, undefined)
        })
})

test("verification actions reject browser client tokens and enforce Convex-side per-session throttling before provider calls", async (test) => {
    const f = await fixture(test)
    await f.issue()
    // Browser clientToken format is rejected with 401 before touching external providers
    await assert.rejects(
        f.t.action(api.verification.inspect, {
            sessionToken: `synthetic_id.1.${"c".repeat(64)}`,
            linkToken: f.linkToken,
        }),
        (error: { data?: { status?: unknown } }) => error.data?.status === 401,
    )
    // Direct Convex calls past 30 per minute fail with 429 before invoking Turnstile or Fluxer
    for (let index = 0; index < 30; index++)
        await f.t.action(api.verification.inspect, { sessionToken: f.sessionToken, linkToken: f.linkToken })
    await assert.rejects(
        f.t.action(api.verification.start, {
            sessionToken: f.sessionToken,
            linkToken: f.linkToken,
            turnstileToken: "synthetic-turnstile-token-after-limit",
        }),
        (error: { data?: { status?: unknown } }) => error.data?.status === 429,
    )
    assert.equal(f.turnstileCalls(), 0)
    // Advancing past the 60-second window resets the throttle
    f.advance(60_000)
    assert.equal(
        (await f.t.action(api.verification.inspect, { sessionToken: f.sessionToken, linkToken: f.linkToken })).status,
        "issued",
    )
})

test("verification checks only oauth2/@me without listing guilds and honors idle/lifetime bounds after 5-minute expiresAt", async (test) => {
    const f = await fixture(test),
        challengeId = await f.issue()
    // Give the session a realistic 5-minute read window with a 30-day idle window and 90-day lifetime
    await f.t.run(async (ctx) => {
        const session = (await ctx.db.query("dashboardSessions").first())!
        await ctx.db.patch(session._id, {
            expiresAt: f.now() + 300_000,
            idleAt: f.now() + 30 * 86_400_000,
            lifetimeAt: f.now() + 90 * 86_400_000,
        })
    })
    // Move past the 5-minute dashboard read expiresAt while still within idleAt and lifetimeAt
    f.advance(600_000 - 60_000)
    const inspected = await f.t.action(api.verification.inspect, {
        sessionToken: f.sessionToken,
        linkToken: f.linkToken,
    })
    assert.equal(inspected.status, "issued")
    const started = await f.start()
    assert.equal(started.status, "started")
    const solved = await f.solve(challengeId)
    assert.equal(solved.status, "solved")
    // None of inspect, start or answer calls /v1/users/@me/guilds
    assert.equal(f.guildCalls(), 0)

    // Once idleAt passes, owned() rejects with 401
    await f.t.run(async (ctx) => {
        const session = (await ctx.db.query("dashboardSessions").first())!
        await ctx.db.patch(session._id, { idleAt: f.now() })
    })
    await assert.rejects(
        f.t.action(api.verification.inspect, { sessionToken: f.sessionToken, linkToken: f.linkToken }),
        /Sign in again/,
    )
})

test("Verification reports the server prefix and expires pending delivery even while the worker is offline", async (test) => {
    const f = await fixture(test),
        challengeId = await f.issue()
    await f.t.run((ctx) =>
        ctx.db.insert("generalSettings", {
            serverId: "1",
            prefix: "??",
            revision: 1,
            updatedAt: f.now(),
            updatedBy: "20",
        }),
    )
    const inspect = () => f.t.action(api.verification.inspect, { sessionToken: f.sessionToken, linkToken: f.linkToken })
    assert.equal((await inspect()).prefix, "??")
    assert.equal((await f.start()).prefix, "??")
    assert.equal((await f.solve(challengeId)).status, "solved")
    f.advance(295000)
    const expired = await inspect()
    assert.equal(expired.status, "expired")
    assert.equal(expired.deliveryExpired, true)
})
