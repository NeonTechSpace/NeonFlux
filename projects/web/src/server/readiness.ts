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
        const config = await client.query(dashboardApi.webConfig, {}).catch((error: unknown) => {
            throw new Error(
                error instanceof Error && error.message.includes("Could not find public function")
                    ? "The database answers, but NeonFlux is not in it yet. Run pnpm run deploy:prod in NeonFlux/projects"
                    : "The database at CONVEX_URL does not answer",
            )
        })
        if (!config.websiteUrl || !config.clientId)
            throw new Error("Set NEONFLUX_WEBSITE_URL and FLUXER_CLIENT_ID in the Convex deployment")
    },
    clock = Date.now,
) {
    let last: { url: string; problem: string | undefined; until: number } | undefined
    // Health checks ask every few seconds, so a problem is logged once until it changes
    let logged: string | undefined
    return async (env = runtimeEnv()) => {
        const headers = { "Cache-Control": "no-store" }
        let problem: string | undefined
        try {
            const { settings, problems } = readWebSettings(env)
            if (!settings) problem = problems.join(". ")
            else {
                const url = settings.convexUrl
                if (!last || last.url !== url || last.until <= clock()) {
                    const found = await check(url).then(
                        () => undefined,
                        (error: unknown) => (error instanceof Error ? error.message : "The database check failed"),
                    )
                    last = { url, problem: found, until: clock() + (found ? 3000 : 15000) }
                }
                problem = last.problem
            }
        } catch (error) {
            problem = error instanceof Error ? error.message : "The settings could not be read"
        }
        if (problem && problem !== logged) console.error(`The dashboard is not ready: ${problem}`)
        logged = problem
        const ready = !problem
        return Response.json({ ready }, { status: ready ? 200 : 503, headers })
    }
}
export const readiness = readinessProbe()
