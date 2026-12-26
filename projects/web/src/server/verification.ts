import { MOTION_CAPTCHA_VERSION, isSparkPath } from "@neonflux/contracts/motion-captcha"
import { anyApi, type FunctionArgs, type FunctionReturnType } from "convex/server"
import type { VerificationApi } from "@neonflux/backend/verification-contracts"
import { cookieValue, sameOrigin, sessionCookieName } from "./auth.ts"
import { NotConfigured, securityHeaderContext, webRuntime } from "./auth-runtime.ts"
import {
    clientIpKey,
    createSlidingWindowRateLimiter,
    hashRateLimitKey,
    type RateLimiter,
    type TrustProxyMode,
} from "./rate-limit.ts"
import { apiSecurityHeaders } from "./security-headers.ts"

// The backend functions behind each operation, typed by their own definitions
const verification = (anyApi as unknown as { verification: VerificationApi }).verification
type VerificationBridge = {
    [K in "inspect" | "start" | "ride"]: (
        args: FunctionArgs<VerificationApi[K]>,
    ) => Promise<FunctionReturnType<VerificationApi[K]>>
}
const VELOCITY_WINDOW_MS = 15 * 60 * 1000
const VELOCITY_MAX_SESSIONS = 3
const VELOCITY_SECRET_TTL_MS = 24 * 60 * 60 * 1000
const VELOCITY_MAX_ENTRIES = 10_000
const velocityEncoder = new TextEncoder()

function bytesToHex(bytes: Uint8Array): string {
    let out = ""
    for (let index = 0; index < bytes.length; index++) out += bytes[index]!.toString(16).padStart(2, "0")
    return out
}

export interface VerificationVelocityGuardOptions {
    maxSessions?: number
    windowMs?: number
    secretTtlMs?: number
    maxEntries?: number
}
export interface VerificationVelocityCheck {
    allowed: boolean
    retryAfterSeconds: number
    release?: () => void
}
export interface VerificationVelocityGuard {
    check(serverId: string, clientIp: string, sessionId: string, now: number): Promise<VerificationVelocityCheck>
    reset(): void
}

/**
 * Server-local, volatile in-memory keyed HMAC velocity guard for verification starts.
 * Uses a rotating 24-hour random secret held strictly in RAM so no raw IPs or cross-server profiles exist
 */
