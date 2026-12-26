import assert from "node:assert/strict"
import { test } from "node:test"
import { MOTION_CAPTCHA_VERSION } from "@neonflux/contracts/motion-captcha"
import { createSlidingWindowRateLimiter } from "../src/server/rate-limit.ts"
import {
    createVerificationHandler,
    createVerificationVelocityGuard,
    resetVerificationVelocityGuard,
} from "../src/server/verification.ts"

test("Verification bridge takes identity only from HttpOnly session and rejects cross-origin/malformed answers", async () => {
    const seen: unknown[] = []
    const view = {
        challengeId: "test",
        serverId: "2",
        panelName: "Test",
        status: "started" as const,
        linkExpiresAt: 10000,
        expiresAt: 9000,
        attemptsRemaining: 2,
    }
    const handler = createVerificationHandler("http://localhost:3000", {
        inspect: async (args) => {
            seen.push(args)
            return view
        },
        start: async (args) => {
            seen.push(args)
            return view
        },
        ride: async (args) => {
            seen.push(args)
            return { light: 0 }
        },
    })
    const request = (body: unknown, origin = "http://localhost:3000", query = "") =>
        new Request("http://localhost:3000/api/verification" + query, {
            method: "POST",
            headers: { origin, cookie: "neonflux_session=synthetic-cookie-session" },
            body: JSON.stringify(body),
        })
    assert.equal(
        (
            await handler(
                request({
                    operation: "start",
                    version: MOTION_CAPTCHA_VERSION,
                    linkToken: "a".repeat(32),
                    turnstileToken: "synthetic-browser-check",
                    sessionToken: "browser-forged",
                    userId: "browser-forged",
                }),
            )
        ).status,
        200,
    )
    assert.deepEqual(seen, [
        {
            sessionToken: "synthetic-cookie-session",
            linkToken: "a".repeat(32),
            turnstileToken: "synthetic-browser-check",
            version: MOTION_CAPTCHA_VERSION,
        },
    ])
    const ride = { operation: "ride", challengeId: "test", from: 0 }
    assert.equal((await handler(request({ ...ride, from: "0" }, undefined, "?ride"))).status, 400)
    assert.equal((await handler(request(ride, "https://outside.invalid", "?ride"))).status, 403)
    // Each kind of request keeps to its own limit, so one cannot be sent as the other
    assert.equal((await handler(request(ride))).status, 400)
    assert.equal(
        (await handler(request({ operation: "inspect", linkToken: "a".repeat(32) }, undefined, "?ride"))).status,
        400,
    )
    assert.equal(seen.length, 1)
})

test("Verification start passes on a bounded browser token and shows the site key only where Cloudflare is asked", async () => {
    const seen: unknown[] = []
    const view = {
        challengeId: "test",
        serverId: "2",
        panelName: "Test",
        status: "issued" as const,
        linkExpiresAt: 10000,
        expiresAt: 10000,
        attemptsRemaining: 2,
        turnstile: true as const,
    }
    let asked = true
    const handler = createVerificationHandler(
        "http://localhost:3000",
        {
            inspect: async () => {
                const { turnstile, ...rest } = view
                return asked ? { ...rest, turnstile } : rest
            },
            start: async (args) => {
                seen.push(args)
                return view
            },
            ride: async () => ({ light: 0 }),
        },
        "synthetic-public-key",
    )
    const request = (body: unknown) =>
        new Request("http://localhost:3000/api/verification", {
            method: "POST",
            headers: { origin: "http://localhost:3000", cookie: "neonflux_session=synthetic-session" },
            body: JSON.stringify(body),
        })
    const start = { operation: "start", version: MOTION_CAPTCHA_VERSION, linkToken: "a".repeat(32) }
    for (const turnstileToken of ["", " ", null, 42, "x".repeat(2049)])
        assert.equal((await handler(request({ ...start, turnstileToken }))).status, 400)
    assert.equal(seen.length, 0)
    const inspected = await (await handler(request({ operation: "inspect", linkToken: "a".repeat(32) }))).json()
    // The website's clock comes along, since the page counts down by it
    const { now, ...answer } = inspected as { now: number }
    assert.deepEqual(answer, { ...view, turnstileSiteKey: "synthetic-public-key" })
    assert.ok(Math.abs(Date.now() - now) < 60000)
    asked = false
    const alone = await (await handler(request({ operation: "inspect", linkToken: "a".repeat(32) }))).json()
    assert.equal((alone as { turnstileSiteKey?: string }).turnstileSiteKey, undefined)
    assert.equal((await handler(request({ ...start, turnstileToken: "x".repeat(2048) }))).status, 200)
    // Whether a token was needed is the backend's decision, so one that is missing is passed on as missing
    assert.equal((await handler(request(start))).status, 200)
    assert.deepEqual(
        seen.map((args) => Object.keys(args as object).sort()),
        [
            ["linkToken", "sessionToken", "turnstileToken", "version"],
            ["linkToken", "sessionToken", "version"],
        ],
    )
})

