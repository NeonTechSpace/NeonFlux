import type { DashboardSession, DashboardSessionPeek } from "@neonflux/backend/dashboard-contracts"
import { createOAuthState, createPkcePair, OAuthScopes } from "@neontechspace/fluxerly/core"
import { createEdgeOAuthClient, discoverEdgeInstance } from "@neontechspace/fluxerly/edge"
import { ConvexError } from "convex/values"
import type { SessionBootstrap, WebSession } from "../dashboard-api.ts"
import {
    dashboardHref,
    dashboardLocationFromPath,
    dashboardSearch,
    isSectionId,
    type AuthError,
} from "../dashboard-location.ts"
import { inviteUrl } from "./invite.ts"
import { clientIpKey, createSlidingWindowRateLimiter, type RateLimiter, type TrustProxyMode } from "./rate-limit.ts"
import { apiSecurityHeaders } from "./security-headers.ts"

export interface AuthConfig {
    turnstileSiteConfigured?: boolean
    origin: string
    clientId: string
    clientSecret: string
    convexUrl: string
    sessionSecret: string
    trustProxy?: TrustProxyMode
}
export interface AuthRateLimiters {
    auth: RateLimiter
    api: RateLimiter
}
export interface AuthDependencies {
    config: AuthConfig
    fetch: typeof fetch
    now: () => number
    admit: (accessToken: string) => Promise<DashboardSession>
    refresh: (sessionToken: string) => Promise<DashboardSession>
    rotate: (sessionToken: string, accessToken: string) => Promise<unknown>
    /** everywhere also ends the person's sign-ins on other devices */
    logout: (sessionToken: string, everywhere: boolean) => Promise<unknown>
    rateLimiters?: AuthRateLimiters
}
const sessionCookie = "neonflux_session"
const handshakeCookie = "neonflux_oauth"
const refreshCookie = "neonflux_refresh"
const maxHandshakeAge = 10 * 60 * 1000
// The backend ends a session at the latest 90 days after sign-in, so neither cookie outlives it
const sessionAge = 90 * 86400
// The access token is renewed once less than this remains, so it never runs out while the dashboard is in use
const refreshMargin = 3600 * 1000
export const PROVIDER_DISCOVERY_TTL_MS = 15 * 60 * 1000
export const DEFAULT_SSR_PEEK_TIMEOUT_MS = 700
const SESSION_TOKEN_PATTERN = /^[a-f0-9]{64}$/
const HANDSHAKE_KEY_INFO = "neonflux oauth handshake cookie v1"
const REFRESH_KEY_INFO = "neonflux refresh cookie v1"
const MAX_DERIVED_KEYS = 32
const encoder = new TextEncoder()
const decoder = new TextDecoder()

class ClientMismatch extends Error {}
class LoggedAuthError extends Error {}

const isHttpsOrigin = (origin: string) => origin.startsWith("https:")
export function sessionCookieName(origin: string): string {
    return isHttpsOrigin(origin) ? `__Host-${sessionCookie}` : sessionCookie
}
export function handshakeCookieName(origin: string): string {
    return isHttpsOrigin(origin) ? `__Host-${handshakeCookie}` : handshakeCookie
}
export function refreshCookieName(origin: string): string {
    return isHttpsOrigin(origin) ? `__Secure-${refreshCookie}` : refreshCookie
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
const BASE64URL_LOOKUP = new Int16Array(128).fill(-1)
for (let index = 0; index < BASE64_ALPHABET.length; index++) {
    const ch = BASE64_ALPHABET.charCodeAt(index)
    BASE64URL_LOOKUP[ch] = index
}
BASE64URL_LOOKUP["-".charCodeAt(0)] = 62
BASE64URL_LOOKUP["_".charCodeAt(0)] = 63

function bytesToBase64(bytes: Uint8Array): string {
    let out = ""
    for (let index = 0; index < bytes.length; index += 3) {
        const a = bytes[index]!
        const b = bytes[index + 1]
        const c = bytes[index + 2]
        const triplet = (a << 16) | ((b ?? 0) << 8) | (c ?? 0)
        out += BASE64_ALPHABET[(triplet >>> 18) & 63]!
        out += BASE64_ALPHABET[(triplet >>> 12) & 63]!
        out += b === undefined ? "=" : BASE64_ALPHABET[(triplet >>> 6) & 63]!
        out += c === undefined ? "=" : BASE64_ALPHABET[triplet & 63]!
    }
    return out
}
function bytesToBase64Url(bytes: Uint8Array): string {
    return bytesToBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
}
function base64UrlToBytes(input: string): Uint8Array | undefined {
    const remainder = input.length % 4
    if (remainder === 1) return undefined
    const outputLength = Math.floor((input.length * 3) / 4)
    const out = new Uint8Array(outputLength)
    let outIndex = 0
    for (let index = 0; index < input.length; index += 4) {
        const c0 = input.charCodeAt(index)
        const c1 = input.charCodeAt(index + 1)
        const c2 = index + 2 < input.length ? input.charCodeAt(index + 2) : -1
        const c3 = index + 3 < input.length ? input.charCodeAt(index + 3) : -1
        const v0 = c0 < 128 ? BASE64URL_LOOKUP[c0]! : -1
        const v1 = c1 < 128 ? BASE64URL_LOOKUP[c1]! : -1
        const v2 = c2 === -1 ? 0 : c2 < 128 ? BASE64URL_LOOKUP[c2]! : -1
        const v3 = c3 === -1 ? 0 : c3 < 128 ? BASE64URL_LOOKUP[c3]! : -1
        if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return undefined
        const triplet = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3
        out[outIndex++] = (triplet >>> 16) & 255
        if (c2 !== -1 && outIndex < outputLength) out[outIndex++] = (triplet >>> 8) & 255
        if (c3 !== -1 && outIndex < outputLength) out[outIndex++] = triplet & 255
    }
    return out
}
function bytesToHex(bytes: Uint8Array): string {
    let hex = ""
    for (let index = 0; index < bytes.length; index++) hex += bytes[index]!.toString(16).padStart(2, "0")
    return hex
}
function randomBytes(length: number): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(new ArrayBuffer(length))
    globalThis.crypto.getRandomValues(bytes)
    return bytes
}
function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
    const length = Math.max(a.length, b.length)
    let diff = a.length ^ b.length
    for (let index = 0; index < length; index++) diff |= (a[index] ?? 0) ^ (b[index] ?? 0)
    return diff === 0
}
function constantTimeEqualString(a: string, b: string): boolean {
    return constantTimeEqualBytes(encoder.encode(a), encoder.encode(b))
}
async function sha256Bytes(value: string): Promise<Uint8Array> {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", encoder.encode(value))
    return new Uint8Array(digest)
}
async function sessionHash(sessionToken: string): Promise<string> {
    return bytesToHex(await sha256Bytes(sessionToken))
}

