import assert from "node:assert/strict"
import { test } from "node:test"
import { createHash } from "node:crypto"
import { ConvexError } from "convex/values"
import {
    PROVIDER_DISCOVERY_TTL_MS,
    clearProviderDiscoveryCache,
    clearSessionCookieHeaders,
    createAuthHandlers,
    discoverProvider,
    hasSessionCookie,
    peekSessionBootstrapWithCookies,
} from "../src/server/auth.ts"
import { addressKey, createSlidingWindowRateLimiter } from "../src/server/rate-limit.ts"
import {
    applySecurityHeaders,
    buildContentSecurityPolicy,
    createCspNonce,
    mergeVaryHeader,
} from "../src/server/security-headers.ts"
import {
    authRoute,
    peekServerSessionWithCookies,
    readWebSettings,
    resetWebRuntimeCache,
    runtimeEnv,
    securityHeaderContext,
} from "../src/server/auth-runtime.ts"
import type { AuthDependencies } from "../src/server/auth.ts"

const origin = "http://localhost:3000"
const syntheticClientId = "100000000000000001"
const discoveryDocument = (apiPublic = "https://fluxer.com/api") => ({
    api_code_version: 1,
    endpoints: {
        api_public: apiPublic,
        gateway: "wss://gateway.fluxer.app",
        media: "https://fluxerusercontent.com",
        static_cdn: "https://fluxerstatic.com",
        webapp: "https://fluxer.com",
        invite: "https://fluxer.gg",
    },
    features: { presigned_attachment_uploads: true },
})
const session = {
    sessionToken: "synthetic-session-capability",
    clientToken: "synthetic-client-capability",
    user: { id: "1", name: "Test user" },
    mode: "single" as const,
    servers: [{ id: "2", name: "Test server", icon: null }],
    expiresAt: 400000,
}
function fixture(overrides: Partial<AuthDependencies> = {}) {
    const calls: Array<{ url: string; init?: RequestInit | undefined }> = []
    const admitted: string[] = []
    const deps: AuthDependencies = {
        config: {
            origin,
            clientId: syntheticClientId,
            clientSecret: "synthetic-client-secret",
            convexUrl: "https://synthetic.convex.cloud",
            sessionSecret: "synthetic-handshake-key-longer-than-thirty-two",
        },
        now: () => 100000,
        fetch: (async (url: string | URL | Request, init?: RequestInit) => {
            calls.push({ url: String(url), init })
            return String(url).endsWith("/.well-known/fluxer")
                ? Response.json(discoveryDocument())
                : Response.json({
                      access_token: "synthetic-provider-token",
                      token_type: "bearer",
                      scope: "identify guilds",
                  })
        }) as typeof fetch,
        admit: async (token) => {
            admitted.push(token)
            return session
        },
        refresh: async () => session,
        rotate: async () => null,
        logout: async () => null,
        ...overrides,
    }
    return { handlers: createAuthHandlers(deps), calls, admitted, config: deps.config, deps }
}
async function begin(f: ReturnType<typeof fixture>, suffix = "") {
    const response = await f.handlers.begin(new Request(`${origin}/auth/fluxer${suffix}`))
    const location = new URL(response.headers.get("location")!)
    const cookie = response.headers.getSetCookie()[0]!.split(";")[0]!
    return { response, location, cookie }
}
test("OAuth uses bound state, S256 PKCE and exact callback, and keeps provider credentials off returned session", async () => {
    const f = fixture(),
        started = await begin(f, "?returnTo=%2Fverify%3Ftoken%3D" + "a".repeat(32))
    assert.equal(started.location.searchParams.get("scope"), "identify guilds")
    assert.equal(started.location.origin + started.location.pathname, "https://fluxer.com/oauth2/authorize")
    assert.equal(started.location.searchParams.get("code_challenge_method"), "S256")
    assert.equal(started.location.searchParams.get("redirect_uri"), `${origin}/auth/fluxer/callback`)
    assert.match(started.response.headers.getSetCookie()[0]!, /HttpOnly; SameSite=Lax; Max-Age=600/)
    const response = await f.handlers.callback(
        new Request(
            `${origin}/auth/fluxer/callback?code=synthetic-code&state=${started.location.searchParams.get("state")}`,
            { headers: { cookie: started.cookie } },
        ),
    )
    assert.equal(response.headers.get("location"), `/verify?token=${"a".repeat(32)}`)
    assert.equal(f.calls.filter((call) => call.url.endsWith("/.well-known/fluxer")).length, 1)
    const tokenCall = f.calls.find((call) => call.url === "https://fluxer.com/api/v1/oauth2/token")
    assert.ok(tokenCall)
    const body = tokenCall.init!.body as URLSearchParams
    assert.equal(
        createHash("sha256").update(body.get("code_verifier")!).digest("base64url"),
        started.location.searchParams.get("code_challenge"),
    )
    // Handshake cookie is AES-256-GCM encrypted so verifier and returnTo are never readable in plaintext
    const rawCookieValue = started.cookie.slice("neonflux_oauth=".length)
    assert.equal(rawCookieValue.includes("."), false)
    assert.equal(Buffer.from(rawCookieValue, "base64url").toString("utf8").includes("/verify?token="), false)
    assert.equal(Buffer.from(rawCookieValue, "base64url").toString("utf8").includes(body.get("code_verifier")!), false)
    assert.deepEqual(f.admitted, ["synthetic-provider-token"])
    assert.equal(
        response.headers.getSetCookie().some((cookie) => cookie.includes("synthetic-provider-token")),
        false,
    )
    const exposed = await f.handlers.session(
        new Request(`${origin}/api/session`, {
            method: "POST",
            headers: {
                origin,
                "sec-fetch-site": "same-origin",
                cookie: "neonflux_session=synthetic-session-capability",
            },
        }),
    )
    assert.equal(exposed.status, 200)
    assert.equal(exposed.headers.get("cache-control"), "private, no-store")
    assert.equal(exposed.headers.get("x-frame-options"), "DENY")
    assert.equal(exposed.headers.get("x-content-type-options"), "nosniff")
    assert.equal(exposed.headers.get("referrer-policy"), "no-referrer")
    assert.equal(exposed.headers.get("permissions-policy"), "camera=(), microphone=(), geolocation=()")
    assert.equal(exposed.headers.get("strict-transport-security"), null)
    const data = await exposed.json()
    assert.equal(data.sessionToken, session.clientToken)
    assert.equal(data.leaseRemainingMs, 300000)
    assert.notEqual(data.sessionToken, session.sessionToken)
    assert.equal(JSON.stringify(data).includes("synthetic-provider-token"), false)
    assert.equal(JSON.stringify(data).includes("synthetic-client-secret"), false)
})
test("Wrong state, tampered or expired handshake never exchanges a code", async () => {
    for (const kind of ["state", "tampered", "expired"]) {
        const f = fixture(),
            started = await begin(f)
        const target = kind === "expired" ? fixture({ now: () => 800001 }) : f
        const response = await target.handlers.callback(
            new Request(
                `${origin}/auth/fluxer/callback?code=synthetic-code&state=${kind === "state" ? "wrong" : started.location.searchParams.get("state")}`,
                { headers: { cookie: started.cookie + (kind === "tampered" ? "tampered" : "") } },
            ),
        )
        assert.equal(response.headers.get("location"), "/?authError=state")
        assert.equal(target.calls.filter((call) => call.url.endsWith("/oauth2/token")).length, 0)
    }
})
test("Signing in again returns to a dashboard path link, normalizes legacy query links, and rejects unsafe paths", async () => {
    for (const [returnTo, expected] of [
        ["/servers/12", "/servers/12"],
        ["/servers/12/rolepicker", "/servers/12/rolepicker"],
        ["/servers/12/overview", "/servers/12"],
        ["/logs", "/logs"],
        ["/?server=12&section=rolepicker", "/servers/12/rolepicker"],
        ["/?server=12", "/servers/12"],
        ["/?section=logs", "/logs"],
        ["/servers/12/moderation#form-new-filter", "/servers/12/moderation#form-new-filter"],
        ["/servers/12/moderation#https://outside.invalid", "/servers/12/moderation"],
        ["/servers/12/unknown", "/"],
        ["/auth/fluxer", "/"],
        ["/servers/12/logs?next=https://outside.invalid", "/"],
        ["/?server=12&section=logs&next=https://outside.invalid", "/"],
        ["//outside.invalid/servers/12", "/"],
    ] as const) {
        const f = fixture(),
            started = await begin(f, `?returnTo=${encodeURIComponent(returnTo)}`)
        const response = await f.handlers.callback(
            new Request(`${origin}/auth/fluxer/callback?code=x&state=${started.location.searchParams.get("state")}`, {
                headers: { cookie: started.cookie },
            }),
        )
        assert.equal(response.headers.get("location"), expected)
    }
})
test("A client secret of another application than the deployment owns gets its own sign-in diagnostic", async (t) => {
    t.mock.method(console, "error", () => {})
    const tokenRefused = (answer: Response) =>
        (async (url: string | URL | Request) =>
            String(url).endsWith("/.well-known/fluxer")
                ? Response.json(discoveryDocument())
                : answer.clone()) as typeof fetch
    const mismatch = async () => {
        throw new ConvexError({
            status: 403,
            error: "Sign-in token belongs to another Fluxer application",
            code: "OAUTH_CLIENT_MISMATCH",
        })
    }
    for (const [overrides, expected] of [
        [{ fetch: tokenRefused(Response.json({ error: "invalid_client" }, { status: 401 })) }, "configuration"],
        [{ fetch: tokenRefused(Response.json({ error: "invalid_client" }, { status: 400 })) }, "configuration"],
        [{ admit: mismatch }, "configuration"],
        [{ fetch: tokenRefused(Response.json({ error: "invalid_grant" }, { status: 400 })) }, "unavailable"],
    ] as const) {
        const f = fixture(overrides),
            started = await begin(f)
        const response = await f.handlers.callback(
            new Request(`${origin}/auth/fluxer/callback?code=x&state=${started.location.searchParams.get("state")}`, {
                headers: { cookie: started.cookie },
            }),
        )
        assert.equal(response.headers.get("location"), `/?authError=${expected}`)
    }
})
test("The web environment keeps its own settings and names problems without values", () => {
    const valid = {
        CONVEX_URL: "https://synthetic.convex.cloud",
        FLUXER_CLIENT_SECRET: "synthetic-private-secret",
        WEB_SESSION_SECRET: "x".repeat(32),
    }
    assert.deepEqual(readWebSettings(valid), {
        settings: {
            convexUrl: valid.CONVEX_URL,
            clientSecret: valid.FLUXER_CLIENT_SECRET,
            sessionSecret: valid.WEB_SESSION_SECRET,
            turnstileSiteKey: "",
            trustProxy: false,
        },
        problems: [],
    })
    assert.equal(readWebSettings({ ...valid, TRUST_PROXY: "cloudflare" }).settings?.trustProxy, "cloudflare")
    assert.equal(readWebSettings({ ...valid, TRUST_PROXY: "forwarded" }).settings?.trustProxy, "forwarded")
    assert.equal(readWebSettings({ ...valid, TRUST_PROXY: "invalid" }).settings?.trustProxy, false)
    assert.equal(readWebSettings(valid, { workersRuntime: true }).settings?.trustProxy, "cloudflare")
    assert.equal(
        readWebSettings({ ...valid, TRUST_PROXY: "false" }, { workersRuntime: true }).settings?.trustProxy,
        false,
    )
    const broken = readWebSettings({ CONVEX_URL: "not a URL", WEB_SESSION_SECRET: "synthetic-private-short" })
    assert.equal(broken.settings, undefined)
    assert.deepEqual(
        broken.problems.map((problem) => /Set (\w+)/.exec(problem)![1]),
        ["CONVEX_URL", "FLUXER_CLIENT_SECRET", "WEB_SESSION_SECRET"],
    )
    assert.equal(JSON.stringify(broken).includes("synthetic-private"), false)
})
test("External return URLs are discarded and provider failure stays private", async () => {
    const f = fixture(),
        started = await begin(f, "?returnTo=https://outside.invalid")
    const success = await f.handlers.callback(
        new Request(`${origin}/auth/fluxer/callback?code=x&state=${started.location.searchParams.get("state")}`, {
            headers: { cookie: started.cookie },
        }),
    )
    assert.equal(success.headers.get("location"), "/")
    const failed = fixture({
        fetch: async () => {
            throw new Error("synthetic-private-error")
        },
    })
    const response = await failed.handlers.callback(
        new Request(`${origin}/auth/fluxer/callback?code=x&state=${started.location.searchParams.get("state")}`, {
            headers: { cookie: started.cookie },
        }),
    )
    assert.equal(response.headers.get("location"), "/?authError=unavailable")
    assert.equal((await response.text()).includes("synthetic-private-error"), false)
    assert.equal(failed.admitted.length, 0)
})
test("Cross-origin session access and sign-out cannot expose or revoke a capability", async () => {
    let revoked = false
    const f = fixture({
        logout: async () => {
            revoked = true
        },
    })
    for (const method of ["session", "logout"] as const) {
        const response = await f.handlers[method](
            new Request(`${origin}/api/session`, {
                method: "POST",
                headers: { origin: "https://outside.invalid", cookie: "neonflux_session=synthetic-session-capability" },
            }),
        )
        assert.equal(response.status, 403)
    }
    assert.equal(revoked, false)
})
test("Transient refresh preserves the cookie, expired authorization clears it, failed sign-out keeps recoverable state", async () => {
    const request = new Request(`${origin}/api/session`, {
        method: "POST",
        headers: { origin, cookie: "neonflux_session=synthetic-session-capability" },
    })
    const transient = await fixture({
        refresh: async () => {
            throw new Error("network")
        },
    }).handlers.session(request)
    assert.equal(transient.status, 503)
    assert.equal(transient.headers.has("set-cookie"), false)
    for (const status of [401, 403]) {
        const expired = await fixture({
            refresh: async () => {
                throw new ConvexError({ status, message: "Expired" })
            },
        }).handlers.session(request)
        assert.equal(expired.status, 401)
        assert.match(expired.headers.get("set-cookie")!, /Max-Age=0/)
    }
    const signOut = await fixture({
        logout: async () => {
            throw new Error("network")
        },
    }).handlers.logout(request)
    assert.equal(signOut.status, 503)
    assert.equal(signOut.headers.has("set-cookie"), false)
})
test("Official discovery accepts fluxer.com/api and allowed one-hop HTTPS redirects while rejecting untrusted destinations", async () => {
    const directCalls: string[] = []
    const directFetcher = (async (url: string | URL | Request) => {
        directCalls.push(String(url))
        return Response.json(discoveryDocument("https://fluxer.com/api/"))
    }) as typeof fetch
    assert.equal(await discoverProvider(directFetcher), "https://fluxer.com/api")
    assert.deepEqual(directCalls, ["https://fluxer.com/.well-known/fluxer"])
    const calls: string[] = []
    const fetcher = (async (url: string | URL | Request) => {
        calls.push(String(url))
        return calls.length === 1
            ? new Response(null, { status: 308, headers: { location: "https://api.fluxer.app/.well-known/fluxer" } })
            : Response.json(discoveryDocument("https://api.fluxer.app"))
    }) as typeof fetch
    assert.equal(await discoverProvider(fetcher), "https://api.fluxer.app")
    assert.equal(calls.length, 2)
    // Dot-segment URLs and untrusted endpoints are rejected before URL normalization
    for (const badApi of [
        "https://fluxer.com",
        "https://fluxer.com/other",
        "https://fluxer.com/api/v2",
        "https://fluxer.com/foo/../api",
        "https://fluxer.com/api/../other",
        "https://fluxer.com.evil.example/api",
        "https://api.fluxer.app/extra",
    ]) {
        await assert.rejects(discoverProvider(async () => Response.json(discoveryDocument(badApi))))
    }
    // Incomplete discovery documents missing required Fluxer endpoints are rejected
    await assert.rejects(
        discoverProvider(async () => Response.json({ endpoints: { api_public: "https://fluxer.com/api" } })),
    )
    await assert.rejects(
        discoverProvider(
            async () => new Response(null, { status: 308, headers: { location: "https://outside.invalid/discovery" } }),
        ),
    )
})
test("Multi-server sessions carry the bot invite with the derived permissions, and single-server sessions do not", async () => {
    const request = () =>
        new Request(`${origin}/api/session`, {
            method: "POST",
            headers: { origin, cookie: "neonflux_session=synthetic-session-capability" },
        })
    const multi = (await (
        await fixture({ refresh: async () => ({ ...session, mode: "multi" as const }) }).handlers.session(request())
    ).json()) as { inviteUrl?: string }
    const invite = new URL(multi.inviteUrl!)
    assert.equal(invite.origin + invite.pathname, "https://fluxer.com/oauth2/authorize")
    assert.deepEqual(
        [...invite.searchParams],
        [
            ["client_id", syntheticClientId],
            ["scope", "bot"],
            ["permissions", "9008694797888758"],
        ],
    )
    const single = (await (await fixture().handlers.session(request())).json()) as { inviteUrl?: string }
    assert.equal(single.inviteUrl, undefined)
})
// A sign-in whose token answers carry refresh tokens, with a clock the test moves and a record of every refresh request.
// Each fixture gets its own refresh token, because the process shares refresh outcomes between handlers
let fixtures = 0
function refreshFixture(
    options: {
        origin?: string
        rotate?: (sessionToken: string, accessToken: string) => Promise<unknown>
        refreshToken?: string
    } = {},
) {
    const clock = { now: 100000 },
        refreshToken = `${options.refreshToken ?? ""}synthetic-refresh-token-${++fixtures}`,
        refreshes: string[] = [],
        rotated: Array<[string, string]> = []
    let answer: (refreshToken: string) => Response = (refreshToken) =>
        Response.json({
            access_token: `synthetic-access-after-${refreshToken}`,
            token_type: "Bearer",
            scope: "identify guilds",
            refresh_token: `${refreshToken}-next`,
            expires_in: 604800,
        })
    const base = fixture()
    const f = fixture({
        ...(options.origin ? { config: { ...base.config, origin: options.origin } } : {}),
        now: () => clock.now,
        fetch: (async (url: string | URL | Request, init?: RequestInit) => {
            if (String(url).endsWith("/.well-known/fluxer")) return Response.json(discoveryDocument())
            const body = init!.body as URLSearchParams
            if (body.get("grant_type") === "refresh_token") {
                refreshes.push(body.get("refresh_token")!)
                return answer(body.get("refresh_token")!)
            }
            return Response.json({
                access_token: "synthetic-provider-token",
                token_type: "Bearer",
                scope: "identify guilds",
                refresh_token: refreshToken,
                expires_in: 604800,
            })
        }) as typeof fetch,
        rotate:
            options.rotate ??
            (async (sessionToken, accessToken) => {
                rotated.push([sessionToken, accessToken])
                return null
            }),
    })
    return {
        ...f,
        clock,
        refreshToken,
        refreshes,
        rotated,
        answer: (next: typeof answer) => {
            answer = next
        },
    }
}
const cookieNamed = (response: Response, name: string) =>
    response.headers.getSetCookie().find((cookie) => cookie.startsWith(`${name}=`))