test("Verification bridge forwards the beginning and the bounded checks of a ride", async () => {
    const seen: unknown[] = [],
        path = [
            { x: 128, y: 128, t: 50 },
            { x: 129.25, y: 128, t: 100 },
        ],
        answer = { ride: 7, light: 0.25, motion: "A".repeat(80000) }
    const refuse = async (): Promise<never> => {
        throw new Error("Only rides are expected")
    }
    const handler = createVerificationHandler("http://localhost:3000", {
        inspect: refuse,
        start: refuse,
        ride: async (args) => {
            seen.push(args)
            return answer
        },
    })
    const request = (body: object) =>
        handler(
            new Request("http://localhost:3000/api/verification?ride", {
                method: "POST",
                headers: { origin: "http://localhost:3000", cookie: "neonflux_session=synthetic-session" },
                body: JSON.stringify({ operation: "ride", challengeId: "test", ...body }),
            }),
        )
    assert.deepEqual(await (await request({ from: 12, sessionToken: "forged" })).json(), answer)
    assert.equal((await request({ ride: 7, frames: 46, path, light: 1 })).status, 200)
    const own = { sessionToken: "synthetic-session", challengeId: "test" }
    assert.deepEqual(seen, [
        { ...own, from: 12 },
        { ...own, ride: 7, frames: 46, path },
    ])
    for (const invalid of [
        [],
        Array.from({ length: 41 }, (_, t) => ({ x: 1, y: 1, t })),
        [{ x: 256, y: 128, t: 0 }],
        [{ x: 24, y: 128, t: 0.5 }],
        [{ x: 24, y: 128, t: 0, extra: 1 }],
        [path[1], path[0]],
    ])
        assert.equal((await request({ ride: 7, frames: 46, path: invalid })).status, 400)
    assert.equal((await request({ frames: 46, path })).status, 400)
    assert.equal((await request({ ride: 7, frames: 46, path, padding: "x".repeat(16384) })).status, 400)
    assert.equal(seen.length, 2)
})

test("A page from before an update is asked to reload, whatever it was in the middle of", async () => {
    const refuse = async (): Promise<never> => {
        throw new Error("Nothing may reach the backend")
    }
    const handler = createVerificationHandler("http://localhost:3000", { inspect: refuse, start: refuse, ride: refuse })
    for (const body of [
        { operation: "start", linkToken: "a".repeat(32), turnstileToken: "synthetic-old-token" },
        { operation: "answer", challengeId: "test", path: [{ x: 24, y: 128, t: 0 }] },
    ]) {
        const response = await handler(
            new Request("http://localhost:3000/api/verification", {
                method: "POST",
                headers: { origin: "http://localhost:3000", cookie: "neonflux_session=synthetic-session" },
                body: JSON.stringify(body),
            }),
        )
        assert.equal(response.status, 409)
        assert.deepEqual(await response.json(), { error: "This page is out of date. Reload it to go on", final: true })
    }
})