const derivedKeys = new Map<string, CryptoKey | Promise<CryptoKey>>()
async function deriveAesGcmKey(secret: string, info: string): Promise<CryptoKey> {
    const cacheKey = `${info}\0${secret}`
    const cached = derivedKeys.get(cacheKey)
    if (cached) {
        if (!(cached instanceof Promise)) return cached
        if (!isWorkersRuntime()) return cached
    }
    const derive = async () => {
        const keyMaterial = await globalThis.crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, [
            "deriveKey",
        ])
        return globalThis.crypto.subtle.deriveKey(
            { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: encoder.encode(info) },
            keyMaterial,
            { name: "AES-GCM", length: 256 },
            false,
            ["encrypt", "decrypt"],
        )
    }
    const cacheSet = (value: CryptoKey | Promise<CryptoKey>) => {
        if (!derivedKeys.has(cacheKey) && derivedKeys.size >= MAX_DERIVED_KEYS) {
            const oldest = derivedKeys.keys().next().value
            if (oldest !== undefined) derivedKeys.delete(oldest)
        }
        derivedKeys.set(cacheKey, value)
    }
    if (isWorkersRuntime()) {
        const key = await derive()
        cacheSet(key)
        return key
    }
    const pending = derive().then(
        (key) => {
            if (derivedKeys.get(cacheKey) === pending) derivedKeys.set(cacheKey, key)
            return key
        },
        (error: unknown) => {
            if (derivedKeys.get(cacheKey) === pending) derivedKeys.delete(cacheKey)
            throw error
        },
    )
    cacheSet(pending)
    return pending
}
async function sealJson(payload: unknown, secret: string, info: string): Promise<string> {
    const key = await deriveAesGcmKey(secret, info)
    const iv = randomBytes(12)
    const plaintext = encoder.encode(JSON.stringify(payload))
    const encrypted = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext))
    const combined = new Uint8Array(iv.length + encrypted.length)
    combined.set(iv, 0)
    combined.set(encrypted, iv.length)
    return bytesToBase64Url(combined)
}
async function openJson(raw: string | undefined, secret: string, info: string, maxLength: number): Promise<unknown> {
    if (!raw || raw.length > maxLength || !/^[\w-]+$/.test(raw)) return undefined
    const bytes = base64UrlToBytes(raw)
    if (!bytes || bytes.length <= 28) return undefined
    try {
        const key = await deriveAesGcmKey(secret, info)
        const iv = bytes.slice(0, 12)
        const ciphertext = bytes.slice(12)
        const plaintext = await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext)
        return JSON.parse(decoder.decode(plaintext)) as unknown
    } catch {
        return undefined
    }
}