async function signIn(f: ReturnType<typeof refreshFixture>) {
    const started = await begin(f)
    const response = await f.handlers.callback(
        new Request(`${origin}/auth/fluxer/callback?code=x&state=${started.location.searchParams.get("state")}`, {
            headers: { cookie: started.cookie },
        }),
    )
    return { response, refresh: cookieNamed(response, "neonflux_refresh")!.split(";")[0]! }
}
const sessionCall = (refresh: string, sessionToken = session.sessionToken) =>
    new Request(`${origin}/api/session`, {
        method: "POST",
        headers: { origin, cookie: `neonflux_session=${sessionToken}; ${refresh}` },
    })
test("Sign-in keeps the session for 90 days and the refresh token only in an encrypted session-refresh cookie", async () => {
    const f = refreshFixture(),
        { response, refresh } = await signIn(f)
    assert.match(cookieNamed(response, "neonflux_session")!, /Path=\/; HttpOnly; SameSite=Lax; Max-Age=7776000$/)
    assert.match(
        cookieNamed(response, "neonflux_refresh")!,
        /^neonflux_refresh=[\w-]+; Path=\/api\/session; HttpOnly; SameSite=Strict; Max-Age=7776000$/,
    )
    assert.equal(response.headers.getSetCookie().join().includes(f.refreshToken), false)
    // A week of access token left needs no refresh
    const fresh = await f.handlers.session(sessionCall(refresh))
    assert.equal(fresh.status, 200)
    assert.deepEqual([f.refreshes, cookieNamed(fresh, "neonflux_refresh")], [[], undefined])
    assert.equal(JSON.stringify(await fresh.json()).includes(f.refreshToken), false)
    // HTTPS origins use __Host- and __Secure- cookie prefixes, Secure flag, and Strict-Transport-Security
    const secure = refreshFixture({ origin: "https://dashboard.invalid" }),
        started = await secure.handlers.begin(new Request("https://dashboard.invalid/auth/fluxer"))
    const oauthCookie = cookieNamed(started, "__Host-neonflux_oauth")!
    assert.match(oauthCookie, /^__Host-neonflux_oauth=[\w-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=600; Secure$/)
    assert.equal(started.headers.get("strict-transport-security"), "max-age=31536000")
    const signedIn = await secure.handlers.callback(
        new Request(
            `https://dashboard.invalid/auth/fluxer/callback?code=x&state=${new URL(started.headers.get("location")!).searchParams.get("state")}`,
            { headers: { cookie: oauthCookie.split(";")[0]! } },
        ),
    )
    assert.match(
        cookieNamed(signedIn, "__Host-neonflux_session")!,
        /^__Host-neonflux_session=synthetic-session-capability; Path=\/; HttpOnly; SameSite=Lax; Max-Age=7776000; Secure$/,
    )
    assert.match(
        cookieNamed(signedIn, "__Secure-neonflux_refresh")!,
        /^__Secure-neonflux_refresh=[\w-]+; Path=\/api\/session; HttpOnly; SameSite=Strict; Max-Age=7776000; Secure$/,
    )
    const httpsSession = await secure.handlers.session(
        new Request("https://dashboard.invalid/api/session", {
            method: "POST",
            headers: {
                origin: "https://dashboard.invalid",
                "sec-fetch-site": "same-origin",
                cookie: [
                    cookieNamed(signedIn, "__Host-neonflux_session")!.split(";")[0]!,
                    cookieNamed(signedIn, "__Secure-neonflux_refresh")!.split(";")[0]!,
                ].join("; "),
            },
        }),
    )
    assert.equal(httpsSession.status, 200)
    assert.equal(httpsSession.headers.get("strict-transport-security"), "max-age=31536000")
})
test("A session call with under an hour of access left renews the token once, stores it and keeps the new refresh token", async () => {
    const f = refreshFixture(),
        { refresh } = await signIn(f)
    // Exactly an hour left still needs no refresh
    f.clock.now += 604800000 - 3600000
    await f.handlers.session(sessionCall(refresh))
    assert.deepEqual(f.refreshes, [])
    f.clock.now += 1
    const response = await f.handlers.session(sessionCall(refresh))
    assert.equal(response.status, 200)
    assert.deepEqual(f.refreshes, [f.refreshToken])
    assert.deepEqual(f.rotated, [[session.sessionToken, `synthetic-access-after-${f.refreshToken}`]])
    const renewed = cookieNamed(response, "neonflux_refresh")!
    assert.match(renewed, /Path=\/api\/session; HttpOnly; SameSite=Strict; Max-Age=7174799$/)
    assert.equal(cookieNamed(response, "neonflux_session"), undefined)
    // The new cookie carries the new refresh token and a week of access, so the next call needs no refresh
    f.clock.now += 3600000
    const next = await f.handlers.session(sessionCall(renewed.split(";")[0]!))
    assert.deepEqual([next.status, f.refreshes.length, cookieNamed(next, "neonflux_refresh")], [200, 1, undefined])
    f.clock.now += 604800000 - 3600000 * 2 + 1
    await f.handlers.session(sessionCall(renewed.split(";")[0]!))
    assert.deepEqual(f.refreshes, [f.refreshToken, `${f.refreshToken}-next`])
})
test("A refresh token of any length that fits the browser's cookie is kept, and one that does not fit ends with its access token", async () => {
    // Far past the old limit of 256 characters, and still within the 4096 bytes a browser keeps for one cookie
    const long = refreshFixture({ refreshToken: "a".repeat(2000) }),
        { refresh } = await signIn(long)
    assert.match(refresh, /^neonflux_refresh=[\w-]{2700,4079}$/)
    long.clock.now += 604800000
    const renewed = await long.handlers.session(sessionCall(refresh))
    assert.deepEqual(long.refreshes, [long.refreshToken])
    assert.match(
        cookieNamed(renewed, "neonflux_refresh")!,
        /^neonflux_refresh=[\w-]+; Path=\/api\/session;.*Max-Age=[1-9]/,
    )
    // A token whose encrypted cookie would pass that size gets no cookie at sign-in
    const huge = refreshFixture({ refreshToken: "b".repeat(3100) }),
        started = await begin(huge)
    const signedIn = await huge.handlers.callback(
        new Request(`${origin}/auth/fluxer/callback?code=x&state=${started.location.searchParams.get("state")}`, {
            headers: { cookie: started.cookie },
        }),
    )
    assert.ok(cookieNamed(signedIn, "neonflux_session"))
    assert.match(cookieNamed(signedIn, "neonflux_refresh")!, /^neonflux_refresh=; .*Max-Age=0$/)
    // Fluxer already replaced the old token when it rotates to one that does not fit, so the cookie is cleared, not kept
    const rotated = refreshFixture({ refreshToken: "c".repeat(100) }),
        first = await signIn(rotated)
    rotated.answer(() =>
        Response.json({
            access_token: "synthetic-access-rotated",
            token_type: "Bearer",
            scope: "identify guilds",
            refresh_token: "d".repeat(3100),
            expires_in: 604800,
        }),
    )
    rotated.clock.now += 604800000
    const cleared = await rotated.handlers.session(sessionCall(first.refresh))
    assert.match(cookieNamed(cleared, "neonflux_refresh")!, /^neonflux_refresh=; Path=\/api\/session;.*Max-Age=0$/)
})
test("Concurrent session calls with the same cookie send one refresh and both get the new cookie", async () => {
    const f = refreshFixture(),
        { refresh } = await signIn(f)
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const answered: string[] = []
    f.answer((refreshToken) => {
        answered.push(refreshToken)
        return Response.json({
            access_token: "synthetic-access-shared",
            token_type: "Bearer",
            scope: "identify guilds",
            refresh_token: "synthetic-refresh-shared",
            expires_in: 604800,
        })
    })
    const rotate = f.rotated
    f.clock.now += 604800000
    // The first call holds its rotation until the second call has started
    const handlers = createAuthHandlers({
        ...f.deps,
        rotate: async (sessionToken, accessToken) => {
            await gate
            rotate.push([sessionToken, accessToken])
            return null
        },
    })
    const first = handlers.session(sessionCall(refresh)),
        second = handlers.session(sessionCall(refresh))
    release()
    const responses = await Promise.all([first, second])
    assert.deepEqual(answered, [f.refreshToken])
    assert.equal(rotate.length, 1)
    for (const response of responses) {
        assert.equal(response.status, 200)
        assert.ok(cookieNamed(response, "neonflux_refresh")!.length > 40)
    }
    // A call that still carries the old cookie shortly after shares the same outcome instead of spending the old token again
    f.clock.now += 30000
    const late = await handlers.session(sessionCall(refresh))
    assert.deepEqual([late.status, answered.length], [200, 1])
    assert.ok(cookieNamed(late, "neonflux_refresh")!.length > 40)
})
test("A refused refresh token or a gateway failure clears only the refresh cookie, and other failures keep it", async () => {
    const f = refreshFixture(),
        { refresh } = await signIn(f)
    f.clock.now += 604800000
    f.answer(() => Response.json({ error: "temporarily_unavailable" }, { status: 503 }))
    const transient = await f.handlers.session(sessionCall(refresh))
    assert.deepEqual([transient.status, transient.headers.getSetCookie()], [200, []])
    // A later attempt with the same cookie asks Fluxer again once the shared outcome is a minute old
    f.clock.now += 60001
    f.answer(() => Response.json({ error: "invalid_grant" }, { status: 400 }))
    const refused = await f.handlers.session(sessionCall(refresh))
    assert.equal(refused.status, 200)
    assert.equal(f.refreshes.length, 2)
    assert.match(cookieNamed(refused, "neonflux_refresh")!, /^neonflux_refresh=; Path=\/api\/session;.*Max-Age=0$/)
    assert.equal(cookieNamed(refused, "neonflux_session"), undefined)
    assert.deepEqual(f.rotated, [])
    // A gateway error or timeout may hide a token Fluxer already replaced, so it clears the cookie like a lost answer
    for (const status of [502, 504]) {
        const g = refreshFixture(),
            signed = await signIn(g)
        g.clock.now += 604800000
        g.answer(() => new Response("Bad gateway", { status }))
        const gateway = await g.handlers.session(sessionCall(signed.refresh))
        assert.equal(gateway.status, 200)
        assert.match(cookieNamed(gateway, "neonflux_refresh")!, /^neonflux_refresh=; Path=\/api\/session;.*Max-Age=0$/)
    }
})
test("A failed rotation keeps the new refresh token and renews again on the next call", async () => {
    let failures = 1
    const rotated: string[] = []
    const f = refreshFixture({
            rotate: async (_sessionToken, accessToken) => {
                if (failures-- > 0) throw new Error("network")
                rotated.push(accessToken)
                return null
            },
        }),
        { refresh } = await signIn(f)
    f.clock.now += 604800000 - 60000
    const failed = await f.handlers.session(sessionCall(refresh))
    assert.equal(failed.status, 200)
    const kept = cookieNamed(failed, "neonflux_refresh")!.split(";")[0]!
    f.clock.now += 1000
    await f.handlers.session(sessionCall(kept))
    assert.deepEqual(f.refreshes, [f.refreshToken, `${f.refreshToken}-next`])
    assert.deepEqual(rotated, [`synthetic-access-after-${f.refreshToken}-next`])
    // A session the backend ended clears the refresh cookie too
    const ended = refreshFixture({
            rotate: async () => {
                throw new ConvexError({ status: 401, error: "Sign in again" })
            },
        }),
        signedIn = await signIn(ended)
    ended.clock.now += 604800000
    const response = await ended.handlers.session(sessionCall(signedIn.refresh))
    assert.match(cookieNamed(response, "neonflux_refresh")!, /Max-Age=0$/)
})
test("A refresh cookie of another session or a tampered one is ignored", async () => {
    const f = refreshFixture(),
        { refresh } = await signIn(f)
    f.clock.now += 604800000
    const foreign = await f.handlers.session(sessionCall(refresh, "synthetic-other-session"))
    assert.deepEqual([foreign.status, f.refreshes, foreign.headers.getSetCookie()], [200, [], []])
    const value = refresh.slice("neonflux_refresh=".length),
        tampered = `neonflux_refresh=${value.slice(0, -2)}${value.endsWith("AA") ? "BB" : "AA"}`
    const altered = await f.handlers.session(sessionCall(tampered))
    assert.deepEqual([altered.status, f.refreshes], [200, []])
    // Another web server secret cannot read it either
    const other = createAuthHandlers({
        ...f.deps,
        config: { ...f.config, sessionSecret: "synthetic-other-key-longer-than-thirty-two" },
    })
    await other.session(sessionCall(refresh))
    assert.deepEqual(f.refreshes, [])
})
test("Sign-out and an ended session clear both cookies, and a sign-in without a refresh token stores none", async () => {
    const f = refreshFixture(),
        { refresh } = await signIn(f)
    const signOut = await f.handlers.logout(sessionCall(refresh))
    assert.match(cookieNamed(signOut, "neonflux_session")!, /Max-Age=0/)
    assert.match(cookieNamed(signOut, "neonflux_refresh")!, /^neonflux_refresh=; Path=\/api\/session;.*Max-Age=0$/)
    const ended = await fixture({
        refresh: async () => {
            throw new ConvexError({ status: 401, message: "Expired" })
        },
    }).handlers.session(sessionCall(refresh))
    assert.equal(ended.status, 401)
    assert.match(cookieNamed(ended, "neonflux_session")!, /Max-Age=0/)
    assert.match(cookieNamed(ended, "neonflux_refresh")!, /Max-Age=0/)
    const plain = fixture(),
        started = await begin(plain)
    const response = await plain.handlers.callback(
        new Request(`${origin}/auth/fluxer/callback?code=x&state=${started.location.searchParams.get("state")}`, {
            headers: { cookie: started.cookie },
        }),
    )
    assert.match(cookieNamed(response, "neonflux_refresh")!, /^neonflux_refresh=; .*Max-Age=0$/)
})
test("A refresh whose answer is lost is never sent again, and one that never left is tried again", async () => {
    for (const lost of [
        () => {
            throw new TypeError("fetch failed")
        },
        () => new Response("{", { status: 200, headers: { "content-type": "application/json" } }),
        () => Response.json({ token_type: "Bearer" }),
    ]) {
        const f = refreshFixture(),
            { refresh } = await signIn(f)
        f.clock.now += 604800000 - 60000
        f.answer(lost)
        const first = await f.handlers.session(sessionCall(refresh))
        assert.equal(first.status, 200)
        assert.match(cookieNamed(first, "neonflux_refresh")!, /^neonflux_refresh=; Path=\/api\/session;.*Max-Age=0$/)
        // The browser keeps what the answer set, so a call after the shared minute does not post the same refresh token
        // again
        const set = cookieNamed(first, "neonflux_refresh")?.split(";")[0]
        f.clock.now += 120000
        await f.handlers.session(sessionCall(set === undefined ? refresh : set))
        assert.deepEqual([f.refreshes, f.rotated], [[f.refreshToken], []])
    }
    // Provider discovery fails before the token request, so the refresh token is unspent and kept
    let discovery = false
    const f = refreshFixture(),
        { refresh } = await signIn(f)
    const handlers = createAuthHandlers({
        ...f.deps,
        fetch: (async (url: string | URL | Request, init?: RequestInit) => {
            if (!discovery && String(url).endsWith("/.well-known/fluxer")) throw new TypeError("fetch failed")
            return f.deps.fetch(url, init)
        }) as typeof fetch,
    })
    f.clock.now += 604800000 - 60000
    const unsent = await handlers.session(sessionCall(refresh))
    assert.deepEqual([unsent.status, unsent.headers.getSetCookie(), f.refreshes], [200, [], []])
    discovery = true
    f.clock.now += 60001
    await handlers.session(sessionCall(refresh))
    assert.deepEqual(f.refreshes, [f.refreshToken])
})
test("Sign-out revokes the session's refresh token after ending the session, and still signs out when that fails", async () => {
    const revoked: Array<{ url: string; body: string; authorization: string | null }> = []
    let refuse = false
    const f = refreshFixture(),
        { refresh } = await signIn(f)
    const order: string[] = []
    const handlers = createAuthHandlers({
        ...f.deps,
        logout: async () => {
            order.push("logout")
            return null
        },
        fetch: (async (url: string | URL | Request, init?: RequestInit) => {
            if (String(url).endsWith("/revoke")) {
                order.push("revoke")
                revoked.push({
                    url: String(url),
                    body: String(init!.body),
                    authorization: new Headers(init!.headers).get("authorization"),
                })
                if (refuse) throw new TypeError("fetch failed")
                return new Response(null, { status: 200 })
            }
            return f.deps.fetch(url, init)
        }) as typeof fetch,
    })
    const signOut = await handlers.logout(sessionCall(refresh))
    assert.equal(signOut.status, 200)
    assert.deepEqual(order, ["logout", "revoke"])
    assert.deepEqual(revoked, [
        {
            url: "https://fluxer.com/api/v1/oauth2/token/revoke",
            body: `token=${f.refreshToken}&token_type_hint=refresh_token`,
            authorization: `Basic ${Buffer.from(`${syntheticClientId}:synthetic-client-secret`).toString("base64")}`,
        },
    ])
    refuse = true
    const failed = await handlers.logout(sessionCall(refresh))
    assert.equal(failed.status, 200)
    assert.match(cookieNamed(failed, "neonflux_refresh")!, /Max-Age=0$/)
    // A refresh cookie of another session is not revoked
    await handlers.logout(sessionCall(refresh, "synthetic-other-session"))
    assert.equal(revoked.length, 2)
})

test("Behind a TLS proxy the request URL reads http, and sign-in still works on the origin's host alone", async () => {
    const httpsOrigin = "https://dashboard.example.test"
    const f = fixture()
    const handlers = createAuthHandlers({ ...f.deps, config: { ...f.config, origin: httpsOrigin } })
    const started = await handlers.begin(new Request("http://dashboard.example.test/auth/fluxer"))
    assert.equal(started.status, 303)
    assert.equal(
        new URL(started.headers.get("location")!).searchParams.get("redirect_uri"),
        `${httpsOrigin}/auth/fluxer/callback`,
    )
    // Another host continues on the dashboard's own address, and a browser request whose Origin header is not the website's HTTPS origin
    // is refused
    const elsewhere = await handlers.begin(new Request("http://other.example.test/auth/fluxer?returnTo=/logs"))
    assert.equal(elsewhere.status, 303)
    assert.equal(elsewhere.headers.get("location"), `${httpsOrigin}/logs?authError=address`)
    const session = (headers: Record<string, string>) =>
        handlers.session(new Request("http://dashboard.example.test/api/session", { headers }))
    assert.equal((await session({ origin: "http://dashboard.example.test" })).status, 403)
    assert.equal((await session({ origin: "https://other.example.test" })).status, 403)
    assert.equal((await session({ origin: httpsOrigin })).status, 401)
})

test("Sec-Fetch-Site rejects cross-site, same-site and none values on state-changing API requests", async () => {
    let revoked = false
    const f = fixture({
        logout: async () => {
            revoked = true
        },
    })
    for (const fetchSite of ["cross-site", "same-site", "none", ""]) {
        for (const method of ["session", "logout"] as const) {
            const response = await f.handlers[method](
                new Request(`${origin}/api/session`, {
                    method: method === "logout" ? "DELETE" : "POST",
                    headers: {
                        origin,
                        "sec-fetch-site": fetchSite,
                        cookie: "neonflux_session=synthetic-session-capability",
                    },
                }),
            )
            assert.equal(response.status, 403)
        }
    }
    assert.equal(revoked, false)
    const allowed = await f.handlers.session(
        new Request(`${origin}/api/session`, {
            method: "POST",
            headers: {
                origin,
                "sec-fetch-site": "same-origin",
                cookie: "neonflux_session=synthetic-session-capability",
            },
        }),
    )
    assert.equal(allowed.status, 200)
})

test("HKDF domain separation prevents decrypting a handshake cookie as a refresh cookie", async () => {
    const f = refreshFixture()
    const started = await begin(f)
    const handshakeValue = started.cookie.slice("neonflux_oauth=".length)
    f.clock.now += 604800000
    const response = await f.handlers.session(sessionCall(`neonflux_refresh=${handshakeValue}`))
    assert.equal(response.status, 200)
    assert.deepEqual(f.refreshes, [])
})

test("Sliding-window rate limiter enforces trusted proxy IP limits, ignores spoofed headers, returns 429 with Retry-After, and stays bounded", async () => {
    let now = 1000
    const authLimiter = createSlidingWindowRateLimiter({ limit: 2, windowMs: 10_000, maxEntries: 3 })
    const apiLimiter = createSlidingWindowRateLimiter({ limit: 2, windowMs: 10_000, maxEntries: 3 })
    const f = fixture({
        config: {
            origin,
            clientId: syntheticClientId,
            clientSecret: "synthetic-client-secret",
            convexUrl: "https://synthetic.convex.cloud",
            sessionSecret: "synthetic-handshake-key-longer-than-thirty-two",
            trustProxy: "cloudflare",
        },
        now: () => now,
        rateLimiters: { auth: authLimiter, api: apiLimiter },
    })
    const authReq = () =>
        new Request(`${origin}/auth/fluxer?returnTo=/logs`, { headers: { "cf-connecting-ip": "198.51.100.10" } })
    const refused = async (response: Promise<Response>, page = "/?authError=busy") =>
        (await response).headers.get("location") === page
    assert.equal(await refused(f.handlers.begin(authReq()), "/logs?authError=busy"), false)
    now += 1000
    assert.equal(await refused(f.handlers.begin(authReq()), "/logs?authError=busy"), false)
    now += 1000
    // Someone who clicked Sign in gets a page that says why it does not go on
    assert.ok(await refused(f.handlers.begin(authReq()), "/logs?authError=busy"))
    assert.ok(await refused(f.handlers.callback(authReq())))
    // Different IP is unaffected, and exceeding maxEntries evicts cleanly without throwing
    for (const ip of ["198.51.100.11", "198.51.100.12", "198.51.100.13"]) {
        const res = f.handlers.begin(new Request(`${origin}/auth/fluxer`, { headers: { "cf-connecting-ip": ip } }))
        assert.equal(await refused(res), false)
    }
    // Original window expires and requests succeed again
    now += 11_000
    assert.equal(await refused(f.handlers.begin(authReq()), "/logs?authError=busy"), false)
    // API session rate limiter returns 429 + Retry-After per session/IP
    const apiReq = (ip = "198.51.100.20") =>
        new Request(`${origin}/api/session`, {
            method: "POST",
            headers: {
                origin,
                "cf-connecting-ip": ip,
                cookie: "neonflux_session=synthetic-session-capability",
            },
        })
    assert.equal((await f.handlers.session(apiReq())).status, 200)
    assert.equal((await f.handlers.session(apiReq())).status, 200)
    const apiBlocked = await f.handlers.session(apiReq("198.51.100.21"))
    assert.equal(apiBlocked.status, 429)
    assert.ok(Number(apiBlocked.headers.get("retry-after")) >= 1)
    // Without trustProxy, spoofed proxy headers are ignored and anonymous users do not share a single global bucket
    const untrusted = fixture({
        now: () => now,
        rateLimiters: {
            auth: createSlidingWindowRateLimiter({ limit: 2, windowMs: 10_000 }),
            api: createSlidingWindowRateLimiter({ limit: 2, windowMs: 10_000 }),
        },
    })
    for (let attempt = 0; attempt < 4; attempt++) {
        const res = untrusted.handlers.begin(
            new Request(`${origin}/auth/fluxer`, { headers: { "cf-connecting-ip": "198.51.100.55" } }),
        )
        assert.equal(await refused(res), false)
    }
    // Authenticated session rate limit still enforces even when proxy headers are spoofed
    const untrustedSession = (ip: string) =>
        new Request(`${origin}/api/session`, {
            method: "POST",
            headers: {
                origin,
                "x-forwarded-for": ip,
                cookie: "neonflux_session=synthetic-session-capability",
            },
        })
    assert.equal((await untrusted.handlers.session(untrustedSession("198.51.100.1"))).status, 200)
    assert.equal((await untrusted.handlers.session(untrustedSession("198.51.100.2"))).status, 200)
    assert.equal((await untrusted.handlers.session(untrustedSession("198.51.100.3"))).status, 429)
    // Forwarded proxy mode uses rightmost X-Forwarded-For and ignores spoofed X-Real-IP
    const forwarded = fixture({
        config: {
            origin,
            clientId: syntheticClientId,
            clientSecret: "synthetic-client-secret",
            convexUrl: "https://synthetic.convex.cloud",
            sessionSecret: "synthetic-handshake-key-longer-than-thirty-two",
            trustProxy: "forwarded",
        },
        now: () => now,
        rateLimiters: {
            auth: createSlidingWindowRateLimiter({ limit: 2, windowMs: 10_000 }),
            api: createSlidingWindowRateLimiter({ limit: 2, windowMs: 10_000 }),
        },
    })
    const fwdReq = (realIp: string, xff: string) =>
        new Request(`${origin}/auth/fluxer`, { headers: { "x-real-ip": realIp, "x-forwarded-for": xff } })
    assert.equal(await refused(forwarded.handlers.begin(fwdReq("203.0.113.1", "10.0.0.1, 198.51.100.77"))), false)
    assert.equal(await refused(forwarded.handlers.begin(fwdReq("203.0.113.2", "10.0.0.2, 198.51.100.77"))), false)
    assert.ok(await refused(forwarded.handlers.begin(fwdReq("203.0.113.3", "10.0.0.3, 198.51.100.77"))))
})

test("A limit counts the whole network of an IPv6 connection as one address, and an IPv4 address written as IPv6 as itself", () => {
    const home = addressKey("2001:db8:12:34::1")
    for (const other of ["2001:db8:12:34:ffff:1:2:3", "2001:0DB8:0012:0034::", "[2001:db8:12:34::9]:4431"])
        assert.equal(addressKey(other), home)
    assert.notEqual(addressKey("2001:db8:12:35::1"), home)
    assert.notEqual(addressKey("::1"), home)
    for (const written of ["198.51.100.7", "::ffff:198.51.100.7", "0:0:0:0:0:ffff:c633:6407"])
        assert.equal(addressKey(written), "198.51.100.7")
    // What is no address stays a key of its own
    for (const other of ["not-an-address", "1::2::3", "2001:db8:12:34", ":".repeat(300)])
        assert.equal(addressKey(other), other.slice(0, 128))
})

test("Two tabs that sign in at the same time both finish and get back to where they started", async (t) => {
    t.mock.method(console, "error", () => {})
    const f = fixture(),
        jar = new Map<string, string>(),
        keep = (response: Response) => {
            for (const value of response.headers.getSetCookie()) {
                const [name = "", content = ""] = value.split(";")[0]!.split(/=(.*)/s)
                if (content) jar.set(name, content)
                else jar.delete(name)
            }
            return response
        },
        request = (path: string) =>
            new Request(origin + path, {
                headers: { cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; ") },
            }),
        start = async (returnTo: string) => {
            const response = keep(
                await f.handlers.begin(request(`/auth/fluxer?returnTo=${encodeURIComponent(returnTo)}`)),
            )
            return new URL(response.headers.get("location")!).searchParams.get("state")
        },
        finish = async (state: string | null) =>
            keep(await f.handlers.callback(request(`/auth/fluxer/callback?code=x&state=${state}`))).headers.get(
                "location",
            )
    const verify = `/verify?token=${"c".repeat(32)}`,
        first = await start(verify),
        second = await start("/servers/12/logs")
    // A link of another browser ends nothing here
    assert.equal(await finish("unknown"), "/?authError=state")
    assert.equal(await finish(first), verify)
    assert.equal(await finish(second), "/servers/12/logs")
    assert.equal(jar.has("neonflux_oauth"), false)
    // Each one works once, and the cookie holds only the last few
    assert.equal(await finish(second), "/?authError=state")
    const states: (string | null)[] = []
    for (let index = 0; index < 6; index++) states.push(await start("/logs"))
    assert.equal(await finish(states[0]!), "/?authError=state")
    assert.equal(await finish(states[5]!), "/logs")
})

test("A sign-in that cannot start leads back to the page with the reason, and tells an outage from a missing setting", async (t) => {
    t.mock.method(console, "error", () => {})
    const settings = {
            CONVEX_URL: "https://synthetic.convex.cloud",
            FLUXER_CLIENT_SECRET: "synthetic-client-secret",
            WEB_SESSION_SECRET: "synthetic-session-secret-longer-than-thirty-two",
        },
        before = Object.keys(settings).map((name) => [name, process.env[name]] as const)
    t.after(() => {
        for (const [name, value] of before)
            if (value === undefined) delete process.env[name]
            else process.env[name] = value
        resetWebRuntimeCache()
    })
    const answers = async () => {
        resetWebRuntimeCache()
        const begin = await authRoute("begin", new Request(`${origin}/auth/fluxer?returnTo=/servers/12/logs`)),
            check = await authRoute("session", new Request(`${origin}/api/session`, { method: "POST" }))
        assert.equal(check.status, 503)
        return begin.headers.get("location")
    }
    for (const name of Object.keys(settings)) delete process.env[name]
    assert.equal(await answers(), "/servers/12/logs?authError=configuration")
    Object.assign(process.env, settings)
    t.mock.method(globalThis, "fetch", async () => {
        throw new TypeError("fetch failed")
    })
    assert.equal(await answers(), "/servers/12/logs?authError=unavailable")
})

test("Provider discovery caches for 15 minutes, deduplicates in-flight requests, and does not cache errors", async () => {
    clearProviderDiscoveryCache()
    let now = 10_000
    let calls = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
        release = resolve
    })
    const fetcher = (async () => {
        calls++
        if (calls === 1) await gate
        return Response.json(discoveryDocument())
    }) as typeof fetch
    const first = discoverProvider(fetcher, () => now)
    const second = discoverProvider(fetcher, () => now)
    release()
    assert.deepEqual(await Promise.all([first, second]), ["https://fluxer.com/api", "https://fluxer.com/api"])
    assert.equal(calls, 1)
    now += PROVIDER_DISCOVERY_TTL_MS - 1
    assert.equal(await discoverProvider(fetcher, () => now), "https://fluxer.com/api")
    assert.equal(calls, 1)
    now += 1
    assert.equal(await discoverProvider(fetcher, () => now), "https://fluxer.com/api")
    assert.equal(calls, 2)
    // Transient failure is not cached
    let fail = true
    let flakyCalls = 0
    const flaky = (async () => {
        flakyCalls++
        if (fail) return new Response("unavailable", { status: 503 })
        return Response.json(discoveryDocument())
    }) as typeof fetch
    await assert.rejects(discoverProvider(flaky, () => now))
    fail = false
    assert.equal(await discoverProvider(flaky, () => now), "https://fluxer.com/api")
    assert.equal(flakyCalls, 2)
})

