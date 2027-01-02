import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"
import viteConfig, {
    DEFAULT_CLOUDFLARE_WORKER_NAME,
    resolveCloudflareWorkerName,
    resolveCloudflareWranglerConfig,
    resolvePreset,
    thirdPartyLicenses,
} from "../vite.config.ts"

function withEnv(overrides: Record<string, string | undefined>, fn: () => void) {
    const previous = new Map<string, string | undefined>()
    for (const [key, value] of Object.entries(overrides)) {
        previous.set(key, process.env[key])
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
    }
    try {
        fn()
    } finally {
        for (const [key, value] of previous) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
        }
    }
}

test("resolvePreset defaults to node-server and accepts trimmed Cloudflare presets", () => {
    assert.equal(resolvePreset(undefined), "node-server")
    assert.equal(resolvePreset(""), "node-server")
    assert.equal(resolvePreset("   "), "node-server")
    assert.equal(resolvePreset("node-server"), "node-server")
    assert.equal(resolvePreset("unknown-preset"), "node-server")
    assert.equal(resolvePreset("cloudflare-module"), "cloudflare-module")
    assert.equal(resolvePreset("  cloudflare-pages  "), "cloudflare-pages")
})

test("resolveCloudflareWorkerName defaults when unset or blank and accepts valid worker names", () => {
    assert.equal(DEFAULT_CLOUDFLARE_WORKER_NAME, "neonflux-dashboard")
    assert.equal(resolveCloudflareWorkerName(undefined), "neonflux-dashboard")
    assert.equal(resolveCloudflareWorkerName(""), "neonflux-dashboard")
    assert.equal(resolveCloudflareWorkerName("   "), "neonflux-dashboard")
    assert.equal(resolveCloudflareWorkerName("a"), "a")
    assert.equal(resolveCloudflareWorkerName("ab"), "ab")
    assert.equal(resolveCloudflareWorkerName("neonflux-dashboard-staging"), "neonflux-dashboard-staging")
    assert.equal(resolveCloudflareWorkerName("  neonflux-dashboard-1  "), "neonflux-dashboard-1")
    const maxLen = "a".repeat(63)
    assert.equal(resolveCloudflareWorkerName(maxLen), maxLen)
})

test("resolveCloudflareWorkerName rejects malformed or oversized worker names", () => {
    for (const bad of [
        "NeonFlux-Dashboard",
        "-neonflux-dashboard",
        "neonflux-dashboard-",
        "neonflux_dashboard",
        "neonflux.dashboard",
        "neonflux dashboard",
        "neonflux/dashboard",
        "a".repeat(64),
    ]) {
        assert.throws(() => resolveCloudflareWorkerName(bad), /Invalid CLOUDFLARE_WORKER_NAME/, bad)
    }
})

test("viteConfig validates CLOUDFLARE_WORKER_NAME only when targeting a Cloudflare preset", () => {
    assert.equal(typeof viteConfig, "function")
    if (typeof viteConfig !== "function") return

    withEnv({ NITRO_PRESET: undefined, CLOUDFLARE_WORKER_NAME: "INVALID_NAME!" }, () => {
        const resolved = viteConfig({ command: "build", mode: "production" })
        assert.ok(resolved)
    })

    withEnv({ NITRO_PRESET: "cloudflare-module", CLOUDFLARE_WORKER_NAME: "INVALID_NAME!" }, () => {
        assert.throws(() => viteConfig({ command: "build", mode: "production" }), /Invalid CLOUDFLARE_WORKER_NAME/)
    })

    withEnv({ NITRO_PRESET: "cloudflare-module", CLOUDFLARE_WORKER_NAME: "neonflux-dashboard-staging" }, () => {
        const resolved = viteConfig({ command: "build", mode: "production" })
        assert.ok(resolved)
    })
})