export function cookieValue(request: Request, name = sessionCookie): string | undefined {
    const values = (request.headers.get("cookie") ?? "")
        .split(";")
        .map((value) => value.trim())
        .filter((value) => value.startsWith(`${name}=`))
    return values.length === 1 ? values[0]!.slice(name.length + 1) : undefined
}
/** Fast check before reading runtime config or contacting Convex: true only when a non-empty session cookie is present */
export function hasSessionCookie(request: Request): boolean {
    return Boolean(cookieValue(request, `__Host-${sessionCookie}`) || cookieValue(request, sessionCookie))
}
// A TLS-terminating proxy reaches the server over plain HTTP, and the server trusts no forwarded headers, so a request URL
// reads http: behind it. Only its host is compared. The browser's Origin header still has to match the origin in full
const sameHost = (request: Request, origin: string) => new URL(request.url).host === new URL(origin).host
export function sameOrigin(request: Request, origin: string): boolean {
    const fetchSite = request.headers.get("sec-fetch-site")
    if (fetchSite !== null && fetchSite !== "same-origin") return false
    return sameHost(request, origin) && request.headers.get("origin") === origin
}
function cookie(config: AuthConfig, name: string, value: string, maxAge: number): string {
    return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttpsOrigin(config.origin) ? "; Secure" : ""}`
}
/**
 * The Fluxer refresh token, the access token's end, the session it belongs to and that session's latest end. The web server
 * encrypts it into a cookie that browser scripts cannot read and that the browser sends only to the session refresh
 */
interface RefreshState {
    refreshToken: string
    accessExpiresAt: number
    session: string
    until: number
}
interface HandshakeState {
    state: string
    verifier: string
    issuedAt: number
    returnTo: string
}
/** How many sign-ins one browser can have open, such as two tabs of the same verification link */
const maxHandshakes = 4
// Browsers keep a cookie only while its name and value together stay within 4096 bytes, so that is the only bound on a refresh
// token: One whose encrypted state does not fit gets no cookie, and the session then ends when its access token does
const maxCookieValue = (name: string) => 4096 - `${name}=`.length
async function refreshCookieHeader(config: AuthConfig, state: RefreshState | undefined, now: number): Promise<string> {
    const name = refreshCookieName(config.origin)
    const maxValue = maxCookieValue(name)
    let value = "",
        maxAge = 0
    if (state) {
        const sealed = await sealJson(state, config.sessionSecret, REFRESH_KEY_INFO)
        // A rotated token that does not fit replaced the stored one at Fluxer, so the cookie is cleared rather than kept
        if (sealed.length <= maxValue) {
            value = sealed
            maxAge = Math.max(0, Math.floor((state.until - now) / 1000))
        }
    }
    return `${name}=${value}; Path=/api/session; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${isHttpsOrigin(config.origin) ? "; Secure" : ""}`
}
async function openRefreshCookie(raw: string | undefined, config: AuthConfig): Promise<RefreshState | undefined> {
    const name = refreshCookieName(config.origin)
    const parsed = (await openJson(raw, config.sessionSecret, REFRESH_KEY_INFO, maxCookieValue(name))) as
        Partial<RefreshState> | undefined
    if (!parsed || typeof parsed !== "object") return undefined
    return refreshToken(parsed.refreshToken) &&
        Number.isSafeInteger(parsed.accessExpiresAt) &&
        typeof parsed.session === "string" &&
        Number.isSafeInteger(parsed.until)
        ? (parsed as RefreshState)
        : undefined
}
/** The open sign-ins of this browser, newest last. All of them share one cookie */
async function openHandshakes(raw: string | undefined, config: AuthConfig): Promise<HandshakeState[] | undefined> {
    const name = handshakeCookieName(config.origin)
    const parsed = await openJson(raw, config.sessionSecret, HANDSHAKE_KEY_INFO, maxCookieValue(name))
    if (!parsed || typeof parsed !== "object") return undefined
    // A sign-in that began before an update holds one alone
    return (Array.isArray(parsed) ? parsed : [parsed]).filter(
        (row): row is HandshakeState =>
            typeof row?.state === "string" &&
            typeof row.verifier === "string" &&
            typeof row.issuedAt === "number" &&
            typeof row.returnTo === "string",
    )
}
async function handshakeCookieHeader(config: AuthConfig, handshakes: readonly HandshakeState[]): Promise<string> {
    const name = handshakeCookieName(config.origin)
    if (!handshakes.length) return cookie(config, name, "", 0)
    const sealed = await sealJson(handshakes, config.sessionSecret, HANDSHAKE_KEY_INFO)
    return sealed.length > maxCookieValue(name) && handshakes.length > 1
        ? handshakeCookieHeader(config, handshakes.slice(1))
        : cookie(config, name, sealed, maxHandshakeAge / 1000)
}
const refreshToken = (value: unknown): value is string =>
    typeof value === "string" && value.length > 0 && !/\s/.test(value)
const expiresIn = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
/** Keep the cookie, defer to an in-flight Worker refresh, store this state in it, or clear it */
type RefreshOutcome = { keep: true } | { wait: true } | { state: RefreshState } | { clear: true }
// One refresh per refresh token in this process. Fluxer replaces the refresh token on use, so a second request with the
// same cookie shares the first one's outcome, also when it arrives within a minute after the first finished. On
// Cloudflare Workers only settled outcomes and an in-flight lock timestamp are shared, so no request ever awaits another
// request's fetch or double-redeems a single-use refresh token
const refreshes = new Map<
    string,
    { outcome?: Promise<RefreshOutcome>; settled?: RefreshOutcome; settledAt?: number; inFlightSince?: number }
>()
const sharedRefreshMs = 60 * 1000
const workersRefreshLockMs = 60 * 1000

function safeReturnTo(value: string | null): string {
    if (!value || value === "/" || value.length > 300) return "/"
    if (/^\/verify\?token=[a-f0-9]{32}$/.test(value)) return value
    // A dashboard section path, so signing in again returns to the same server and section, and to the form a link led to
    if (!value.includes("?")) {
        const path = value.split("#", 1)[0]!,
            location = dashboardLocationFromPath(path)
        if (location) return dashboardHref({ ...location, target: value.slice(path.length + 1) })
    }
    // Legacy query-parameter dashboard links normalize to the matching path route
    if (/^\/\?(?:server=[1-9]\d{0,18}(?:&section=[a-z]{1,16})?|section=[a-z]{1,16})$/.test(value)) {
        const raw = Object.fromEntries(new URLSearchParams(value.slice(2)))
        if (raw.section === undefined || isSectionId(raw.section)) return dashboardHref(dashboardSearch(raw))
    }
    return "/"
}
function withAuthError(returnTo: string | null, error: AuthError): string {
    const [target = "/", form] = safeReturnTo(returnTo).split("#")
    return `${target}${target.includes("?") ? "&" : "?"}authError=${error}${form ? `#${form}` : ""}`
}
/** Where a sign-in goes that cannot start: Back to the page it came from, which says why */
export const refusedSignIn = (request: Request, error: AuthError) =>
    withAuthError(new URL(request.url).searchParams.get("returnTo"), error)

/** Detects Cloudflare Workers (workerd) where awaiting another request's in-flight I/O Promise throws */
export function isWorkersRuntime(): boolean {
    return (
        (typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers") ||
        (typeof (globalThis as { __env__?: unknown }).__env__ === "object" &&
            (globalThis as { __env__?: unknown }).__env__ !== null)
    )
}

interface DiscoveryCacheEntry {
    api?: string
    expiresAt: number
    inFlight?: Promise<string>
}
let discoveryCache = new WeakMap<typeof fetch, DiscoveryCacheEntry>()
/** Clears cached provider discovery documents, mainly for deterministic tests */
export function clearProviderDiscoveryCache(): void {
    discoveryCache = new WeakMap<typeof fetch, DiscoveryCacheEntry>()
}
const HOSTED_DISCOVERY_ORIGIN = "https://fluxer.com"
const ALLOWED_DISCOVERY_REDIRECT_ORIGINS = ["https://fluxer.com", "https://api.fluxer.app"] as const

function validatedFluxerApi(raw: string): string | undefined {
    if (raw === "https://fluxer.com/api" || raw === "https://fluxer.com/api/") return "https://fluxer.com/api"
    if (raw === "https://api.fluxer.app" || raw === "https://api.fluxer.app/") return "https://api.fluxer.app"
    return undefined
}

/** Sends a fetch request without following redirects, compatible with Cloudflare Workers where redirect: "error" requires a compatibility flag */
async function fetchNoRedirect(
    fetcher: typeof fetch,
    input: string | URL | Request,
    init: Omit<RequestInit, "redirect"> = {},
): Promise<Response> {
    const response = await fetcher(input, { ...init, redirect: "manual" })
    if (response.status >= 300 && response.status < 400) {
        throw new TypeError(`Unexpected redirect response (${response.status})`)
    }
    return response
}

async function fetchProviderDiscovery(fetcher: typeof fetch): Promise<string> {
    const result = await discoverEdgeInstance(HOSTED_DISCOVERY_ORIGIN, {
        fetch: (url, init) => fetcher(url, init),
        timeoutMs: 5000,
        maxRedirects: 1,
        allowedRedirectOrigins: ALLOWED_DISCOVERY_REDIRECT_ORIGINS,
    })
    if (!result.ok) throw new Error("Provider discovery unavailable")
    const validated = validatedFluxerApi(result.data.endpoints.apiPublic)
    if (!validated) throw new Error("Provider discovery unavailable")
    return validated
}
export async function discoverProvider(fetcher: typeof fetch, now: () => number = Date.now): Promise<string> {
    const existing = discoveryCache.get(fetcher)
    if (existing?.api !== undefined && now() < existing.expiresAt) return existing.api
    const workers = isWorkersRuntime()
    if (!workers && existing?.inFlight) return existing.inFlight
    const cache = discoveryCache
    if (workers) {
        const api = await fetchProviderDiscovery(fetcher)
        if (cache === discoveryCache) cache.set(fetcher, { api, expiresAt: now() + PROVIDER_DISCOVERY_TTL_MS })
        return api
    }
    const pending = fetchProviderDiscovery(fetcher).then(
        (api) => {
            if (cache === discoveryCache) cache.set(fetcher, { api, expiresAt: now() + PROVIDER_DISCOVERY_TTL_MS })
            return api
        },
        (error: unknown) => {
            if (cache === discoveryCache && cache.get(fetcher)?.inFlight === pending) cache.delete(fetcher)
            throw error
        },
    )
    cache.set(fetcher, { expiresAt: 0, inFlight: pending })
    return pending
}
// The backend refused the session itself, so it has ended
const ended = (error: unknown) =>
    error instanceof ConvexError &&
    typeof error.data === "object" &&
    error.data !== null &&
    "status" in error.data &&
    (error.data.status === 401 || error.data.status === 403)
export function clearSessionCookieHeaders(origin: string): [string, string] {
    const secure = isHttpsOrigin(origin) ? "; Secure" : ""
    return [
        `${sessionCookieName(origin)}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
        `${refreshCookieName(origin)}=; Path=/api/session; HttpOnly; SameSite=Strict; Max-Age=0${secure}`,
    ]
}
function signedOut(config: Pick<AuthConfig, "origin">): Headers {
    const headers = new Headers()
    for (const value of clearSessionCookieHeaders(config.origin)) headers.append("Set-Cookie", value)
    return headers
}

