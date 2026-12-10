import { defineConfig, loadEnv } from "vite"
import { tanstackStart } from "@tanstack/react-start/plugin/vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import { nitro } from "nitro/vite"

export type WebNitroPreset = "node-server" | "cloudflare-module" | "cloudflare-pages"

export const DEFAULT_CLOUDFLARE_WORKER_NAME = "neonflux-dashboard"

const CLOUDFLARE_WORKER_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

export function resolvePreset(raw: string | undefined): WebNitroPreset {
    const value = raw?.trim()
    if (value === "cloudflare-module" || value === "cloudflare-pages") return value
    return "node-server"
}

export function resolveCloudflareWorkerName(raw: string | undefined): string {
    const value = raw?.trim()
    if (!value) return DEFAULT_CLOUDFLARE_WORKER_NAME
    if (!CLOUDFLARE_WORKER_NAME_PATTERN.test(value)) {
        throw new Error(
            `Invalid CLOUDFLARE_WORKER_NAME "${value}". Use 1 to 63 lowercase ASCII letters, digits, or hyphens starting and ending with a letter or digit`,
        )
    }
    return value
}

export function resolveCloudflareWranglerConfig(workerName: string) {
    return {
        name: workerName,
        compatibility_date: "2025-11-01",
        keep_vars: true,
        workers_dev: false,
        preview_urls: false,
    } as const
}

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, process.cwd(), "")
    for (const key of [
        "FLUXER_CLIENT_SECRET",
        "CONVEX_URL",
        "WEB_SESSION_SECRET",
        "TURNSTILE_SITE_KEY",
        "TRUST_PROXY",
        "NEONFLUX_WEBSITE_URL",
    ]) {
        if (env[key] && !process.env[key]) process.env[key] = env[key]
    }
    const preset = resolvePreset(process.env.NITRO_PRESET)
    const cloudflareWorkerName = preset.startsWith("cloudflare")
        ? resolveCloudflareWorkerName(process.env.CLOUDFLARE_WORKER_NAME)
        : undefined
    // Generated evaluation output under .local would otherwise keep the dev server's watcher busy
    return {
        plugins: [
            tailwindcss(),
            tanstackStart(),
            nitro({
                preset,
                ...(cloudflareWorkerName
                    ? {
                          cloudflare: {
                              deployConfig: true,
                              nodeCompat: true,
                              wrangler: resolveCloudflareWranglerConfig(cloudflareWorkerName),
                          },
                      }
                    : {}),
            }),
            react(),
        ],
        server: { watch: { ignored: ["**/.local/**"] } },
    }
})