test("runtimeEnv and securityHeaderContext pick up rotated Cloudflare Workers bindings immediately", () => {
    resetWebRuntimeCache()
    const holder = globalThis as { __env__?: unknown }
    const previous = holder.__env__
    holder.__env__ = {
        CONVEX_URL: "https://cf-worker-a.convex.cloud",
        NEONFLUX_WEBSITE_URL: "https://dash-a.example.com",
        FLUXER_CLIENT_SECRET: "cf-secret-a",
        WEB_SESSION_SECRET: "a".repeat(32),
        TRUST_PROXY: "cloudflare",
        ASSETS: { fetch: () => new Response() },
    }
    try {
        const envA = runtimeEnv()
        assert.equal(envA.CONVEX_URL, "https://cf-worker-a.convex.cloud")
        assert.equal(envA.ASSETS, undefined)
        const parsedA = readWebSettings(envA)
        assert.deepEqual(parsedA.problems, [])
        assert.equal(parsedA.settings?.trustProxy, "cloudflare")
        assert.deepEqual(securityHeaderContext(), {
            convexUrl: "https://cf-worker-a.convex.cloud",
            websiteUrl: "https://dash-a.example.com",
            trustProxy: "cloudflare",
        })
        // Rotating bindings on a warm isolate takes effect on the very next read
        holder.__env__ = {
            CONVEX_URL: "https://cf-worker-b.convex.cloud",
            NEONFLUX_WEBSITE_URL: "https://dash-b.example.com",
            FLUXER_CLIENT_SECRET: "cf-secret-b",
            WEB_SESSION_SECRET: "b".repeat(32),
            TRUST_PROXY: "forwarded",
        }
        const parsedB = readWebSettings(runtimeEnv())
        assert.deepEqual(parsedB.problems, [])
        assert.equal(parsedB.settings?.convexUrl, "https://cf-worker-b.convex.cloud")
        assert.equal(parsedB.settings?.sessionSecret, "b".repeat(32))
        assert.equal(parsedB.settings?.trustProxy, "forwarded")
        assert.deepEqual(securityHeaderContext(), {
            convexUrl: "https://cf-worker-b.convex.cloud",
            websiteUrl: "https://dash-b.example.com",
            trustProxy: "forwarded",
        })
    } finally {
        if (previous === undefined) delete holder.__env__
        else holder.__env__ = previous
        resetWebRuntimeCache()
    }
})