export function createDefaultAuthRateLimiters(): AuthRateLimiters {
    return {
        auth: createSlidingWindowRateLimiter({ limit: 30, windowMs: 60_000 }),
        api: createSlidingWindowRateLimiter({ limit: 120, windowMs: 60_000 }),
    }
}

export interface SessionPeekDependencies {
    config: Pick<AuthConfig, "origin" | "clientId" | "convexUrl" | "trustProxy" | "turnstileSiteConfigured">
    now: () => number
    peek: (sessionToken: string, signal?: AbortSignal) => Promise<DashboardSessionPeek>
    rateLimiters?: Pick<AuthRateLimiters, "api"> | undefined
    timeoutMs?: number | undefined
    signal?: AbortSignal | undefined
}
export interface SessionPeekResult {
    bootstrap: SessionBootstrap
    clearCookies?: readonly string[] | undefined
}

/** Read-only SSR session bootstrap: validates token shape, cookie prefix, host, rate limit, timeout, and fail-closed clientToken */
export async function peekSessionBootstrapWithCookies(
    request: Request,
    deps: SessionPeekDependencies,
): Promise<SessionPeekResult> {
    const { config } = deps
    const token = cookieValue(request, sessionCookieName(config.origin))
    if (!token) return { bootstrap: { status: "unauthenticated" } }
    if (!sameHost(request, config.origin)) return { bootstrap: { status: "unknown" } }
    if (!SESSION_TOKEN_PATTERN.test(token)) {
        return {
            bootstrap: { status: "unauthenticated" },
            clearCookies: clearSessionCookieHeaders(config.origin),
        }
    }
    const limiter = deps.rateLimiters?.api
    if (limiter) {
        const now = deps.now()
        const ip = clientIpKey(request, config.trustProxy)
        if (ip && !limiter.check(`api:ip:${ip}`, now).allowed) return { bootstrap: { status: "unknown" } }
        const sessionCheck = limiter.check(`api:session:${await sessionHash(token)}`, now)
        if (!sessionCheck.allowed) return { bootstrap: { status: "unknown" } }
    }
    if (deps.signal?.aborted) return { bootstrap: { status: "unknown" } }
    const timeoutMs = deps.timeoutMs ?? DEFAULT_SSR_PEEK_TIMEOUT_MS
    const controller = new AbortController()
    const onParentAbort = () => controller.abort(deps.signal?.reason)
    deps.signal?.addEventListener("abort", onParentAbort, { once: true })
    let resolveAbort!: () => void
    const aborted = new Promise<undefined>((resolve) => {
        resolveAbort = () => resolve(undefined)
    })
    const onAbort = () => resolveAbort()
    controller.signal.addEventListener("abort", onAbort, { once: true })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
        timer = setTimeout(() => {
            controller.abort(new DOMException("SSR session peek timed out", "TimeoutError"))
        }, timeoutMs)
        const peekPromise = Promise.resolve()
            .then(() => deps.peek(token, controller.signal))
            .catch(() => undefined)
        const peeked = await Promise.race([peekPromise, aborted])
        if (!peeked || controller.signal.aborted) return { bootstrap: { status: "unknown" } }
        if (peeked.status === "invalid") {
            return {
                bootstrap: { status: "unauthenticated" },
                clearCookies: clearSessionCookieHeaders(config.origin),
            }
        }
        if (peeked.status !== "active") return { bootstrap: { status: "unknown" } }
        const { clientToken, ...publicSession } = peeked.session
        // Browser scripts receive only the short-lived client capability, never the HttpOnly cookie token
        if (typeof clientToken !== "string" || !clientToken || clientToken === token) {
            return { bootstrap: { status: "unknown" } }
        }
        const leaseRemainingMs =
            typeof peeked.leaseRemainingMs === "number" && Number.isFinite(peeked.leaseRemainingMs)
                ? Math.max(0, peeked.leaseRemainingMs)
                : typeof peeked.session.leaseRemainingMs === "number" &&
                    Number.isFinite(peeked.session.leaseRemainingMs)
                  ? Math.max(0, peeked.session.leaseRemainingMs)
                  : Math.max(0, peeked.session.expiresAt - deps.now())
        const session: WebSession = {
            ...publicSession,
            sessionToken: clientToken,
            convexUrl: config.convexUrl,
            ...(config.turnstileSiteConfigured ? { turnstileSiteConfigured: true } : {}),
            leaseRemainingMs,
            ...(peeked.session.mode === "multi" ? { inviteUrl: inviteUrl(config.clientId) } : {}),
        }
        return { bootstrap: { status: "authenticated", session, leaseRemainingMs } }
    } catch {
        return { bootstrap: { status: "unknown" } }
    } finally {
        if (timer !== undefined) clearTimeout(timer)
        deps.signal?.removeEventListener("abort", onParentAbort)
        controller.signal.removeEventListener("abort", onAbort)
        if (!controller.signal.aborted) controller.abort()
    }
}