test("Cloudflare worker config disables workers.dev and preview URLs, and dashboard headers set noindex, nofollow", async () => {
    const wrangler = resolveCloudflareWranglerConfig("neonflux-dashboard-staging")
    assert.equal(wrangler.name, "neonflux-dashboard-staging")
    assert.equal(wrangler.workers_dev, false)
    assert.equal(wrangler.preview_urls, false)
    assert.equal(wrangler.keep_vars, true)

    const { readFileSync } = await import("node:fs")
    // Crawlers need access to the page response to see its noindex directive.
    const robots = readFileSync(new URL("../public/robots.txt", import.meta.url), "utf8")
    assert.match(robots, /^User-agent:\s*\*\s*$/im)
    assert.deepEqual(
        [...robots.matchAll(/^Disallow:\s*(\S+)/gim)].map((match) => match[1]),
        ["/cdn-cgi/"],
    )
    assert.doesNotMatch(robots, /^Sitemap:/im)
    const staticHeaders = readFileSync(new URL("../public/_headers", import.meta.url), "utf8")
    assert.match(staticHeaders, /^\/\*\r?\n(?:[ \t]+[^\r\n]*\r?\n)*?[ \t]+X-Robots-Tag: noindex, nofollow$/m)

    const { securityHeaders } = await import("../src/server/security-headers.ts")
    const headers = securityHeaders({ https: true })
    assert.equal(headers["X-Robots-Tag"], "noindex, nofollow")
})

// Catches: A library that reaches browsers without its license, and a script that doesn't say where the licenses are
test("libraries in the browser's scripts bring their licenses, and one without a license stops the build", () => {
    const root = mkdtempSync(join(tmpdir(), "neonflux-licenses-"))
    const add = (name: string, license?: string) => {
        const folder = join(root, "node_modules/.pnpm", name.replace("/", "+"), "node_modules", name)
        mkdirSync(folder, { recursive: true })
        writeFileSync(join(folder, "package.json"), JSON.stringify({ name, version: "1.2.3" }))
        if (license) writeFileSync(join(folder, "LICENSE"), license)
        return join(folder, "index.js")
    }
    const build = (...ids: string[]) => {
        const chunk = (modules: string[]) => ({
            type: "chunk",
            code: "run()",
            modules: Object.fromEntries(modules.map((id) => [id, { renderedLength: 9 }])),
        })
        const bundle = { "theirs.js": chunk(ids), "ours.js": chunk([join(root, "src/main.tsx")]) }
        const emitted: { fileName: string; source: string }[] = []
        const { generateBundle } = thirdPartyLicenses() as unknown as {
            generateBundle: (this: unknown, options: unknown, files: unknown) => void
        }
        generateBundle.call({ emitFile: (file: (typeof emitted)[number]) => emitted.push(file) }, {}, bundle)
        return { bundle, file: emitted[0] }
    }
    try {
        const { bundle, file } = build(
            add("@scope/one", "Text of one"),
            add("two", "Text of two"),
            add("@neontechspace/own"),
        )
        assert.equal(file?.fileName, "third-party-licenses.txt")
        assert.match(file.source, /@scope\/one 1\.2\.3\n=+\n\nText of one[\s\S]*two 1\.2\.3\n=+\n\nText of two/)
        assert.doesNotMatch(file.source, /@neontechspace/)
        assert.match(bundle["theirs.js"].code, /^\/\*! Licenses: \/third-party-licenses\.txt \*\/\nrun\(\)$/)
        assert.equal(bundle["ours.js"].code, "run()")
        assert.throws(() => build(add("bare")), /bare 1\.2\.3 reaches browsers without a license text/)
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

test("build-cloudflare validates NITRO_PRESET strictly and exits 1 on non-Cloudflare presets", async () => {
    const scriptUrl = new URL("../build-cloudflare.mjs", import.meta.url)
    const { resolveCloudflarePreset } = (await import(scriptUrl.href)) as {
        resolveCloudflarePreset: (raw: string | undefined) => string
    }
    assert.equal(resolveCloudflarePreset(undefined), "cloudflare-module")
    assert.equal(resolveCloudflarePreset(""), "cloudflare-module")
    assert.equal(resolveCloudflarePreset("   "), "cloudflare-module")
    assert.equal(resolveCloudflarePreset("cloudflare-module"), "cloudflare-module")
    assert.equal(resolveCloudflarePreset("  cloudflare-pages  "), "cloudflare-pages")
    for (const bad of ["node-server", "cloudflare-worker", "vercel", "unknown"]) {
        assert.throws(() => resolveCloudflarePreset(bad), /Invalid NITRO_PRESET/, bad)
    }
    const scriptPath = fileURLToPath(scriptUrl)
    const failed = spawnSync(process.execPath, [scriptPath], {
        env: { ...process.env, NITRO_PRESET: "node-server" },
        encoding: "utf8",
    })
    assert.equal(failed.status, 1)
    assert.match(failed.stderr, /Invalid NITRO_PRESET "node-server" for Cloudflare build/)
})