test("Verification maps final backend rejections to final messages and keeps transient failures retryable", async () => {
    const failure = (status?: number) =>
        Object.assign(
            new Error("synthetic backend failure"),
            status === undefined ? {} : { data: { status, error: "Synthetic rejection" } },
        )
    const handlerFor = (error: Error) =>
        createVerificationHandler("http://localhost:3000", {
            inspect: async () => {
                throw error
            },
            start: async () => {
                throw error
            },
            ride: async () => {
                throw error
            },
        })
    const request = () =>
        new Request("http://localhost:3000/api/verification", {
            method: "POST",
            headers: { origin: "http://localhost:3000", cookie: "neonflux_session=synthetic-session" },
            body: JSON.stringify({ operation: "inspect", linkToken: "a".repeat(32) }),
        })
    for (const status of [401, 403, 404, 409, 429]) {
        const response = await handlerFor(failure(status))(request())
        assert.equal(response.status, status)
        assert.equal(((await response.json()) as { final?: boolean }).final, true)
    }
    const transient = await handlerFor(failure())(request())
    assert.equal(transient.status, 503)
    assert.equal(((await transient.json()) as { final?: boolean }).final, undefined)
    // While staff hold newcomers back the link stays good, so the page offers another try
    const paused = await handlerFor(
        Object.assign(new Error("synthetic pause"), { data: { status: 403, error: "Verification is paused" } }),
    )(request())
    const { error, final } = (await paused.json()) as { error: string; final?: boolean }
    assert.deepEqual([paused.status, final], [403, undefined])
    assert.match(error, /Try again in a few minutes/)
})

test("Verification tells a member signed in as another account to switch accounts instead of asking for a new link", async () => {
    const error = Object.assign(new Error("synthetic backend failure"), {
        data: { status: 403, error: "Verification request belongs to another account" },
    })
    const handler = createVerificationHandler("http://localhost:3000", {
        inspect: async () => {
            throw error
        },
        start: async () => {
            throw error
        },
        ride: async () => {
            throw error
        },
    })
    const response = await handler(
        new Request("http://localhost:3000/api/verification", {
            method: "POST",
            headers: { origin: "http://localhost:3000", cookie: "neonflux_session=synthetic-session" },
            body: JSON.stringify({ operation: "inspect", linkToken: "a".repeat(32) }),
        }),
    )
    assert.equal(response.status, 403)
    assert.deepEqual(await response.json(), {
        error: "This link was sent to a different Fluxer account. Sign out, then sign in as the account that received the link",
        final: true,
    })
})

test("Verification keeps a rejected Turnstile token retryable", async () => {
    for (const [status, message] of [
        [400, "Complete the Turnstile verification"],
        [403, "Turnstile verification failed. Please try again"],
    ] as const) {
        const error = Object.assign(new Error("synthetic backend failure"), { data: { status, error: message } })
        const refuse = async () => {
            throw error
        }
        const handler = createVerificationHandler(
            "http://localhost:3000",
            { inspect: refuse, start: refuse, ride: refuse },
            "synthetic-public-key",
        )
        const response = await handler(
            new Request("http://localhost:3000/api/verification", {
                method: "POST",
                headers: { origin: "http://localhost:3000", cookie: "neonflux_session=synthetic-session" },
                body: JSON.stringify({
                    operation: "start",
                    version: MOTION_CAPTCHA_VERSION,
                    linkToken: "a".repeat(32),
                    turnstileToken: "synthetic-turnstile-token",
                }),
            }),
        )
        assert.equal(response.status, status)
        // The key lets a page that had not asked Cloudflare do so now
        assert.deepEqual(await response.json(), {
            error: "Cloudflare did not accept this browser. Try its check again",
            turnstileSiteKey: "synthetic-public-key",
        })
    }
})