test("Cloudflare Workers mode avoids cross-request in-flight discovery Promises while caching resolved endpoints", async () => {
    clearProviderDiscoveryCache()
    const holder = globalThis as { __env__?: unknown }
    const previous = holder.__env__
    holder.__env__ = {}
    try {
        let now = 20_000
        let calls = 0
        let release!: () => void
        const gate = new Promise<void>((resolve) => {
            release = resolve
        })
        const fetcher = (async () => {
            calls++
            if (calls <= 2) await gate
            return Response.json(discoveryDocument())
        }) as typeof fetch
        const first = discoverProvider(fetcher, () => now)
        const second = discoverProvider(fetcher, () => now)
        release()
        assert.deepEqual(await Promise.all([first, second]), ["https://fluxer.com/api", "https://fluxer.com/api"])
        assert.equal(calls, 2)
        // Resolved plain string is still cached for subsequent requests
        assert.equal(await discoverProvider(fetcher, () => now), "https://fluxer.com/api")
        assert.equal(calls, 2)
    } finally {
        if (previous === undefined) delete holder.__env__
        else holder.__env__ = previous
        clearProviderDiscoveryCache()
    }
})

test("Cloudflare Workers concurrent refresh never replays single-use refresh tokens or clears the rotated cookie", async () => {
    clearProviderDiscoveryCache()
    const holder = globalThis as { __env__?: unknown }
    const previous = holder.__env__
    holder.__env__ = {}
    try {
        let now = 100_000
        let refreshCalls = 0
        let releaseRefresh!: () => void
        const refreshGate = new Promise<void>((resolve) => {
            releaseRefresh = resolve
        })
        const f = fixture({
            now: () => now,
            fetch: (async (url: string | URL | Request, init?: RequestInit) => {
                const href = String(url)
                if (href.endsWith("/.well-known/fluxer")) return Response.json(discoveryDocument())
                const body = init?.body as URLSearchParams
                if (body.get("grant_type") === "authorization_code") {
                    return Response.json({
                        access_token: "worker-initial-access",
                        token_type: "bearer",
                        scope: "identify guilds",
                        refresh_token: "worker-refresh-1",
                        expires_in: 30,
                    })
                }
                refreshCalls++
                await refreshGate
                return Response.json({
                    access_token: "worker-rotated-access",
                    token_type: "bearer",
                    refresh_token: "worker-refresh-2",
                    expires_in: 7200,
                })
            }) as typeof fetch,
        })
        const started = await begin(f)
        const callbackRes = await f.handlers.callback(
            new Request(
                `${origin}/auth/fluxer/callback?code=worker-code&state=${started.location.searchParams.get("state")}`,
                { headers: { cookie: started.cookie } },
            ),
        )
        const cookies = callbackRes.headers
            .getSetCookie()
            .map((entry) => entry.split(";")[0]!)
            .filter((entry) => !entry.endsWith("="))
            .join("; ")
        const makeSessionReq = () =>
            new Request(`${origin}/api/session`, {
                method: "POST",
                headers: { origin, "sec-fetch-site": "same-origin", cookie: cookies },
            })
        // Two concurrent requests arrive in the same Worker isolate within the refresh window
        const firstPromise = f.handlers.session(makeSessionReq())
        await new Promise((resolve) => setTimeout(resolve, 10))
        // Even if rotation takes >15s, a concurrent request defers with retryable 503 without calling Convex or clearing cookies
        now += 20_000
        const secondRes = await f.handlers.session(makeSessionReq())
        assert.equal(secondRes.status, 503)
        assert.equal(secondRes.headers.get("retry-after"), "1")
        assert.deepEqual(secondRes.headers.getSetCookie(), [])
        assert.equal(refreshCalls, 1)
        // If the access token expires while rotation is still pending within the 60s lock, still returns retryable 503 instead of 401 cookie clear
        now += 15_000
        const expiredConcurrentRes = await f.handlers.session(makeSessionReq())
        assert.equal(expiredConcurrentRes.status, 503)
        assert.equal(expiredConcurrentRes.headers.get("retry-after"), "1")
        assert.deepEqual(expiredConcurrentRes.headers.getSetCookie(), [])
        assert.equal(refreshCalls, 1)
        releaseRefresh()
        const firstRes = await firstPromise
        assert.equal(firstRes.status, 200)
        assert.equal(refreshCalls, 1)
        const firstCookies = firstRes.headers.getSetCookie()
        assert.equal(firstCookies.length, 1)
        assert.doesNotMatch(firstCookies[0]!, /Max-Age=0/)
        // A later request carrying the stale cookie still receives the cached rotated cookie
        const thirdRes = await f.handlers.session(makeSessionReq())
        assert.equal(thirdRes.status, 200)
        assert.equal(refreshCalls, 1)
        assert.equal(thirdRes.headers.getSetCookie().length, 1)
        assert.doesNotMatch(thirdRes.headers.getSetCookie()[0]!, /Max-Age=0/)
    } finally {
        if (previous === undefined) delete holder.__env__
        else holder.__env__ = previous
        clearProviderDiscoveryCache()
    }
})