export function createVerificationVelocityGuard(
    options: VerificationVelocityGuardOptions = {},
): VerificationVelocityGuard {
    const maxSessions = options.maxSessions ?? VELOCITY_MAX_SESSIONS
    const windowMs = options.windowMs ?? VELOCITY_WINDOW_MS
    const secretTtlMs = options.secretTtlMs ?? VELOCITY_SECRET_TTL_MS
    const maxEntries = options.maxEntries ?? VELOCITY_MAX_ENTRIES
    let secret: { key: CryptoKey; createdAt: number } | undefined
    const buckets = new Map<string, Map<string, number>>()

    async function activeKey(now: number): Promise<CryptoKey> {
        if (secret && now >= secret.createdAt && now - secret.createdAt < secretTtlMs) return secret.key
        const raw = new Uint8Array(32)
        globalThis.crypto.getRandomValues(raw)
        const key = await globalThis.crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, [
            "sign",
        ])
        raw.fill(0)
        if (!secret || now < secret.createdAt || now - secret.createdAt >= secretTtlMs) {
            secret = { key, createdAt: now }
            buckets.clear()
        }
        return secret.key
    }

    function sweepExpired(cutoff: number) {
        for (const [key, sessions] of buckets) {
            let newest = -Infinity
            for (const [id, seenAt] of sessions) {
                if (seenAt <= cutoff) sessions.delete(id)
                else if (seenAt > newest) newest = seenAt
            }
            if (sessions.size === 0 || newest <= cutoff) buckets.delete(key)
        }
    }

    return {
        async check(
            serverId: string,
            clientIp: string,
            sessionId: string,
            now: number,
        ): Promise<VerificationVelocityCheck> {
            const key = await activeKey(now)
            const signature = await globalThis.crypto.subtle.sign(
                "HMAC",
                key,
                velocityEncoder.encode(`${serverId}:${clientIp}`),
            )
            const bucketKey = bytesToHex(new Uint8Array(signature))
            const cutoff = now - windowMs
            const sessions = buckets.get(bucketKey) ?? new Map<string, number>()
            for (const [id, seenAt] of sessions) {
                if (seenAt <= cutoff) sessions.delete(id)
            }
            if (sessions.has(sessionId)) {
                sessions.set(sessionId, now)
                buckets.delete(bucketKey)
                buckets.set(bucketKey, sessions)
                return { allowed: true, retryAfterSeconds: 0 }
            }
            if (sessions.size >= maxSessions) {
                let oldest = now
                for (const seenAt of sessions.values()) if (seenAt < oldest) oldest = seenAt
                buckets.delete(bucketKey)
                buckets.set(bucketKey, sessions)
                return {
                    allowed: false,
                    retryAfterSeconds: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)),
                }
            }
            sessions.set(sessionId, now)
            buckets.delete(bucketKey)
            buckets.set(bucketKey, sessions)
            if (buckets.size > maxEntries) {
                sweepExpired(cutoff)
                while (buckets.size > maxEntries) {
                    const oldestKey = buckets.keys().next().value
                    if (oldestKey === undefined) break
                    buckets.delete(oldestKey)
                }
            }
            return {
                allowed: true,
                retryAfterSeconds: 0,
                release: () => {
                    const current = buckets.get(bucketKey)
                    if (current?.get(sessionId) === now) {
                        current.delete(sessionId)
                        if (current.size === 0) buckets.delete(bucketKey)
                    }
                },
            }
        },
        reset() {
            secret = undefined
            buckets.clear()
        },
    }
}

export interface VerificationHandlerOptions {
    rateLimiter?: RateLimiter
    /** A ride sends up to three checks a second, so it has a limit of its own */
    rideLimiter?: RateLimiter
    velocityGuard?: VerificationVelocityGuard
    now?: () => number
    trustProxy?: TrustProxyMode
}
const RIDE_LIMIT = { limit: 600, windowMs: 60_000 }
const defaultVerificationRateLimiter = createSlidingWindowRateLimiter({ limit: 60, windowMs: 60_000 })
const defaultRideLimiter = createSlidingWindowRateLimiter(RIDE_LIMIT)
const defaultVerificationVelocityGuard = createVerificationVelocityGuard()

/** Clears the process-wide verification velocity guard state, mainly for deterministic tests */
export function resetVerificationVelocityGuard(): void {
    defaultVerificationVelocityGuard.reset()
}

