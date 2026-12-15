export interface SecurityHeaderOptions {
    https: boolean
    convexUrl?: string | undefined
    api?: boolean
    /** Per-request CSP nonce for SSR HTML scripts so script-src never requires 'unsafe-inline' */
    scriptNonce?: string | undefined
    /** Appends Cookie to the Vary header for cookie-personalized SSR HTML responses */
    varyCookie?: boolean | undefined
}

const PERMISSIONS_POLICY = "camera=(), microphone=(), geolocation=()"
const HSTS_HEADER = "max-age=31536000; includeSubDomains"
const API_CSP = "default-src 'none'; frame-ancestors 'none'"

const STATIC_API_HEADERS_HTTP: Readonly<Record<string, string>> = {
    "Cache-Control": "private, no-store",
    "Content-Security-Policy": API_CSP,
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Permissions-Policy": PERMISSIONS_POLICY,
    "X-Robots-Tag": "noindex, nofollow",
}
const STATIC_API_HEADERS_HTTPS: Readonly<Record<string, string>> = {
    ...STATIC_API_HEADERS_HTTP,
    "Strict-Transport-Security": HSTS_HEADER,
}

let cachedConnectUrl: string | undefined
let cachedConnectDirective =
    "connect-src 'self' https://*.convex.cloud wss://*.convex.cloud https://challenges.cloudflare.com"

function connectDirective(convexUrl: string | undefined): string {
    if (!convexUrl)
        return "connect-src 'self' https://*.convex.cloud wss://*.convex.cloud https://challenges.cloudflare.com"
    if (convexUrl === cachedConnectUrl) return cachedConnectDirective
    const sources = ["'self'", "https://*.convex.cloud", "wss://*.convex.cloud", "https://challenges.cloudflare.com"]
    try {
        const parsed = new URL(convexUrl)
        if (parsed.protocol === "https:" || parsed.protocol === "http:") {
            const wsProtocol = parsed.protocol === "https:" ? "wss:" : "ws:"
            if (!sources.includes(parsed.origin)) sources.push(parsed.origin)
            const wsOrigin = `${wsProtocol}//${parsed.host}`
            if (!sources.includes(wsOrigin)) sources.push(wsOrigin)
        }
    } catch {}
    cachedConnectUrl = convexUrl
    cachedConnectDirective = `connect-src ${sources.join(" ")}`
    return cachedConnectDirective
}

/** Generates a 128-bit base64url CSP nonce for a single HTML response */
export function createCspNonce(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    let binary = ""
    for (let index = 0; index < bytes.length; index++) binary += String.fromCharCode(bytes[index]!)
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

/** Attaches a per-request CSP nonce to server-rendered <script> elements that do not already carry one */
export function injectScriptNonce(html: string, nonce: string): string {
    return html.replace(/<script(?=(?:\s|>))(?![^>]*\bnonce=)/gi, `<script nonce="${nonce}"`)
}

/** Builds the Content-Security-Policy for HTML pages or strict API responses */
export function buildContentSecurityPolicy(options: SecurityHeaderOptions): string {
    if (options.api) return API_CSP
    const scriptDirective = options.scriptNonce
        ? `script-src 'self' 'nonce-${options.scriptNonce}' https://challenges.cloudflare.com`
        : "script-src 'self' https://challenges.cloudflare.com"
    const tail = options.https
        ? "frame-src https://challenges.cloudflare.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests"
        : "frame-src https://challenges.cloudflare.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
    return `default-src 'self'; ${scriptDirective}; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; font-src 'self'; ${connectDirective(options.convexUrl)}; ${tail}`
}

/** Standard HTTP security headers for SSR HTML and API responses */
export function securityHeaders(options: SecurityHeaderOptions): Record<string, string> {
    return {
        "Content-Security-Policy": buildContentSecurityPolicy(options),
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "Permissions-Policy": PERMISSIONS_POLICY,
        "X-Robots-Tag": "noindex, nofollow",
        ...(options.https ? { "Strict-Transport-Security": HSTS_HEADER } : {}),
    }
}

/** Standard HTTP security and private no-store cache headers for authenticated API responses */
export function apiSecurityHeaders(origin: string): Record<string, string> {
    return origin.startsWith("https:") ? { ...STATIC_API_HEADERS_HTTPS } : { ...STATIC_API_HEADERS_HTTP }
}

/** Appends a header token to a Vary value without duplicating tokens or altering Vary: * */
export function mergeVaryHeader(existing: string | null, token: string): string {
    if (!existing || !existing.trim()) return token
    const parts = existing
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean)
    if (parts.length === 0) return token
    const lower = token.toLowerCase()
    if (parts.some((part) => part === "*" || part.toLowerCase() === lower)) return parts.join(", ")
    return [...parts, token].join(", ")
}

/** Applies security headers onto a Response without discarding already-set route-specific headers like API CSP */
export function applySecurityHeaders(response: Response, options: SecurityHeaderOptions): Response {
    const existing = response.headers
    const applyVaryCookie =
        options.varyCookie ?? (!options.api && (existing.get("content-type") ?? "").toLowerCase().includes("text/html"))
    if (
        !applyVaryCookie &&
        existing.has("Content-Security-Policy") &&
        existing.has("X-Frame-Options") &&
        existing.has("Referrer-Policy") &&
        existing.has("X-Content-Type-Options") &&
        existing.has("Permissions-Policy") &&
        existing.has("X-Robots-Tag") &&
        (!options.https || existing.has("Strict-Transport-Security"))
    ) {
        return response
    }
    const defaults = securityHeaders(options)
    const setMissing = (headers: Headers) => {
        for (const [name, value] of Object.entries(defaults)) {
            if (!headers.has(name)) headers.set(name, value)
        }
        if (applyVaryCookie) headers.set("Vary", mergeVaryHeader(headers.get("Vary"), "Cookie"))
    }
    try {
        setMissing(existing)
        return response
    } catch {
        const headers = new Headers(existing)
        setMissing(headers)
        return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
        })
    }
}
