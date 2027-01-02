import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { defineConfig, loadEnv, type Plugin } from "vite"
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

/** The license texts a package brings along. A library without one stops the build */
export function licenseOf(folder: string): { name: string; text: string } {
    const { name, version } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as Record<string, string>
    const files = readdirSync(folder).filter((file) => /^(?:licen[cs]e|notice|third[-_ ]?party)/i.test(file))
    if (files.length === 0) throw new Error(`${name} ${version} reaches browsers without a license text`)
    const texts = files.toSorted().map((file) => readFileSync(join(folder, file), "utf8").trim())
    return { name: `${name} ${version}`, text: texts.join("\n\n") }
}

/**
 * Writes the licenses of every library by others in the browser's scripts into one file. No page links to it, and each script with
 * such a library names it in a comment
 */
export function thirdPartyLicenses(): Plugin {
    const fileName = "third-party-licenses.txt"
    return {
        name: "neonflux-third-party-licenses",
        apply: "build",
        enforce: "post",
        applyToEnvironment: ({ name }) => name === "client",
        generateBundle(_, bundle) {
            const folders = new Set<string>()
            for (const chunk of Object.values(bundle)) {
                if (chunk.type !== "chunk") continue
                const inside = Object.entries(chunk.modules).flatMap(([id, { renderedLength }]) => {
                    const folder = /^\0?(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)/.exec(id)?.[1]
                    const ours = folder && /[\\/]@neontechspace[\\/][^\\/]+$/.test(folder)
                    return folder && !ours && renderedLength > 0 ? [folder] : []
                })
                if (inside.length === 0) continue
                for (const folder of inside) folders.add(folder)
                chunk.code = `/*! Licenses: /${fileName} */\n${chunk.code}`
            }
            const licenses = [...folders].map(licenseOf).toSorted((a, b) => a.name.localeCompare(b.name))
            const line = "=".repeat(80)
            const parts = licenses.map(({ name, text }) => `${line}\n${name}\n${line}\n\n${text}`)
            this.emitFile({ type: "asset", fileName, source: `${["Third-party licenses", ...parts].join("\n\n")}\n` })
        },
    }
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
            thirdPartyLicenses(),
        ],
        server: { watch: { ignored: ["**/.local/**"] } },
    }
})