export function createVerificationHandler(
    origin: string,
    bridge: VerificationBridge,
    turnstileSiteKey = "",
    options: VerificationHandlerOptions = {},
) {
    const headers = apiSecurityHeaders(origin)
    const requestLimiter = options.rateLimiter ?? createSlidingWindowRateLimiter({ limit: 60, windowMs: 60_000 })
    const rideLimiter = options.rideLimiter ?? createSlidingWindowRateLimiter(RIDE_LIMIT)
    const velocityGuard = options.velocityGuard ?? createVerificationVelocityGuard()
    const now = options.now ?? Date.now
    const trustProxy = options.trustProxy ?? false
    return async (request: Request): Promise<Response> => {
        const sessionToken = cookieValue(request, sessionCookieName(origin))
        const checkedAt = now()
        // Named in the address, so the limit is known before the body is read. A body of the other kind is refused below
        const riding = new URL(request.url).searchParams.has("ride"),
            rateLimiter = riding ? rideLimiter : requestLimiter
        const ip = clientIpKey(request, trustProxy)
        if (ip) {
            const ipCheck = rateLimiter.check(`verification:ip:${ip}`, checkedAt)
            if (!ipCheck.allowed)
                return Response.json(
                    { error: "Too many requests. Try again shortly" },
                    { status: 429, headers: { ...headers, "Retry-After": String(ipCheck.retryAfterSeconds) } },
                )
        }
        const sessionKey = sessionToken ? await hashRateLimitKey(sessionToken) : undefined
        if (sessionKey) {
            const sessionCheck = rateLimiter.check(`verification:session:${sessionKey}`, checkedAt)
            if (!sessionCheck.allowed)
                return Response.json(
                    { error: "Too many requests. Try again shortly" },
                    { status: 429, headers: { ...headers, "Retry-After": String(sessionCheck.retryAfterSeconds) } },
                )
        }
        if (!sameOrigin(request, origin))
            return Response.json({ error: "Invalid website origin" }, { status: 403, headers })
        if (!sessionToken) return Response.json({ error: "Sign in before verification" }, { status: 401, headers })
        if (Number(request.headers.get("content-length") ?? 0) > 16384)
            return Response.json({ error: "Invalid request" }, { status: 400, headers })
        let body: unknown
        try {
            const raw = await request.text()
            if (raw.length > 16384) throw new Error()
            body = JSON.parse(raw)
        } catch {
            return Response.json({ error: "Invalid request" }, { status: 400, headers })
        }
        if (!body || typeof body !== "object")
            return Response.json({ error: "Invalid request" }, { status: 400, headers })
        const data = body as Record<string, unknown>
        // A page that was open during an update still offers the check it was loaded with
        if (data.operation === "answer" || (data.operation === "start" && data.version !== MOTION_CAPTCHA_VERSION))
            return Response.json(
                { error: "This page is out of date. Reload it to go on", final: true },
                { status: 409, headers },
            )
        if (riding !== (data.operation === "ride"))
            return Response.json({ error: "Invalid request" }, { status: 400, headers })
        try {
            if (
                (data.operation === "inspect" || data.operation === "start") &&
                typeof data.linkToken === "string" &&
                /^[a-f0-9]{32}$/.test(data.linkToken)
            ) {
                if (
                    data.operation === "start" &&
                    data.turnstileToken !== undefined &&
                    (typeof data.turnstileToken !== "string" ||
                        !data.turnstileToken.trim() ||
                        data.turnstileToken.length > 2048)
                )
                    return Response.json(
                        { error: "Complete Cloudflare's check before starting" },
                        { status: 400, headers },
                    )
                let releaseVelocity: (() => void) | undefined
                if (data.operation === "start" && ip && sessionKey) {
                    const inspected = await bridge.inspect({ sessionToken, linkToken: data.linkToken })
                    const velocity = await velocityGuard.check(inspected.serverId, ip, sessionKey, checkedAt)
                    const minutes = Math.ceil(velocity.retryAfterSeconds / 60)
                    if (!velocity.allowed)
                        return Response.json(
                            {
                                error: `Several people just started this check from your connection. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}, or ask an administrator to run ${inspected.prefix ?? "!"}verify review ${inspected.challengeId} in the server`,
                            },
                            { status: 429, headers: { ...headers, "Retry-After": String(velocity.retryAfterSeconds) } },
                        )
                    releaseVelocity = velocity.release
                }
                let view: FunctionReturnType<VerificationApi["inspect"]>
                try {
                    view =
                        data.operation === "start"
                            ? await bridge.start({
                                  sessionToken,
                                  linkToken: data.linkToken,
                                  version: MOTION_CAPTCHA_VERSION,
                                  ...(typeof data.turnstileToken === "string"
                                      ? { turnstileToken: data.turnstileToken }
                                      : {}),
                              })
                            : await bridge.inspect({ sessionToken, linkToken: data.linkToken })
                } catch (startError) {
                    releaseVelocity?.()
                    throw startError
                }
                // The page counts down by this clock, since the one of the member's device can be minutes off
                return Response.json(
                    { ...view, now: now(), ...(view.turnstile && turnstileSiteKey ? { turnstileSiteKey } : {}) },
                    { headers },
                )
            }
            if (
                data.operation === "ride" &&
                typeof data.challengeId === "string" &&
                data.challengeId.length > 0 &&
                data.challengeId.length <= 128
            ) {
                const { challengeId, from, ride, frames, path } = data
                if (typeof from === "number")
                    return Response.json(await bridge.ride({ sessionToken, challengeId, from }), { headers })
                if (typeof ride === "number" && typeof frames === "number" && isSparkPath(path))
                    return Response.json(await bridge.ride({ sessionToken, challengeId, ride, frames, path }), {
                        headers,
                    })
            }
            return Response.json({ error: "Invalid request" }, { status: 400, headers })
        } catch (error) {
            // Backend rejections are final for this link, so the page shows them without offering a retry. A rejected browser
            // check leaves the link usable, so it stays retryable with a fresh token
            const data = (error as { data?: { status?: unknown; error?: unknown } } | null)?.data,
                status = data?.status
            if (
                typeof status === "number" &&
                status >= 400 &&
                status < 500 &&
                typeof data?.error === "string" &&
                data.error.includes("Turnstile")
            )
                // The key lets a page that did not ask Cloudflare yet do so, when the server just turned it on
                return Response.json(
                    {
                        error: "Cloudflare did not accept this browser. Try its check again",
                        ...(turnstileSiteKey ? { turnstileSiteKey } : {}),
                    },
                    { status, headers },
                )
            if (status === 401)
                return Response.json(
                    { error: "Your sign-in expired. Sign in again, then reopen the verification link", final: true },
                    { status, headers },
                )
            if (status === 403 && data?.error === "Verification request belongs to another account")
                return Response.json(
                    {
                        error: "This link was sent to a different Fluxer account. Sign out, then sign in as the account that received the link",
                        final: true,
                    },
                    { status, headers },
                )
            // The link works again once the pause ends, so the page offers another try
            if (status === 403 && data?.error === "Verification is paused" && !riding)
                return Response.json(
                    { error: "The server takes in nobody new right now. Try again in a few minutes" },
                    { status, headers },
                )
            if (status === 429)
                return Response.json(
                    { error: "Verification request limit reached. Contact server staff for assistance", final: true },
                    { status, headers },
                )
            if (typeof status === "number" && status >= 400 && status < 500)
                return Response.json(
                    {
                        error: "This link can no longer be used. For a new one, take your reaction off the rules message in the server and add it again",
                        final: true,
                    },
                    { status, headers },
                )
            return Response.json(
                { error: "Verification unavailable. Check your link, connection and account, then try again" },
                { status: 503, headers },
            )
        }
    }
}
// The same settings and Convex client as sign-in, read once when the server starts
export async function verificationRoute(request: Request): Promise<Response> {
    try {
        const { client, settings, deployment } = await webRuntime()
        return await createVerificationHandler(
            deployment.websiteUrl,
            {
                inspect: (args) => client.action(verification.inspect, args),
                start: (args) => client.action(verification.start, args),
                ride: (args) => client.mutation(verification.ride, args),
            },
            settings.turnstileSiteKey,
            {
                rateLimiter: defaultVerificationRateLimiter,
                rideLimiter: defaultRideLimiter,
                velocityGuard: defaultVerificationVelocityGuard,
                trustProxy: settings.trustProxy,
            },
        )(request)
    } catch (error) {
        const origin = securityHeaderContext().websiteUrl ?? request.url
        return Response.json(
            {
                error:
                    error instanceof NotConfigured
                        ? "Verification is not configured"
                        : "Verification does not answer right now. Try again shortly",
            },
            { status: 503, headers: apiSecurityHeaders(origin) },
        )
    }
}