test("Verification enforces __Host- session cookie on HTTPS, Sec-Fetch-Site, rate limiting and strict headers", async () => {
    const view = {
        challengeId: "test",
        serverId: "2",
        panelName: "Test",
        status: "issued" as const,
        linkExpiresAt: 10000,
        expiresAt: 10000,
        attemptsRemaining: 2,
    }
    let now = 1000
    const handler = createVerificationHandler(
        "https://dashboard.example.test",
        { inspect: async () => view, start: async () => view, ride: async () => ({ light: 0 }) },
        "",
        {
            rateLimiter: createSlidingWindowRateLimiter({ limit: 2, windowMs: 10_000 }),
            rideLimiter: createSlidingWindowRateLimiter({ limit: 3, windowMs: 10_000 }),
            now: () => now,
        },
    )
    const makeReq = (headers: Record<string, string>) =>
        new Request("https://dashboard.example.test/api/verification", {
            method: "POST",
            headers,
            body: JSON.stringify({ operation: "inspect", linkToken: "a".repeat(32) }),
        })
    const crossSite = await handler(
        makeReq({
            origin: "https://dashboard.example.test",
            "sec-fetch-site": "cross-site",
            cookie: "__Host-neonflux_session=synthetic-session",
        }),
    )
    assert.equal(crossSite.status, 403)
    const ok = await handler(
        makeReq({
            origin: "https://dashboard.example.test",
            "sec-fetch-site": "same-origin",
            cookie: "__Host-neonflux_session=synthetic-session",
        }),
    )
    assert.equal(ok.status, 200)
    assert.equal(ok.headers.get("cache-control"), "private, no-store")
    assert.equal(ok.headers.get("x-frame-options"), "DENY")
    assert.equal(ok.headers.get("strict-transport-security"), "max-age=31536000")
    const limited = await handler(
        makeReq({
            origin: "https://dashboard.example.test",
            "sec-fetch-site": "same-origin",
            "cf-connecting-ip": "198.51.100.99",
            cookie: "__Host-neonflux_session=synthetic-session",
        }),
    )
    assert.equal(limited.status, 429)
    assert.ok(Number(limited.headers.get("retry-after")) >= 1)
    // Rotating spoofed proxy IP headers cannot bypass session rate limiting
    const spoofedBypass = await handler(
        makeReq({
            origin: "https://dashboard.example.test",
            "sec-fetch-site": "same-origin",
            "cf-connecting-ip": "198.51.100.100",
            cookie: "__Host-neonflux_session=synthetic-session",
        }),
    )
    assert.equal(spoofedBypass.status, 429)
    // A ride has a limit of its own, so its many checks and the other requests do not use up one another
    const rides: number[] = []
    for (let index = 0; index < 4; index++) {
        const response = await handler(
            new Request("https://dashboard.example.test/api/verification?ride", {
                method: "POST",
                headers: {
                    origin: "https://dashboard.example.test",
                    cookie: "__Host-neonflux_session=synthetic-session",
                },
                body: JSON.stringify({ operation: "ride", challengeId: "test", from: 0 }),
            }),
        )
        rides.push(response.status)
    }
    assert.deepEqual(rides, [200, 200, 200, 429])
    now += 10_001
    assert.equal(
        (
            await handler(
                makeReq({
                    origin: "https://dashboard.example.test",
                    "sec-fetch-site": "same-origin",
                    cookie: "__Host-neonflux_session=synthetic-session",
                }),
            )
        ).status,
        200,
    )
})

