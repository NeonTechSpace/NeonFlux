import { ConvexHttpClient } from "convex/browser"
import { ConvexError } from "convex/values"
import type { DashboardWebConfig } from "@neonflux/backend/dashboard-contracts"
import { dashboardApi } from "../dashboard-api.ts"
import {
    createAuthHandlers,
    createDefaultAuthRateLimiters,
    DEFAULT_SSR_PEEK_TIMEOUT_MS,
    hasSessionCookie,
    isWorkersRuntime,
    peekSessionBootstrapWithCookies,
    refusedSignIn,
    type AuthConfig,
    type SessionPeekResult,
} from "./auth.ts"
import { parseTrustProxyMode, type TrustProxyMode } from "./rate-limit.ts"
import { apiSecurityHeaders } from "./security-headers.ts"

/** On Cloudflare Workers, default TRUST_PROXY to "cloudflare" unless configured explicitly so IP rate limiting stays active */
function resolveTrustProxy(env: Readonly<Record<string, string | undefined>>, workersDefault = false): TrustProxyMode {
    if (env.TRUST_PROXY !== undefined) return parseTrustProxyMode(env.TRUST_PROXY)
    return workersDefault ? "cloudflare" : false
}

/** The web server's own settings. The Convex deployment owns the website origin and the OAuth application ID */
interface WebSettings {
    convexUrl: string
    clientSecret: string
    sessionSecret: string
    turnstileSiteKey: string
    trustProxy: TrustProxyMode
}
/** Reads the web environment. Problems name variables, never their values */
export function readWebSettings(
    env: Readonly<Record<string, string | undefined>>,
    options: { workersRuntime?: boolean } = {},
): {
    settings?: WebSettings
    problems: string[]
} {
    const value = (name: string) => env[name]?.trim() ?? ""
    const convexUrl = value("CONVEX_URL"),
        clientSecret = value("FLUXER_CLIENT_SECRET"),
        sessionSecret = value("WEB_SESSION_SECRET")
    const problems = [
        ...(URL.canParse(convexUrl) ? [] : ["Set CONVEX_URL to the Convex deployment URL"]),
        ...(clientSecret ? [] : ["Set FLUXER_CLIENT_SECRET to the Fluxer OAuth client secret"]),
        ...(sessionSecret.length >= 32 ? [] : ["Set WEB_SESSION_SECRET to at least 32 random bytes"]),
    ]
    return {
        ...(problems.length
            ? {}
            : {
                  settings: {
                      convexUrl,
                      clientSecret,
                      sessionSecret,
                      turnstileSiteKey: value("TURNSTILE_SITE_KEY"),
                      trustProxy: resolveTrustProxy(env, options.workersRuntime ?? false),
                  },
              }),
        problems,
    }
}

const RUNTIME_ENV_KEYS = [
    "CONVEX_URL",
    "FLUXER_CLIENT_SECRET",
    "WEB_SESSION_SECRET",
    "TURNSTILE_SITE_KEY",
    "TRUST_PROXY",
    "NEONFLUX_WEBSITE_URL",
] as const

/** Reads string environment variables from Node process.env and Cloudflare Workers request env bindings */
export function runtimeEnv(): Readonly<Record<string, string | undefined>> {
    const combined: Record<string, string | undefined> = {}
    const procEnv = typeof process !== "undefined" ? process.env : undefined
    const cfRaw = (globalThis as { __env__?: unknown }).__env__
    const cfEnv = cfRaw && typeof cfRaw === "object" ? (cfRaw as Record<string, unknown>) : undefined
    for (let index = 0; index < RUNTIME_ENV_KEYS.length; index++) {
        const key = RUNTIME_ENV_KEYS[index]!
        const cfVal = cfEnv ? cfEnv[key] : undefined
        if (typeof cfVal === "string") {
            combined[key] = cfVal
            continue
        }
        const procVal = procEnv ? procEnv[key] : undefined
        if (typeof procVal === "string") combined[key] = procVal
    }
    return combined
}

type ResolvedDeployment = DashboardWebConfig & { websiteUrl: string }

let loggedProblemsKey: string | undefined
// Cache only resolved plain deployment config keyed by CONVEX_URL, never an in-flight Promise or shared HTTP client,
// so Cloudflare Workers isolates pick up rotated secrets/bindings immediately and never share I/O across requests
let cachedDeployment: { convexUrl: string; deployment: ResolvedDeployment } | undefined