test("Security headers attach strict nonce CSP without unsafe-inline, Turnstile and Convex allowances, and HTTPS-only HSTS", () => {
    const nonce = createCspNonce()
    assert.ok(nonce.length >= 16)
    const csp = buildContentSecurityPolicy({ https: true, convexUrl: "https://demo.convex.cloud", scriptNonce: nonce })
    assert.ok(csp.includes(`script-src 'self' 'nonce-${nonce}' https://challenges.cloudflare.com`))
    assert.equal(csp.includes("script-src 'self' 'unsafe-inline'"), false)
    assert.ok(csp.includes("https://challenges.cloudflare.com"))
    assert.ok(csp.includes("https://*.convex.cloud"))
    assert.ok(csp.includes("wss://*.convex.cloud"))
    assert.ok(csp.includes("wss://demo.convex.cloud"))
    assert.ok(csp.includes("frame-ancestors 'none'"))
    assert.ok(csp.includes("upgrade-insecure-requests"))
    const httpsRes = applySecurityHeaders(new Response("<html></html>"), {
        https: true,
        convexUrl: "https://demo.convex.cloud",
        scriptNonce: nonce,
    })
    assert.equal(httpsRes.headers.get("x-frame-options"), "DENY")
    assert.equal(httpsRes.headers.get("referrer-policy"), "no-referrer")
    assert.equal(httpsRes.headers.get("x-content-type-options"), "nosniff")
    assert.equal(httpsRes.headers.get("permissions-policy"), "camera=(), microphone=(), geolocation=()")
    assert.equal(httpsRes.headers.get("strict-transport-security"), "max-age=31536000")
    const httpRes = applySecurityHeaders(new Response("<html></html>"), { https: false })
    assert.equal(httpRes.headers.get("strict-transport-security"), null)
    assert.equal(httpRes.headers.get("content-security-policy")?.includes("upgrade-insecure-requests"), false)
    assert.equal(httpRes.headers.get("vary"), null)

    // HTML responses carry Vary: Cookie while preserving existing Vary values and never duplicating Cookie or altering *
    assert.equal(mergeVaryHeader(null, "Cookie"), "Cookie")
    assert.equal(mergeVaryHeader("Accept-Encoding", "Cookie"), "Accept-Encoding, Cookie")
    assert.equal(mergeVaryHeader("Accept-Encoding, cookie", "Cookie"), "Accept-Encoding, cookie")
    assert.equal(mergeVaryHeader("*", "Cookie"), "*")
    const htmlPlain = applySecurityHeaders(
        new Response("<html></html>", { headers: { "content-type": "text/html; charset=utf-8" } }),
        { https: true, scriptNonce: nonce },
    )
    assert.equal(htmlPlain.headers.get("vary"), "Cookie")
    const htmlExistingVary = applySecurityHeaders(
        new Response("<html></html>", {
            headers: { "content-type": "text/html; charset=utf-8", vary: "Accept-Encoding" },
        }),
        { https: true, scriptNonce: nonce },
    )
    assert.equal(htmlExistingVary.headers.get("vary"), "Accept-Encoding, Cookie")
    const jsAsset = applySecurityHeaders(
        new Response("console.log(1)", { headers: { "content-type": "application/javascript" } }),
        { https: true },
    )
    assert.equal(jsAsset.headers.get("vary"), null)
})

