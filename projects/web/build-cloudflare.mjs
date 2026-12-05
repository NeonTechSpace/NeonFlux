import { spawnSync } from "node:child_process"
import { pathToFileURL } from "node:url"

const ALLOWED_CLOUDFLARE_PRESETS = new Set(["cloudflare-module", "cloudflare-pages"])

export function resolveCloudflarePreset(raw) {
    const value = raw?.trim()
    if (!value) return "cloudflare-module"
    if (ALLOWED_CLOUDFLARE_PRESETS.has(value)) return value
    throw new Error(
        `Invalid NITRO_PRESET "${value}" for Cloudflare build. Use "cloudflare-module" or "cloudflare-pages"`,
    )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    let preset
    try {
        preset = resolveCloudflarePreset(process.env.NITRO_PRESET)
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error))
        process.exit(1)
    }
    const result = spawnSync(process.execPath, ["../scripts/heavy.mjs", "vite", "build"], {
        stdio: "inherit",
        env: { ...process.env, NITRO_PRESET: preset },
    })
    process.exit(result.status ?? 1)
}