export function createAuthHandlers(deps: AuthDependencies) {
    const { config, fetch: fetcher } = deps
    const limiters = deps.rateLimiters ?? createDefaultAuthRateLimiters()
    const baseHeaders = apiSecurityHeaders(config.origin)
    const json = (data: unknown, status = 200, extra: HeadersInit = {}) => {
        const headers = new Headers(baseHeaders)
        new Headers(extra).forEach((value, name) => headers.append(name, value))
        return Response.json(data, { status, headers })
    }
    const redirect = (location: string, cookies: string[]) => {
        const headers = new Headers({ ...baseHeaders, Location: location })
        for (const value of cookies) headers.append("Set-Cookie", value)
        return new Response(null, { status: 303, headers })
    }
    const tooMany = (retryAfterSeconds: number) =>
        json({ error: "Too many requests. Try again shortly" }, 429, { "Retry-After": String(retryAfterSeconds) })
    async function enforceRateLimit(
        bucket: keyof AuthRateLimiters,
        request: Request,
        sessionToken?: string,
    ): Promise<Response | undefined> {
        const now = deps.now()
        const limiter = limiters[bucket]
        const ip = clientIpKey(request, config.trustProxy)
        if (ip) {
            const ipCheck = limiter.check(`${bucket}:ip:${ip}`, now)
            if (!ipCheck.allowed) return tooMany(ipCheck.retryAfterSeconds)
        }
        if (sessionToken) {
            const sessionCheck = limiter.check(`${bucket}:session:${await sessionHash(sessionToken)}`, now)
            if (!sessionCheck.allowed) return tooMany(sessionCheck.retryAfterSeconds)
        }
        return undefined
    }
    // Asks Fluxer for a new access token and hands it to the backend. An outcome that is not known is never repeated
    async function renewAccess(sessionToken: string, state: RefreshState): Promise<RefreshOutcome> {
        let api: string
        try {
            api = await discoverProvider(fetcher, deps.now)
        } catch {
            // Nothing was sent yet, so the refresh token is unspent and a later call tries again
            return { keep: true }
        }
        let data: { access_token?: unknown; token_type?: unknown; refresh_token?: unknown; expires_in?: unknown }
        try {
            const response = await fetchNoRedirect(fetcher, `${api}/v1/oauth2/token`, {
                method: "POST",
                signal: AbortSignal.timeout(10000),
                headers: { "Content-Type": "application/x-www-form-urlencoded" },
                body: new URLSearchParams({
                    grant_type: "refresh_token",
                    client_id: config.clientId,
                    client_secret: config.clientSecret,
                    refresh_token: state.refreshToken,
                }),
            })
            if (response.status === 400) {
                const body = (await response.json().catch(() => ({}))) as { error?: unknown }
                // Fluxer no longer accepts this refresh token, so the session ends when its access token does
                if (body.error === "invalid_grant") return { clear: true }
            }
            // A gateway error or timeout may come after Fluxer already replaced the token, so like a lost answer it is not sent again
            if (response.status === 502 || response.status === 504) return { clear: true }
            // Fluxer answered without issuing a token, so the refresh token is unspent
            if (!response.ok) return { keep: true }
            data = (await response.json()) as typeof data
        } catch {
            // Fluxer may have replaced the refresh token without the answer arriving. Sending the old one again would
            // replay it, so the session ends when its access token does
            return { clear: true }
        }
        if (
            typeof data.access_token !== "string" ||
            typeof data.token_type !== "string" ||
            data.token_type.toLowerCase() !== "bearer" ||
            !expiresIn(data.expires_in)
        )
            return { clear: true }
        const next = refreshToken(data.refresh_token) ? data.refresh_token : state.refreshToken
        try {
            await deps.rotate(sessionToken, data.access_token)
        } catch (error) {
            if (ended(error)) return { clear: true }
            // The backend still holds the old access token, so the next session call renews again with the new refresh token
            return { state: { ...state, refreshToken: next } }
        }
        return {
            state: { ...state, refreshToken: next, accessExpiresAt: deps.now() + data.expires_in * 1000 },
        }
    }
    // Asks Fluxer to end the refresh token at sign-out. The session has already ended and the browser drops the cookie, so a
    // failure leaves only a token no one holds
    async function revoke(refreshToken: string): Promise<void> {
        try {
            const api = await discoverProvider(fetcher, deps.now)
            const oauth = createEdgeOAuthClient({
                clientId: config.clientId,
                clientSecret: config.clientSecret,
                apiBaseUrl: `${api}/v1`,
                timeoutMs: 5000,
                fetch: (url, init) => fetcher(url, init),
            })
            await oauth.revokeToken({ token: refreshToken, tokenTypeHint: "refresh_token" })
        } catch {}
    }
    async function sharedRenewal(sessionToken: string, state: RefreshState): Promise<RefreshOutcome> {
        const now = deps.now()
        for (const [key, entry] of refreshes)
            if (
                (entry.settledAt !== undefined && now - entry.settledAt > sharedRefreshMs) ||
                (entry.inFlightSince !== undefined && now - entry.inFlightSince > workersRefreshLockMs)
            )
                refreshes.delete(key)
        const key = await sessionHash(`${state.session} ${state.refreshToken}`),
            found = refreshes.get(key)
        if (isWorkersRuntime()) {
            if (found?.settled) return found.settled
            // Another request in this isolate is already redeeming this single-use refresh token: leave the cookie
            // untouched so the in-flight request sets the rotated cookie without a concurrent replay clearing it
            if (found?.inFlightSince !== undefined && now - found.inFlightSince < workersRefreshLockMs)
                return { wait: true }
            refreshes.set(key, { inFlightSince: now })
            try {
                const settled = await renewAccess(sessionToken, state)
                const latest = refreshes.get(key)
                if (latest?.settled && "state" in latest.settled && !("state" in settled)) return latest.settled
                refreshes.set(key, { settled, settledAt: deps.now() })
                return settled
            } catch (error) {
                if (refreshes.get(key)?.inFlightSince === now) refreshes.delete(key)
                throw error
            }
        }
        if (found?.settled) return found.settled
        if (found?.outcome) return found.outcome
        const entry: { outcome?: Promise<RefreshOutcome>; settled?: RefreshOutcome; settledAt?: number } = {}
        entry.outcome = renewAccess(sessionToken, state).then((settled) => {
            entry.settled = settled
            entry.settledAt = deps.now()
            return settled
        })
        refreshes.set(key, entry)
        return entry.outcome
    }
    return {
        async begin(request: Request): Promise<Response> {
            if (await enforceRateLimit("auth", request)) return redirect(refusedSignIn(request, "busy"), [])
            // Fluxer sends people back to the dashboard's own address only, so the sign-in goes on there
            if (!sameHost(request, config.origin))
                return redirect(config.origin + refusedSignIn(request, "address"), [])
            const state = createOAuthState()
            const pkce = createPkcePair()
            const returnTo = safeReturnTo(new URL(request.url).searchParams.get("returnTo"))
            const now = deps.now()
            const open = await openHandshakes(cookieValue(request, handshakeCookieName(config.origin)), config)
            const handshakes = [
                ...(open ?? []).filter((other) => now - other.issuedAt <= maxHandshakeAge).slice(1 - maxHandshakes),
                { state, verifier: pkce.verifier, returnTo, issuedAt: now },
            ]
            try {
                const api = await discoverProvider(fetcher, deps.now)
                const oauth = createEdgeOAuthClient({
                    clientId: config.clientId,
                    webappUrl: api === "https://fluxer.com/api" ? HOSTED_DISCOVERY_ORIGIN : `${api}/v1`,
                })
                const location = oauth.authorizeUrl({
                    redirectUri: `${config.origin}/auth/fluxer/callback`,
                    scopes: [OAuthScopes.Identify, OAuthScopes.Guilds],
                    state,
                    codeChallenge: pkce.challenge,
                })
                return redirect(location, [await handshakeCookieHeader(config, handshakes)])
            } catch (error) {
                console.error("OAuth sign-in discovery failed", {
                    errorName: error instanceof Error ? error.name : typeof error,
                })
                return redirect(withAuthError(returnTo, "unavailable"), [])
            }
        },
        async callback(request: Request): Promise<Response> {
            if (await enforceRateLimit("auth", request)) return redirect("/?authError=busy", [])
            const rawHandshake = cookieValue(request, handshakeCookieName(config.origin))
            const handshakes = await openHandshakes(rawHandshake, config)
            const params = new URL(request.url).searchParams
            const returnedState = params.get("state")
            const handshake = handshakes?.find((open) => constantTimeEqualString(returnedState ?? "", open.state))
            // Another tab's sign-in stays open
            const clear = await handshakeCookieHeader(config, handshakes?.filter((open) => open !== handshake) ?? [])
            const nowAtCallback = deps.now()
            const stateFailure = !sameHost(request, config.origin)
                ? "host_mismatch"
                : !rawHandshake
                  ? "missing_cookie"
                  : !handshakes?.length
                    ? "invalid_cookie"
                    : returnedState === null
                      ? "missing_state"
                      : !handshake
                        ? "state_mismatch"
                        : handshake.issuedAt - nowAtCallback > 5000
                          ? "clock_skew"
                          : nowAtCallback - handshake.issuedAt > maxHandshakeAge
                            ? "expired"
                            : undefined
            if (stateFailure || !handshake) {
                console.error("OAuth callback state check failed", { reason: stateFailure ?? "invalid_cookie" })
                return redirect("/?authError=state", [clear])
            }
            const code = params.get("code")
            const providerError = params.get("error")
            if (params.has("error") || !code || code.length > 256) {
                console.error("OAuth callback denied", {
                    reason: params.has("error") ? "provider_error" : !code ? "missing_code" : "code_too_long",
                    ...(providerError
                        ? { providerError: providerError.replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 64) }
                        : {}),
                })
                return redirect(withAuthError(handshake.returnTo, "denied"), [clear])
            }
            let stage = "discovery"
            try {
                const api = await discoverProvider(fetcher, deps.now)
                stage = "token_exchange"
                const response = await fetchNoRedirect(fetcher, `${api}/v1/oauth2/token`, {
                    method: "POST",
                    signal: AbortSignal.timeout(10000),
                    headers: { "Content-Type": "application/x-www-form-urlencoded" },
                    body: new URLSearchParams({
                        grant_type: "authorization_code",
                        client_id: config.clientId,
                        client_secret: config.clientSecret,
                        code,
                        redirect_uri: `${config.origin}/auth/fluxer/callback`,
                        code_verifier: handshake.verifier,
                    }),
                })
                if (!response.ok) {
                    const errorBody = (await response
                        .clone()
                        .json()
                        .catch(() => ({}))) as { error?: unknown; code?: unknown }
                    const oauthError =
                        typeof errorBody.error === "string"
                            ? errorBody.error.replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 64)
                            : undefined
                    const apiCode =
                        typeof errorBody.code === "string" || typeof errorBody.code === "number"
                            ? String(errorBody.code)
                                  .replace(/[^a-zA-Z0-9_.-]/g, "")
                                  .slice(0, 64)
                            : undefined
                    if (response.status === 401 || (response.status === 400 && oauthError === "invalid_client"))
                        throw new ClientMismatch()
                    console.error("OAuth token exchange rejected", {
                        status: response.status,
                        ...(oauthError ? { oauthError } : {}),
                        ...(apiCode ? { apiCode } : {}),
                    })
                    throw new LoggedAuthError("Sign-in unavailable")
                }
                stage = "token_parse"
                const data = (await response.json()) as {
                    access_token?: unknown
                    token_type?: unknown
                    scope?: unknown
                    refresh_token?: unknown
                    expires_in?: unknown
                }
                if (
                    typeof data.access_token !== "string" ||
                    typeof data.token_type !== "string" ||
                    data.token_type.toLowerCase() !== "bearer" ||
                    typeof data.scope !== "string"
                ) {
                    console.error("OAuth token response had unexpected shape", {
                        hasAccessToken: typeof data.access_token === "string",
                        tokenType:
                            typeof data.token_type === "string" ? data.token_type.slice(0, 32) : typeof data.token_type,
                        scopeType: typeof data.scope,
                    })
                    throw new LoggedAuthError("Sign-in unavailable")
                }
                const scopes = data.scope.split(/\s+/)
                if (!["identify", "guilds"].every((scope) => scopes.includes(scope))) {
                    console.error("OAuth token response missing required scopes", {
                        grantedScopes: scopes.filter((scope) => /^[a-z0-9_.-]{1,32}$/i.test(scope)).slice(0, 10),
                    })
                    throw new LoggedAuthError("Sign-in unavailable")
                }
                stage = "admit"
                const session = await deps.admit(data.access_token),
                    now = deps.now()
                // Without a refresh token the session ends when the access token stops working
                const refresh =
                    refreshToken(data.refresh_token) && expiresIn(data.expires_in)
                        ? {
                              refreshToken: data.refresh_token,
                              accessExpiresAt: now + data.expires_in * 1000,
                              session: await sessionHash(session.sessionToken),
                              until: now + sessionAge * 1000,
                          }
                        : undefined
                return redirect(safeReturnTo(handshake.returnTo), [
                    clear,
                    cookie(config, sessionCookieName(config.origin), session.sessionToken, sessionAge),
                    await refreshCookieHeader(config, refresh, now),
                ])
            } catch (error) {
                // A client secret of another application than the deployment's FLUXER_CLIENT_ID is an operator problem, not a retryable outage
                if (
                    error instanceof ClientMismatch ||
                    (error instanceof ConvexError &&
                        (error.data as { code?: unknown } | null)?.code === "OAUTH_CLIENT_MISMATCH")
                ) {
                    console.error(
                        "Fluxer refused the sign-in for this application. Set FLUXER_CLIENT_SECRET to the secret of the Convex deployment's FLUXER_CLIENT_ID application",
                    )
                    return redirect(withAuthError(handshake.returnTo, "configuration"), [clear])
                }
                if (!(error instanceof LoggedAuthError)) {
                    if (error instanceof ConvexError) {
                        const data = error.data as { status?: unknown; code?: unknown } | null
                        console.error("OAuth sign-in admit rejected", {
                            stage,
                            ...(typeof data?.status === "number" ? { status: data.status } : {}),
                            ...(typeof data?.code === "string" ? { code: data.code.slice(0, 64) } : {}),
                        })
                    } else {
                        console.error("OAuth callback failed", {
                            stage,
                            errorName: error instanceof Error ? error.name : typeof error,
                        })
                    }
                }
                return redirect(withAuthError(handshake.returnTo, "unavailable"), [clear])
            }
        },
        async session(request: Request): Promise<Response> {
            const token = cookieValue(request, sessionCookieName(config.origin))
            const limited = await enforceRateLimit("api", request, token)
            if (limited) return limited
            if (!sameOrigin(request, config.origin)) return json({ error: "Invalid website origin" }, 403)
            if (!token) return json({ user: null }, 401)
            const headers = new Headers(),
                state = await openRefreshCookie(cookieValue(request, refreshCookieName(config.origin)), config),
                now = deps.now()
            // A refresh cookie of another session or past its session's end is ignored
            if (
                state &&
                state.session === (await sessionHash(token)) &&
                state.until > now &&
                state.accessExpiresAt - now < refreshMargin
            ) {
                const outcome = await sharedRenewal(token, state)
                if ("wait" in outcome) {
                    const retryHeaders = new Headers({ "Retry-After": "1" })
                    return json({ error: "Sign-in is refreshing. Try again" }, 503, retryHeaders)
                }
                if (!("keep" in outcome)) {
                    headers.append(
                        "Set-Cookie",
                        await refreshCookieHeader(config, "state" in outcome ? outcome.state : undefined, deps.now()),
                    )
                }
            }
            try {
                const session = await deps.refresh(token)
                const { clientToken, ...publicSession } = session
                // Browser scripts receive only the short-lived client capability, never the HttpOnly cookie token
                if (typeof clientToken !== "string" || !clientToken || clientToken === token) {
                    return json({ error: "Session refresh unavailable. Try again" }, 503, headers)
                }
                const leaseRemainingMs =
                    typeof session.leaseRemainingMs === "number" && Number.isFinite(session.leaseRemainingMs)
                        ? Math.max(0, session.leaseRemainingMs)
                        : Math.max(0, session.expiresAt - deps.now())
                // Multi mode offers the bot invite. Single mode serves only its configured server
                return json(
                    {
                        ...publicSession,
                        sessionToken: clientToken,
                        convexUrl: config.convexUrl,
                        ...(config.turnstileSiteConfigured ? { turnstileSiteConfigured: true } : {}),
                        leaseRemainingMs,
                        ...(session.mode === "multi" ? { inviteUrl: inviteUrl(config.clientId) } : {}),
                    },
                    200,
                    headers,
                )
            } catch (error) {
                if (ended(error)) return json({ error: "Session expired. Sign in again" }, 401, signedOut(config))
                return json({ error: "Session refresh unavailable. Try again" }, 503, headers)
            }
        },
        async logout(request: Request): Promise<Response> {
            const token = cookieValue(request, sessionCookieName(config.origin))
            const limited = await enforceRateLimit("api", request, token)
            if (limited) return limited
            if (!sameOrigin(request, config.origin)) return json({ error: "Invalid website origin" }, 403)
            if (token) {
                try {
                    await deps.logout(token, new URL(request.url).searchParams.has("everywhere"))
                } catch {
                    return json({ error: "Sign-out failed. Try again" }, 503)
                }
                const state = await openRefreshCookie(cookieValue(request, refreshCookieName(config.origin)), config)
                if (state && state.session === (await sessionHash(token))) await revoke(state.refreshToken)
            }
            return json({ signedOut: true }, 200, signedOut(config))
        },
    }
}