test("Session endpoint exposes only the scoped browser clientToken and never echoes the HttpOnly cookie token", async () => {
    const f = fixture({
        refresh: async (cookieToken) => {
            assert.equal(cookieToken, "synthetic-cookie-secret")
            return {
                ...session,
                sessionToken: "synthetic-client-token",
                clientToken: "synthetic-client-token",
            }
        },
    })
    const res = await f.handlers.session(
        new Request(`${origin}/api/session`, {
            method: "POST",
            headers: {
                origin,
                "sec-fetch-site": "same-origin",
                cookie: "neonflux_session=synthetic-cookie-secret",
            },
        }),
    )
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.sessionToken, "synthetic-client-token")
    assert.equal("clientToken" in body, false)
    assert.equal(JSON.stringify(body).includes("synthetic-cookie-secret"), false)

    // Missing or echoed cookie tokens fail closed instead of falling back to the HttpOnly bearer
    const { clientToken: _omitted, ...withoutClient } = session
    for (const broken of [withoutClient, { ...session, clientToken: "synthetic-cookie-secret" }]) {
        const failClosed = fixture({ refresh: async () => broken })
        const denied = await failClosed.handlers.session(
            new Request(`${origin}/api/session`, {
                method: "POST",
                headers: {
                    origin,
                    "sec-fetch-site": "same-origin",
                    cookie: "neonflux_session=synthetic-cookie-secret",
                },
            }),
        )
        assert.equal(denied.status, 503)
        assert.equal((await denied.text()).includes("synthetic-cookie-secret"), false)
    }
})

test("OAuth errors preserve verified returnTo on callback and redirect with authError on begin discovery outage", async (t) => {
    t.mock.method(console, "error", () => {})
    const verifyPath = `/verify?token=${"b".repeat(32)}`
    const failingDiscovery = fixture({
        fetch: (async () => new Response("unavailable", { status: 503 })) as typeof fetch,
    })
    for (const [returnTo, expected] of [
        [verifyPath, `${verifyPath}&authError=unavailable`],
        ["/servers/12/general", "/servers/12/general?authError=unavailable"],
        ["/logs", "/logs?authError=unavailable"],
        ["/logs#form-log-channels", "/logs?authError=unavailable#form-log-channels"],
        ["https://outside.invalid/phish", "/?authError=unavailable"],
    ] as const) {
        const res = await failingDiscovery.handlers.begin(
            new Request(`${origin}/auth/fluxer?returnTo=${encodeURIComponent(returnTo)}`),
        )
        assert.equal(res.status, 303)
        assert.equal(res.headers.get("location"), expected)
        assert.deepEqual(res.headers.getSetCookie(), [])
    }

    // Verified handshake preserves returnTo on denied, configuration, and unavailable
    for (const returnTo of [verifyPath, "/servers/12/general"]) {
        const sep = returnTo.includes("?") ? "&" : "?"
        const f = fixture()
        const started = await begin(f, `?returnTo=${encodeURIComponent(returnTo)}`)
        const state = started.location.searchParams.get("state")!

        const denied = await f.handlers.callback(
            new Request(`${origin}/auth/fluxer/callback?error=access_denied&state=${state}`, {
                headers: { cookie: started.cookie },
            }),
        )
        assert.equal(denied.status, 303)
        assert.equal(denied.headers.get("location"), `${returnTo}${sep}authError=denied`)

        const configFail = fixture({
            fetch: (async (url: string | URL | Request) =>
                String(url).endsWith("/.well-known/fluxer")
                    ? Response.json(discoveryDocument())
                    : Response.json({ error: "invalid_client" }, { status: 401 })) as typeof fetch,
        })
        const configRes = await configFail.handlers.callback(
            new Request(`${origin}/auth/fluxer/callback?code=x&state=${state}`, {
                headers: { cookie: started.cookie },
            }),
        )
        assert.equal(configRes.status, 303)
        assert.equal(configRes.headers.get("location"), `${returnTo}${sep}authError=configuration`)

        const unavailable = fixture({
            fetch: (async () => {
                throw new Error("outage")
            }) as typeof fetch,
        })
        const unavailableRes = await unavailable.handlers.callback(
            new Request(`${origin}/auth/fluxer/callback?code=x&state=${state}`, {
                headers: { cookie: started.cookie },
            }),
        )
        assert.equal(unavailableRes.status, 303)
        assert.equal(unavailableRes.headers.get("location"), `${returnTo}${sep}authError=unavailable`)

        // Unverified handshake never trusts returnTo and always redirects to /?authError=state
        const badState = await f.handlers.callback(
            new Request(`${origin}/auth/fluxer/callback?code=x&state=wrong`, {
                headers: { cookie: started.cookie },
            }),
        )
        assert.equal(badState.status, 303)
        assert.equal(badState.headers.get("location"), "/?authError=state")
    }
})