/** Clears cached deployment metadata, mainly for deterministic tests */
export function resetWebRuntimeCache(): void {
    loggedProblemsKey = undefined
    cachedDeployment = undefined
}

function currentSettings(): WebSettings | undefined {
    const parsed = readWebSettings(runtimeEnv(), { workersRuntime: isWorkersRuntime() })
    if (parsed.settings) {
        loggedProblemsKey = undefined
        return parsed.settings
    }
    const key = parsed.problems.join("\n")
    if (key && key !== loggedProblemsKey) {
        loggedProblemsKey = key
        for (const problem of parsed.problems) console.error(problem)
    }
    return undefined
}

// Process-scoped or isolate-scoped rate limiters shared across requests on this web server
const authRateLimiters = createDefaultAuthRateLimiters()
// Stable wrapper around globalThis.fetch so Workers never throw Illegal invocation while keeping WeakMap cache hits
const runtimeFetch: typeof fetch = (input, init) => globalThis.fetch(input, init)

/** A setting of the website or its deployment is missing or wrong, so only the host can help. Everything else passes by itself */
export class NotConfigured extends Error {}
interface WebRuntime {
    settings: WebSettings
    client: ConvexHttpClient
    /** The deployment's website origin and OAuth application ID, cached per CONVEX_URL once resolved */
    deployment: ResolvedDeployment
}
/** The web server's current settings, an isolated per-request Convex HTTP client, and the deployment's public website settings */
export async function webRuntime(options: { fetch?: typeof fetch; signal?: AbortSignal } = {}): Promise<WebRuntime> {
    const settings = currentSettings()
    if (!settings) throw new NotConfigured("Website not configured")
    const client = new ConvexHttpClient(settings.convexUrl, options.fetch ? { fetch: options.fetch } : undefined)
    if (cachedDeployment && cachedDeployment.convexUrl === settings.convexUrl) {
        return { settings, client, deployment: cachedDeployment.deployment }
    }
    try {
        const deployment = await client.query(dashboardApi.webConfig, {}).catch((error: unknown) => {
            const problem =
                "The Convex deployment's website settings could not be read. Check CONVEX_URL, and FLUXER_CLIENT_ID and NEONFLUX_WEBSITE_URL in the deployment's logs"
            // The deployment answers with a ConvexError when a setting is missing. Anything else is an outage
            throw error instanceof ConvexError ? new NotConfigured(problem) : new Error(problem)
        })
        if (!deployment.websiteUrl)
            throw new NotConfigured("Set NEONFLUX_WEBSITE_URL in the Convex deployment to the website origin")
        const resolved: ResolvedDeployment = { ...deployment, websiteUrl: deployment.websiteUrl }
        cachedDeployment = { convexUrl: settings.convexUrl, deployment: resolved }
        return { settings, client, deployment: resolved }
    } catch (error: unknown) {
        if (!options.signal?.aborted) {
            console.error(error instanceof Error ? error.message : "Website settings could not be read")
        }
        throw error
    }
}

/** Non-blocking snapshot of the server's live Convex URL, website origin, and proxy mode for response security headers */
export function securityHeaderContext(): {
    convexUrl?: string | undefined
    websiteUrl?: string | undefined
    trustProxy: TrustProxyMode
} {
    const env = runtimeEnv()
    const convexUrl = env.CONVEX_URL?.trim() || undefined
    const envWebsiteUrl = env.NEONFLUX_WEBSITE_URL?.trim() || undefined
    const cachedOrigin =
        convexUrl && cachedDeployment?.convexUrl === convexUrl ? cachedDeployment.deployment.websiteUrl : undefined
    return {
        convexUrl,
        websiteUrl: envWebsiteUrl ?? cachedOrigin,
        trustProxy: resolveTrustProxy(env, isWorkersRuntime()),
    }
}

