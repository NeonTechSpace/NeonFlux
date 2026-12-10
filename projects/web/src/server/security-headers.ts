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

function convexConnectSources(convexUrl: string | undefined): string[] {
    if (!convexUrl) return []
    try {
        const parsed = new URL(convexUrl)
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return []
        const wsProtocol = parsed.protocol === "https:" ? "wss:" : "ws:"
        return [parsed.origin, `${wsProtocol}//${parsed.host}`]
    } catch {
        return []
    }
}

/** Builds the Content-Security-Policy for HTML pages or strict API responses */
export function buildContentSecurityPolicy(options: SecurityHeaderOptions): string {
    if (options.api) return "default-src 'none'; frame-ancestors 'none'"
    const connectSources = [
        "'self'",
        "https://*.convex.cloud",
        "wss://*.convex.cloud",
        "https://challenges.cloudflare.com",
        ...convexConnectSources(options.convexUrl),
    ]
    const scriptDirective = options.scriptNonce
        ? `script-src 'self' 'nonce-${options.scriptNonce}' https://challenges.cloudflare.com`
        : "script-src 'self' https://challenges.cloudflare.com"
    const directives = [
        "default-src 'self'",
        scriptDirective,
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' https: data:",
        "font-src 'self'",
        `connect-src ${Array.from(new Set(connectSources)).join(" ")}`,
        "frame-src https://challenges.cloudflare.com",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        ...(options.https ? ["upgrade-insecure-requests"] : []),
    ]
    return directives.join("; ")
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
    return {
        "Cache-Control": "private, no-store",
        ...securityHeaders({ https: origin.startsWith("https:"), api: true }),
    }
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
    const defaults = securityHeaders(options)
    const applyVaryCookie =
        options.varyCookie ??
        (!options.api && (response.headers.get("content-type") ?? "").toLowerCase().includes("text/html"))
    const setMissing = (headers: Headers) => {
        for (const [name, value] of Object.entries(defaults)) {
            if (!headers.has(name)) headers.set(name, value)
        }
        if (applyVaryCookie) headers.set("Vary", mergeVaryHeader(headers.get("Vary"), "Cookie"))
    }
    try {
        setMissing(response.headers)
        return response
    } catch {
        const headers = new Headers(response.headers)
        setMissing(headers)
        return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
        })
    }
}