test("OAuth fetch avoids bound this and redirect:error so Cloudflare Workers token exchange, refresh, and revoke succeed", async (t) => {
    t.mock.method(console, "error", () => {})
    let tokenCalls = 0
    let revokeCalls = 0
    // Mirrors Cloudflare Workers (workerd): rejects non-global this and redirect: "error"
    const strictWorkersFetch = async function (
        this: unknown,
        url: string | URL | Request,
        init?: RequestInit,
    ): Promise<Response> {
        if (this !== undefined && this !== globalThis) {
            throw new TypeError("Illegal invocation: function called with incorrect `this` reference.")
        }
        if (init?.redirect === "error") {
            throw new TypeError('Invalid redirect value. Use "follow" or "manual".')
        }
        const href = String(url)
        if (href.endsWith("/.well-known/fluxer")) {
            return Response.json(discoveryDocument())
        }
        if (href.endsWith("/v1/oauth2/token")) {
            tokenCalls++
            return Response.json({
                access_token: "synthetic-access",
                token_type: "Bearer",
                scope: "identify guilds",
                refresh_token: `synthetic-refresh-${tokenCalls}`,
                expires_in: 3600,
            })
        }
        if (href.endsWith("/v1/oauth2/token/revoke")) {
            revokeCalls++
            return new Response(null, { status: 200 })
        }
        return new Response("not found", { status: 404 })
    } as typeof fetch

    let nowMs = 1_000_000
    const f = fixture({ fetch: strictWorkersFetch, now: () => nowMs })
    const started = await begin(f)
    const state = started.location.searchParams.get("state")!
    const cb = await f.handlers.callback(
        new Request(`${origin}/auth/fluxer/callback?code=real-code&state=${state}`, {
            headers: { cookie: started.cookie },
        }),
    )
    assert.equal(cb.status, 303)
    assert.equal(cb.headers.get("location"), "/")
    assert.equal(tokenCalls, 1)

    const cookies = cb.headers.getSetCookie().map((c) => c.split(";")[0]!)
    // Advance close to expiry so session() performs a refresh token exchange through strictWorkersFetch
    nowMs += 3000 * 1000
    const refreshed = await f.handlers.session(
        new Request(`${origin}/api/session`, {
            method: "POST",
            headers: { origin, cookie: cookies.join("; ") },
        }),
    )
    assert.equal(refreshed.status, 200)
    assert.equal(tokenCalls, 2)

    const rotatedCookies = [
        cookies.find((c) => c.startsWith("neonflux_session="))!,
        refreshed.headers
            .getSetCookie()
            .map((c) => c.split(";")[0]!)
            .find((c) => c.startsWith("neonflux_refresh="))!,
    ]
    const out = await f.handlers.logout(
        new Request(`${origin}/api/session`, {
            method: "DELETE",
            headers: { origin, cookie: rotatedCookies.join("; ") },
        }),
    )
    assert.equal(out.status, 200)
    assert.equal(revokeCalls, 1)

    // Manual redirect check still rejects unexpected 3xx redirects on token exchange
    const redirectingFetch = (async (url: string | URL | Request) =>
        String(url).endsWith("/.well-known/fluxer")
            ? Response.json(discoveryDocument())
            : new Response(null, { status: 302, headers: { location: "https://evil.invalid/steal" } })) as typeof fetch
    const rf = fixture({ fetch: redirectingFetch })
    const rStarted = await begin(rf)
    const rCb = await rf.handlers.callback(
        new Request(
            `${origin}/auth/fluxer/callback?code=real-code&state=${rStarted.location.searchParams.get("state")}`,
            {
                headers: { cookie: rStarted.cookie },
            },
        ),
    )
    assert.equal(rCb.status, 303)
    assert.equal(rCb.headers.get("location"), "/?authError=unavailable")
    assert.equal(rf.admitted.length, 0)
})

const bootstrap = async (request: Request) => (await peekServerSessionWithCookies(request)).bootstrap
test("hasSessionCookie and the session peek short-circuit unauthenticated SSR requests before reading config or contacting Convex", async (t) => {
    resetWebRuntimeCache()
    t.mock.method(console, "error", () => {})
    let fetchCalls = 0
    t.mock.method(globalThis, "fetch", async () => {
        fetchCalls++
        throw new Error("Unexpected network fetch")
    })
    assert.equal(hasSessionCookie(new Request(`${origin}/`)), false)
    assert.equal(
        hasSessionCookie(new Request(`${origin}/`, { headers: { cookie: "other=1; neonflux_session=" } })),
        false,
    )
    assert.equal(
        hasSessionCookie(new Request(`${origin}/`, { headers: { cookie: "neonflux_session=a; neonflux_session=b" } })),
        false,
    )
    assert.equal(
        hasSessionCookie(new Request(`${origin}/`, { headers: { cookie: "neonflux_session=synthetic-cookie" } })),
        true,
    )
    assert.equal(
        hasSessionCookie(
            new Request("https://dashboard.invalid/", {
                headers: { cookie: "__Host-neonflux_session=synthetic-cookie" },
            }),
        ),
        true,
    )

    // Logged-out request returns unauthenticated in 0ms without calling fetch or requiring env vars
    const envKeys = ["CONVEX_URL", "FLUXER_CLIENT_SECRET", "WEB_SESSION_SECRET"] as const
    const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))
    const holder = globalThis as { __env__?: unknown }
    const savedCfEnv = holder.__env__
    for (const key of envKeys) delete process.env[key]
    delete holder.__env__
    try {
        const loggedOut = await bootstrap(new Request(`${origin}/`))
        assert.deepEqual(loggedOut, { status: "unauthenticated" })
        assert.equal(fetchCalls, 0)

        // Present cookie with missing web config degrades safely to unknown without throwing
        const unconfigured = await bootstrap(
            new Request(`${origin}/`, { headers: { cookie: "neonflux_session=synthetic-cookie" } }),
        )
        assert.deepEqual(unconfigured, { status: "unknown" })
        assert.equal(fetchCalls, 0)
    } finally {
        for (const key of envKeys) {
            if (savedEnv[key] === undefined) delete process.env[key]
            else process.env[key] = savedEnv[key]
        }
        if (savedCfEnv === undefined) delete holder.__env__
        else holder.__env__ = savedCfEnv
        resetWebRuntimeCache()
    }
})