test("Verification velocity guard allows 3 distinct sessions per server in 15m, blocks 4th with 429 and isolates servers without leaking IP or hashes", async () => {
    const startCalls: Array<{ sessionToken: string; linkToken: string }> = []
    const linkToServer = new Map<string, string>([
        ["a".repeat(32), "1001"],
        ["b".repeat(32), "1001"],
        ["c".repeat(32), "1001"],
        ["d".repeat(32), "1001"],
        ["e".repeat(32), "2002"],
    ])
    const makeView = (linkToken: string) => ({
        challengeId: `challenge-${linkToken.slice(0, 4)}`,
        serverId: linkToServer.get(linkToken) ?? "1001",
        panelName: "Verify",
        status: "issued" as const,
        linkExpiresAt: 9_999_999,
        expiresAt: 9_999_999,
        attemptsRemaining: 2,
    })
    let now = 1_000_000
    const clientIp = "198.51.100.42"
    const handler = createVerificationHandler(
        "https://dashboard.example.test",
        {
            inspect: async (args) => makeView(args.linkToken),
            start: async (args) => {
                startCalls.push({ sessionToken: args.sessionToken, linkToken: args.linkToken })
                return { ...makeView(args.linkToken), status: "started" }
            },
            ride: async () => ({ light: 0 }),
        },
        "",
        { now: () => now, trustProxy: "cloudflare" },
    )
    const startReq = (session: string, linkToken: string, ip?: string) =>
        handler(
            new Request("https://dashboard.example.test/api/verification", {
                method: "POST",
                headers: {
                    origin: "https://dashboard.example.test",
                    "sec-fetch-site": "same-origin",
                    cookie: `__Host-neonflux_session=${session}`,
                    ...(ip ? { "cf-connecting-ip": ip } : {}),
                },
                body: JSON.stringify({
                    operation: "start",
                    version: MOTION_CAPTCHA_VERSION,
                    linkToken,
                    turnstileToken: "synthetic-turnstile-token",
                }),
            }),
        )

    // First 3 distinct sessions on server 1001 succeed, and repeating an existing session does not burn a new slot
    assert.equal((await startReq("sess-1", "a".repeat(32), clientIp)).status, 200)
    assert.equal((await startReq("sess-1", "a".repeat(32), clientIp)).status, 200)
    assert.equal((await startReq("sess-2", "b".repeat(32), clientIp)).status, 200)
    assert.equal((await startReq("sess-3", "c".repeat(32), clientIp)).status, 200)
    assert.equal(startCalls.length, 4)

    // 4th distinct session on server 1001 from the same IP is blocked with 429 before bridge.start runs
    const blocked = await startReq("sess-4", "d".repeat(32), clientIp)
    assert.equal(blocked.status, 429)
    assert.ok(Number(blocked.headers.get("retry-after")) >= 1)
    assert.equal(startCalls.length, 4)
    const blockedText = await blocked.text()
    const blockedJson = JSON.parse(blockedText) as { error?: string }
    assert.match(blockedJson.error ?? "", /Try again in 15 minutes.*!verify review/)
    assert.equal(blockedText.includes(clientIp), false)
    assert.equal(/[a-f0-9]{64}/i.test(blockedText), false)
    for (const [, value] of blocked.headers.entries()) {
        assert.equal(value.includes(clientIp), false)
        assert.equal(/[a-f0-9]{64}/i.test(value), false)
    }

    // Strict server isolation: same IP and 4th session still succeed on a different server
    assert.equal((await startReq("sess-4", "e".repeat(32), clientIp)).status, 200)
    assert.equal(startCalls.length, 5)

    // Missing trusted IP fails open safely
    assert.equal((await startReq("sess-4", "d".repeat(32))).status, 200)
    assert.equal(startCalls.length, 6)

    // After the 15-minute sliding window expires, server 1001 allows starts again
    now += 15 * 60 * 1000 + 1
    assert.equal((await startReq("sess-4", "d".repeat(32), clientIp)).status, 200)
    assert.equal(startCalls.length, 7)
})

test("Verification velocity guard releases slots on failed starts, bounds map size and rotates its secret after 24h", async () => {
    const guard = createVerificationVelocityGuard({ maxSessions: 3, maxEntries: 2 })
    let now = 10_000
    const first = await guard.check("1001", "198.51.100.1", "s1", now)
    assert.equal(first.allowed, true)
    first.release?.()
    assert.equal((await guard.check("1001", "198.51.100.1", "s2", now)).allowed, true)
    assert.equal((await guard.check("1001", "198.51.100.1", "s3", now)).allowed, true)
    assert.equal((await guard.check("1001", "198.51.100.1", "s4", now)).allowed, true)
    assert.equal((await guard.check("1001", "198.51.100.1", "s5", now)).allowed, false)

    // Evicts oldest keys once maxEntries (2) is exceeded
    assert.equal((await guard.check("1002", "198.51.100.2", "s1", now)).allowed, true)
    assert.equal((await guard.check("1003", "198.51.100.3", "s1", now)).allowed, true)
    assert.equal((await guard.check("1001", "198.51.100.1", "s5", now)).allowed, true)

    // 24-hour rotating secret clears all previous buckets
    assert.equal((await guard.check("1004", "198.51.100.4", "s1", now)).allowed, true)
    assert.equal((await guard.check("1004", "198.51.100.4", "s2", now)).allowed, true)
    assert.equal((await guard.check("1004", "198.51.100.4", "s3", now)).allowed, true)
    assert.equal((await guard.check("1004", "198.51.100.4", "s4", now)).allowed, false)
    now += 24 * 60 * 60 * 1000
    assert.equal((await guard.check("1004", "198.51.100.4", "s4", now)).allowed, true)
    resetVerificationVelocityGuard()
})