function authConfig({ settings, deployment }: WebRuntime): AuthConfig {
    return {
        origin: deployment.websiteUrl,
        clientId: deployment.clientId,
        clientSecret: settings.clientSecret,
        convexUrl: settings.convexUrl,
        turnstileSiteConfigured: !!settings.turnstileSiteKey,
        sessionSecret: settings.sessionSecret,
        trustProxy: settings.trustProxy,
    }
}
export async function authRoute(
    handler: "begin" | "callback" | "session" | "logout",
    request: Request,
): Promise<Response> {
    let current: WebRuntime
    try {
        current = await webRuntime()
    } catch (error) {
        const headers = apiSecurityHeaders(securityHeaderContext().websiteUrl ?? request.url),
            missing = error instanceof NotConfigured
        // A person opened these two as pages, so they get back to one that explains it
        if (handler === "begin" || handler === "callback")
            return new Response(null, {
                status: 303,
                headers: { ...headers, Location: refusedSignIn(request, missing ? "configuration" : "unavailable") },
            })
        return Response.json(
            { error: missing ? "Website authentication is not configured" : "Website unavailable. Try again shortly" },
            { status: 503, headers },
        )
    }
    const { client } = current
    return createAuthHandlers({
        config: authConfig(current),
        fetch: runtimeFetch,
        now: Date.now,
        admit: (accessToken) => client.action(dashboardApi.admit, { accessToken }),
        refresh: (sessionToken) => client.action(dashboardApi.refresh, { sessionToken }),
        rotate: (sessionToken, accessToken) => client.action(dashboardApi.rotate, { sessionToken, accessToken }),
        logout: (sessionToken, everywhere) =>
            client.mutation(dashboardApi.logout, { sessionToken, ...(everywhere ? { everywhere } : {}) }),
        rateLimiters: authRateLimiters,
    })[handler](request)
}

function peekAuthConfig({
    settings,
    deployment,
}: WebRuntime): Pick<AuthConfig, "origin" | "clientId" | "convexUrl" | "trustProxy" | "turnstileSiteConfigured"> {
    return {
        origin: deployment.websiteUrl,
        clientId: deployment.clientId,
        convexUrl: settings.convexUrl,
        turnstileSiteConfigured: !!settings.turnstileSiteKey,
        trustProxy: settings.trustProxy,
    }
}

/** Read-only SSR session bootstrap using an isolated per-request ConvexHttpClient with a strict abortable 700ms budget */
export async function peekServerSessionWithCookies(
    request: Request,
    options: { timeoutMs?: number | undefined } = {},
): Promise<SessionPeekResult> {
    if (!hasSessionCookie(request)) return { bootstrap: { status: "unauthenticated" } }
    if (request.signal?.aborted) return { bootstrap: { status: "unknown" } }
    const timeoutMs = options.timeoutMs ?? DEFAULT_SSR_PEEK_TIMEOUT_MS
    const deadline = Date.now() + timeoutMs
    const controller = new AbortController()
    const onRequestAbort = () => controller.abort(request.signal.reason)
    request.signal?.addEventListener("abort", onRequestAbort, { once: true })
    let resolveAbort!: () => void
    const aborted = new Promise<undefined>((resolve) => {
        resolveAbort = () => resolve(undefined)
    })
    const onControllerAbort = () => resolveAbort()
    controller.signal.addEventListener("abort", onControllerAbort, { once: true })
    const scopedFetch: typeof fetch = (input, init) =>
        runtimeFetch(input, {
            ...init,
            signal: init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal,
        })
    let budgetTimer: ReturnType<typeof setTimeout> | undefined
    try {
        budgetTimer = setTimeout(() => {
            controller.abort(new DOMException("SSR session peek timed out", "TimeoutError"))
        }, timeoutMs)
        const runtimePromise = webRuntime({ fetch: scopedFetch, signal: controller.signal }).catch(() => undefined)
        const current = await Promise.race([runtimePromise, aborted])
        if (!current || controller.signal.aborted) return { bootstrap: { status: "unknown" } }
        const remainingMs = deadline - Date.now()
        if (remainingMs <= 0) {
            controller.abort(new DOMException("SSR session peek timed out", "TimeoutError"))
            return { bootstrap: { status: "unknown" } }
        }
        const { client } = current
        return await peekSessionBootstrapWithCookies(request, {
            config: peekAuthConfig(current),
            now: Date.now,
            peek: (sessionToken) => client.query(dashboardApi.peekSession, { sessionToken }),
            rateLimiters: authRateLimiters,
            timeoutMs: remainingMs,
            signal: controller.signal,
        })
    } finally {
        if (budgetTimer !== undefined) clearTimeout(budgetTimer)
        request.signal?.removeEventListener("abort", onRequestAbort)
        controller.signal.removeEventListener("abort", onControllerAbort)
        if (!controller.signal.aborted) controller.abort()
    }
}