test("The session peek enforces token format, HTTPS cookie prefix, host match, api rate limit, cookie clearing, leaseRemainingMs, fail-closed clientToken, and abortable timeout", async () => {
    const httpConfig = {
        origin,
        clientId: syntheticClientId,
        convexUrl: "https://synthetic.convex.cloud",
        trustProxy: "cloudflare" as const,
    }
    const httpsConfig = { ...httpConfig, origin: "https://dashboard.invalid" }
    const cookieSecret = "0123456789abcdef".repeat(4)
    const scopedClientToken = "session123.42." + "a".repeat(64)
    const activeMulti = {
        status: "active" as const,
        leaseRemainingMs: 240_000,
        session: {
            sessionToken: scopedClientToken,
            clientToken: scopedClientToken,
            user: {
                id: "1",
                name: "Peek manager",
                avatar: "https://fluxerusercontent.com/avatars/1/h.webp?size=128&animated=false",
            },
            mode: "multi" as const,
            servers: [
                {
                    id: "10",
                    name: "Alpha",
                    icon: "https://fluxerusercontent.com/icons/10/a.webp?size=128&animated=false",
                },
            ],
            memberServers: [{ id: "12", name: "Beta", icon: null, features: ["rolepicker" as const] }],
            expiresAt: 500_000,
            leaseRemainingMs: 240_000,
        },
    }

    // Active HTTPS session returns scoped clientToken and server leaseRemainingMs without leaking cookie secret or clearing cookies
    let peekCalls = 0
    const okResult = await peekSessionBootstrapWithCookies(
        new Request("https://dashboard.invalid/servers/10", {
            headers: { cookie: `__Host-neonflux_session=${cookieSecret}` },
        }),
        {
            config: httpsConfig,
            now: () => 200_000,
            peek: async (token) => {
                peekCalls++
                assert.equal(token, cookieSecret)
                return activeMulti
            },
        },
    )
    assert.equal(peekCalls, 1)
    assert.equal(okResult.clearCookies, undefined)
    const ok = okResult.bootstrap
    assert.equal(ok.status, "authenticated")
    assert.equal(ok.leaseRemainingMs, 240_000)
    assert.equal(ok.session.leaseRemainingMs, 240_000)
    assert.equal(ok.session.sessionToken, scopedClientToken)
    assert.equal("clientToken" in ok.session, false)
    assert.equal(ok.session.convexUrl, httpsConfig.convexUrl)
    assert.ok(ok.session.inviteUrl?.includes(`client_id=${syntheticClientId}`))
    assert.equal(JSON.stringify(ok).includes(cookieSecret), false)

    // Single-server mode omits inviteUrl and falls back to expiresAt - now when peek omits leaseRemainingMs
    const { leaseRemainingMs: _omitPeekLease, ...activeWithoutLease } = activeMulti
    const { leaseRemainingMs: _omitSessionLease, ...sessionWithoutLease } = activeMulti.session
    const singleOk = (
        await peekSessionBootstrapWithCookies(
            new Request(`${origin}/`, { headers: { cookie: `neonflux_session=${cookieSecret}` } }),
            {
                config: httpConfig,
                now: () => 200_000,
                peek: async () => ({
                    ...activeWithoutLease,
                    session: { ...sessionWithoutLease, mode: "single" as const },
                }),
            },
        )
    ).bootstrap
    assert.equal(singleOk.status, "authenticated")
    assert.equal(singleOk.session.inviteUrl, undefined)
    assert.equal(singleOk.leaseRemainingMs, 300_000)
    assert.equal(singleOk.session.leaseRemainingMs, 300_000)

    // Malformed session cookie values are rejected locally before rate-limiting or calling Convex, and clear both cookies
    peekCalls = 0
    const strictLimiter = createSlidingWindowRateLimiter({ limit: 1, windowMs: 10_000 })
    for (const malformed of ["not-a-valid-token", "A".repeat(64), "a".repeat(63), scopedClientToken]) {
        const res = await peekSessionBootstrapWithCookies(
            new Request("https://dashboard.invalid/", {
                headers: { "cf-connecting-ip": "198.51.100.88", cookie: `__Host-neonflux_session=${malformed}` },
            }),
            {
                config: httpsConfig,
                now: () => 200_000,
                rateLimiters: { api: strictLimiter },
                peek: async () => {
                    peekCalls++
                    return activeMulti
                },
            },
        )
        assert.deepEqual(res, {
            bootstrap: { status: "unauthenticated" },
            clearCookies: clearSessionCookieHeaders(httpsConfig.origin),
        })
        assert.deepEqual(res.clearCookies, [
            "__Host-neonflux_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure",
            "__Secure-neonflux_refresh=; Path=/api/session; HttpOnly; SameSite=Strict; Max-Age=0; Secure",
        ])
    }
    assert.equal(peekCalls, 0)

    // Plain neonflux_session cookie is ignored on HTTPS origins without touching Convex or clearing cookies
    peekCalls = 0
    const plainOnHttps = await peekSessionBootstrapWithCookies(
        new Request("https://dashboard.invalid/", {
            headers: { cookie: `neonflux_session=${cookieSecret}` },
        }),
        {
            config: httpsConfig,
            now: () => 200_000,
            peek: async () => {
                peekCalls++
                return activeMulti
            },
        },
    )
    assert.deepEqual(plainOnHttps, { bootstrap: { status: "unauthenticated" } })
    assert.equal(peekCalls, 0)

    // Mismatched host fails safely to unknown without touching Convex or clearing cookies
    const wrongHost = await peekSessionBootstrapWithCookies(
        new Request("https://other.invalid/", {
            headers: { cookie: `__Host-neonflux_session=${cookieSecret}` },
        }),
        {
            config: httpsConfig,
            now: () => 200_000,
            peek: async () => {
                peekCalls++
                return activeMulti
            },
        },
    )
    assert.deepEqual(wrongHost, { bootstrap: { status: "unknown" } })
    assert.equal(peekCalls, 0)

    // Fail-closed: missing, empty, or echoed cookie token returns unknown without clearing cookies
    const { clientToken: _omitted, ...withoutClient } = activeMulti.session
    for (const broken of [
        withoutClient,
        { ...activeMulti.session, clientToken: "" },
        { ...activeMulti.session, clientToken: cookieSecret },
    ]) {
        const res = await peekSessionBootstrapWithCookies(
            new Request(`${origin}/`, { headers: { cookie: `neonflux_session=${cookieSecret}` } }),
            {
                config: httpConfig,
                now: () => 200_000,
                peek: async () => ({ status: "active", session: broken }),
            },
        )
        assert.deepEqual(res, { bootstrap: { status: "unknown" } })
        assert.equal(JSON.stringify(res).includes(cookieSecret), false)
    }

    // Status mapping: invalid -> unauthenticated + clearCookies, stale/error -> unknown with no cookie clear
    assert.deepEqual(
        await peekSessionBootstrapWithCookies(
            new Request(`${origin}/`, { headers: { cookie: `neonflux_session=${cookieSecret}` } }),
            { config: httpConfig, now: () => 200_000, peek: async () => ({ status: "invalid" }) },
        ),
        {
            bootstrap: { status: "unauthenticated" },
            clearCookies: [
                "neonflux_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
                "neonflux_refresh=; Path=/api/session; HttpOnly; SameSite=Strict; Max-Age=0",
            ],
        },
    )
    assert.deepEqual(
        await peekSessionBootstrapWithCookies(
            new Request(`${origin}/`, { headers: { cookie: `neonflux_session=${cookieSecret}` } }),
            { config: httpConfig, now: () => 200_000, peek: async () => ({ status: "stale" }) },
        ),
        { bootstrap: { status: "unknown" } },
    )
    assert.deepEqual(
        await peekSessionBootstrapWithCookies(
            new Request(`${origin}/`, { headers: { cookie: `neonflux_session=${cookieSecret}` } }),
            {
                config: httpConfig,
                now: () => 200_000,
                peek: async () => {
                    throw new Error("Convex unreachable")
                },
            },
        ),
        { bootstrap: { status: "unknown" } },
    )

    // Rate limiter shares the api bucket and degrades to unknown without hitting Convex or clearing cookies once exceeded
    const apiLimiter = createSlidingWindowRateLimiter({ limit: 1, windowMs: 10_000 })
    peekCalls = 0
    const req = () =>
        new Request(`${origin}/`, {
            headers: { "cf-connecting-ip": "198.51.100.44", cookie: `neonflux_session=${cookieSecret}` },
        })
    const first = (
        await peekSessionBootstrapWithCookies(req(), {
            config: httpConfig,
            now: () => 200_000,
            rateLimiters: { api: apiLimiter },
            peek: async () => {
                peekCalls++
                return activeMulti
            },
        })
    ).bootstrap
    assert.equal(first.status, "authenticated")
    const second = await peekSessionBootstrapWithCookies(req(), {
        config: httpConfig,
        now: () => 200_000,
        rateLimiters: { api: apiLimiter },
        peek: async () => {
            peekCalls++
            return activeMulti
        },
    })
    assert.deepEqual(second, { bootstrap: { status: "unknown" } })
    assert.equal(peekCalls, 1)

    // Tight timeout returns unknown cleanly, aborts the peek signal, and absorbs late rejections without unhandled rejection
    let rejectLate!: (error: Error) => void
    let observedSignal: AbortSignal | undefined
    const timedOut = await peekSessionBootstrapWithCookies(
        new Request(`${origin}/`, { headers: { cookie: `neonflux_session=${cookieSecret}` } }),
        {
            config: httpConfig,
            now: () => 200_000,
            timeoutMs: 15,
            peek: (_token, signal) => {
                observedSignal = signal
                return new Promise((_, reject) => {
                    rejectLate = reject
                })
            },
        },
    )
    assert.deepEqual(timedOut, { bootstrap: { status: "unknown" } })
    assert.equal(observedSignal?.aborted, true)
    rejectLate(new Error("late failure"))
    await new Promise((resolve) => setTimeout(resolve, 10))
})

test("peekServerSessionWithCookies aborts outbound Convex HTTP fetches on timeout and request abort", async (t) => {
    resetWebRuntimeCache()
    t.mock.method(console, "error", () => {})
    const envKeys = ["CONVEX_URL", "FLUXER_CLIENT_SECRET", "WEB_SESSION_SECRET"] as const
    const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))
    const holder = globalThis as { __env__?: unknown }
    const savedCfEnv = holder.__env__
    delete holder.__env__
    process.env.CONVEX_URL = "https://synthetic.convex.cloud"
    process.env.FLUXER_CLIENT_SECRET = "synthetic-client-secret"
    process.env.WEB_SESSION_SECRET = "x".repeat(32)
    const token = "f".repeat(64)
    try {
        // Timeout aborts the outbound fetch passed into ConvexHttpClient
        const seenSignals: Array<AbortSignal | undefined> = []
        t.mock.method(globalThis, "fetch", (_input: RequestInfo | URL, init?: RequestInit) => {
            seenSignals.push(init?.signal ?? undefined)
            return new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
                    once: true,
                })
            })
        })
        const timedOut = await peekServerSessionWithCookies(
            new Request(`${origin}/`, { headers: { cookie: `neonflux_session=${token}` } }),
            { timeoutMs: 20 },
        )
        assert.deepEqual(timedOut, { bootstrap: { status: "unknown" } })
        assert.equal(seenSignals.length, 1)
        assert.equal(seenSignals[0]?.aborted, true)

        // Request abort cancels the outbound fetch immediately without waiting for timeoutMs
        const reqController = new AbortController()
        const abortSignals: Array<AbortSignal | undefined> = []
        t.mock.method(globalThis, "fetch", (_input: RequestInfo | URL, init?: RequestInit) => {
            abortSignals.push(init?.signal ?? undefined)
            queueMicrotask(() => reqController.abort(new DOMException("Client disconnected", "AbortError")))
            return new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
                    once: true,
                })
            })
        })
        const aborted = await peekServerSessionWithCookies(
            new Request(`${origin}/`, {
                headers: { cookie: `neonflux_session=${token}` },
                signal: reqController.signal,
            }),
            { timeoutMs: 5_000 },
        )
        assert.deepEqual(aborted, { bootstrap: { status: "unknown" } })
        assert.equal(abortSignals.length, 1)
        assert.equal(abortSignals[0]?.aborted, true)

        // End-to-end: webConfig + peekSession invalid clears both cookies, stale preserves cookies
        let peekResponse: unknown = { status: "invalid" }
        t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body ?? "{}")) as { path?: string }
            if (body.path === "dashboard:webConfig") {
                return Response.json({
                    status: "success",
                    value: { websiteUrl: "https://dashboard.invalid", clientId: syntheticClientId },
                })
            }
            if (body.path === "dashboard:peekSession") {
                return Response.json({ status: "success", value: peekResponse })
            }
            throw new Error(`Unexpected Convex path: ${body.path}`)
        })
        const invalidRes = await peekServerSessionWithCookies(
            new Request("https://dashboard.invalid/", {
                headers: { cookie: `__Host-neonflux_session=${token}` },
            }),
        )
        assert.deepEqual(invalidRes, {
            bootstrap: { status: "unauthenticated" },
            clearCookies: [
                "__Host-neonflux_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure",
                "__Secure-neonflux_refresh=; Path=/api/session; HttpOnly; SameSite=Strict; Max-Age=0; Secure",
            ],
        })
        peekResponse = { status: "stale" }
        const staleRes = await peekServerSessionWithCookies(
            new Request("https://dashboard.invalid/", {
                headers: { cookie: `__Host-neonflux_session=${token}` },
            }),
        )
        assert.deepEqual(staleRes, { bootstrap: { status: "unknown" } })
    } finally {
        for (const key of envKeys) {
            if (savedEnv[key] === undefined) delete process.env[key]
            else process.env[key] = savedEnv[key]
        }
        if (savedCfEnv === undefined) delete holder.__env__
        else holder.__env__ = savedCfEnv
        resetWebRuntimeCache()
    }
})
