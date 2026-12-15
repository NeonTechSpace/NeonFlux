import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start"
import type { TrustProxyMode } from "./server/rate-limit"

const csrfMiddleware = createCsrfMiddleware({
    filter: (ctx) => ctx.handlerType === "serverFn",
})

function isTrustedForwardedHttps(request: Request, trustProxy: TrustProxyMode): boolean {
    if (trustProxy === "cloudflare") {
        const visitor = request.headers.get("cf-visitor")
        if (visitor) {
            try {
                const parsed = JSON.parse(visitor) as { scheme?: unknown }
                if (typeof parsed.scheme === "string") return parsed.scheme.toLowerCase() === "https"
            } catch {}
        }
        return request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase() === "https"
    }
    if (trustProxy === "forwarded") {
        const entries = (request.headers.get("x-forwarded-proto") ?? "")
            .split(",")
            .map((part) => part.trim().toLowerCase())
            .filter(Boolean)
        return entries.at(-1) === "https"
    }
    return false
}

let securityRuntimePromise:
    Promise<readonly [typeof import("./server/auth-runtime"), typeof import("./server/security-headers")]> | undefined

function loadSecurityRuntime() {
    securityRuntimePromise ??= Promise.all([import("./server/auth-runtime"), import("./server/security-headers")])
    return securityRuntimePromise
}

const securityHeadersMiddleware = createMiddleware({ type: "request" }).server(async ({ request, next }) => {
    const result = await next()
    let candidate = result.response
    const contentType = candidate.headers.get("content-type") ?? ""
    const isHtml = contentType.toLowerCase().includes("text/html")
    if (
        !isHtml &&
        candidate.headers.has("Content-Security-Policy") &&
        candidate.headers.has("X-Frame-Options") &&
        candidate.headers.has("Referrer-Policy") &&
        candidate.headers.has("X-Content-Type-Options") &&
        candidate.headers.has("Permissions-Policy") &&
        candidate.headers.has("X-Robots-Tag") &&
        candidate.headers.has("Strict-Transport-Security") &&
        candidate.headers.has("Cache-Control")
    ) {
        return result
    }
    const [{ securityHeaderContext }, { applySecurityHeaders, createCspNonce, injectScriptNonce }] =
        await loadSecurityRuntime()
    const { convexUrl, websiteUrl, trustProxy } = securityHeaderContext()
    const https = (websiteUrl ?? request.url).startsWith("https:") || isTrustedForwardedHttps(request, trustProxy)
    let scriptNonce: string | undefined
    if (isHtml && !candidate.headers.has("Content-Security-Policy")) {
        scriptNonce = createCspNonce()
        const html = injectScriptNonce(await candidate.text(), scriptNonce)
        const headers = new Headers(candidate.headers)
        headers.delete("content-length")
        candidate = new Response(html, { status: candidate.status, statusText: candidate.statusText, headers })
    }
    const response = applySecurityHeaders(candidate, { https, convexUrl, scriptNonce, varyCookie: isHtml })
    if (!response.headers.has("Cache-Control")) {
        try {
            response.headers.set("Cache-Control", "private, no-store")
        } catch {
            const headers = new Headers(response.headers)
            headers.set("Cache-Control", "private, no-store")
            return {
                ...result,
                response: new Response(response.body, {
                    status: response.status,
                    statusText: response.statusText,
                    headers,
                }),
            }
        }
    }
    return response === result.response ? result : { ...result, response }
})

export const startInstance = createStart(() => ({
    requestMiddleware: [csrfMiddleware, securityHeadersMiddleware],
}))
