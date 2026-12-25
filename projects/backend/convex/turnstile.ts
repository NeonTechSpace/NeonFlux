import { configuredWebsiteUrl, misconfigured } from "./serverScope.ts"
import { fail } from "./validation.ts"

const hostname = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/
/** The hostnames a Turnstile token may come from: the website origin's, unless TURNSTILE_HOSTNAMES lists them explicitly */
export function turnstileHostnames(): string[] {
    const listed = process.env.TURNSTILE_HOSTNAMES?.split(",")
        .map((name) => name.trim())
        .filter(Boolean)
    if (!listed?.length) {
        const website = configuredWebsiteUrl()
        return website ? [new URL(website).hostname] : []
    }
    if (!listed.every((name) => hostname.test(name)))
        misconfigured("Set TURNSTILE_HOSTNAMES to exact lowercase hostnames, without schemes, ports or paths")
    return listed
}

/**
 * What the host set up: "off" without a secret, which is an ordinary installation, and "broken" when the hostnames do not fit the website.
 * It never holds the secret or a live result
 */
export function turnstileSetup(): "off" | "ready" | "broken" {
    if (!process.env.TURNSTILE_SECRET_KEY?.trim()) return "off"
    try {
        const website = configuredWebsiteUrl()
        return website && turnstileHostnames().includes(new URL(website).hostname) ? "ready" : "broken"
    } catch {
        return "broken"
    }
}
/** Whether a server's website check asks Cloudflare too. A secret with wrong hostnames still counts, so a mistake there never drops the check */
export const asksTurnstile = (settings: { turnstileEnabled?: boolean | undefined }) =>
    settings.turnstileEnabled !== false && turnstileSetup() !== "off"

/** Asking Cloudflare can be chosen only where it works */
export function requireTurnstileSetup(patch: { turnstileEnabled?: boolean | undefined }) {
    if (patch.turnstileEnabled === true && turnstileSetup() !== "ready")
        fail(400, "Cloudflare Turnstile is not set up on this NeonFlux. The visual check works without it", "REFUSED")
}

export async function verifyTurnstileToken(token: string): Promise<void> {
    if (!token.trim() || token.length > 2048) fail(400, "Complete the Turnstile verification")
    const secret = process.env.TURNSTILE_SECRET_KEY?.trim(),
        hostnames = turnstileHostnames()
    if (!secret || !hostnames.length) fail(503, "Turnstile verification unavailable")

    const controller = new AbortController(),
        timeout = setTimeout(() => controller.abort(), 10000)
    let result: unknown
    try {
        const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ secret, response: token }),
            signal: controller.signal,
        })
        if (!response.ok) fail(503, "Turnstile verification unavailable")
        result = await response.json()
    } catch {
        fail(503, "Turnstile verification unavailable")
    } finally {
        clearTimeout(timeout)
    }
    if (
        !result ||
        typeof result !== "object" ||
        !("success" in result) ||
        result.success !== true ||
        !("action" in result) ||
        result.action !== "verification_start" ||
        !("hostname" in result) ||
        typeof result.hostname !== "string" ||
        !hostnames.includes(result.hostname)
    ) {
        fail(403, "Turnstile verification failed. Please try again")
    }
}
