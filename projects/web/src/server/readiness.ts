import { ConvexHttpClient } from "convex/browser"
import { dashboardApi } from "../dashboard-api.ts"
import { readWebSettings, runtimeEnv } from "./auth-runtime.ts"

// Cache the verdict briefly to bound probe traffic. A stale authentication configuration
// in the normal request cache must not mask a backend outage.
export function readinessProbe(
    check = async (url: string) => {
        const signal = AbortSignal.timeout(3000)
        const client = new ConvexHttpClient(url, {
            fetch: (input, init) => globalThis.fetch(input, { ...init, signal }),
        })
        const config = await client.query(dashboardApi.webConfig, {})
        return Boolean(config.websiteUrl && config.clientId)
    },
    clock = Date.now,
) {
    let last: { url: string; ready: boolean; until: number } | undefined
    return async (env = runtimeEnv()) => {
        const headers = { "Cache-Control": "no-store" }
        let ready = false
        try {
            const { settings } = readWebSettings(env)
            if (settings) {
                const url = settings.convexUrl
                if (last && last.url === url && last.until > clock()) ready = last.ready
                else {
                    ready = await check(url).catch(() => false)
                    last = { url, ready, until: clock() + (ready ? 15000 : 3000) }
                }
            }
        } catch {
            ready = false
        }
        return Response.json({ ready }, { status: ready ? 200 : 503, headers })
    }
}
export const readiness = readinessProbe()
