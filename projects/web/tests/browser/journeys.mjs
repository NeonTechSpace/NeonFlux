import assert from "node:assert/strict"
import { test } from "node:test"
import { readFile, readdir } from "node:fs/promises"
import { resolve } from "node:path"
import { chromium } from "playwright"
import { build } from "vite"
import tailwind from "@tailwindcss/vite"
import { makeFunctionReference } from "convex/server"
import { convexBackend } from "../../../backend/tests/convex-backend.ts"
import { fluxerDiscovery, fluxerGuild, fluxerOAuthMe } from "../../../backend/tests/test-env.ts"
import { api } from "../../../backend/convex/_generated/api.js"
import { replayDelivery } from "../../../bot/tests/dashboard-replay.mjs"

async function browserAssets() {
    const assets = await build({
        configFile: false,
        plugins: [tailwind()],
        logLevel: "error",
        define: { "process.env.NODE_ENV": '"production"' },
        build: { write: false, rollupOptions: { input: resolve("tests/browser/dashboard.jsx") } },
    })
    const files = assets.output
    const style = files.find((f) => f.fileName.endsWith(".css"))
    const entry = files.find((f) => f.isEntry)
    return async (route) => {
        const url = new URL(route.request().url())
        if (url.origin !== "https://fixture.invalid") return route.abort()
        const path = url.pathname
        if (path === "/")
            return route.fulfill({
                contentType: "text/html",
                body: `<!doctype html><html data-still><head><link rel="stylesheet" href="/${style.fileName}"></head><body><div id="app"></div><script type="module" src="/${entry.fileName}"></script></body></html>`,
            })
        if (/^\/(fonts|art)\/[\w.-]+$/.test(path))
            return route.fulfill({
                body: await readFile("public" + path),
                contentType: path.startsWith("/fonts/") ? "font/woff2" : "image/webp",
            })
        const file = files.find((f) => "/" + f.fileName === path)
        if (!file) return route.abort()
        return route.fulfill({
            body: file.code ?? file.source,
            contentType: file.code ? "text/javascript" : "text/css",
        })
    }
}

test(
    "A manager can rename an active grant and deliver a queued message exactly once across two worker passes",
    { timeout: 60000 },
    async (t) => {
        const route = await browserAssets()
        const browser = await chromium.launch()
        t.after(() => browser.close())
        for (const width of [390, 1440]) {
            const uncertain = width === 390
            await replayDelivery(async ({ serverId, userId, channelId, secret, run }) => {
                Object.assign(process.env, {
                    NEONFLUX_SERVER_ID: serverId,
                    FLUXER_CLIENT_ID: "30",
                    NEONFLUX_BOT_API_SECRET: secret,
                })
                delete process.env.NEONFLUX_SERVER_MODE
                const dir = new URL("../../../backend/convex/", import.meta.url)
                const names = [
                    ...(await readdir(dir)).filter((n) => n.endsWith(".ts")),
                    "_generated/api.js",
                    "_generated/server.js",
                ]
                const backend = convexBackend(
                    Object.fromEntries(
                        names.map((name) => ["../convex/" + name, () => import(new URL(name, dir).href)]),
                    ),
                )
                globalThis.fetch = async (input) => {
                    const url = String(input)
                    if (url.endsWith("/.well-known/fluxer")) return Response.json(fluxerDiscovery())
                    if (url.endsWith("/v1/oauth2/@me"))
                        return Response.json(
                            fluxerOAuthMe({ clientId: "30", user: { id: userId, username: "Manager" } }),
                        )
                    if (url.endsWith("/v1/users/@me/guilds?limit=100"))
                        return Response.json([
                            fluxerGuild({ id: serverId, name: "Sample", owner_id: userId, permissions: "32" }),
                        ])
                    throw Error("Unexpected network request")
                }
                const { sessionToken } = await backend.action(api.dashboard.admit, {
                    accessToken: "synthetic-dashboard-oauth",
                })
                const session = {
                    sessionToken,
                    convexUrl: "https://synthetic.invalid",
                    mode: "multi",
                    user: { id: userId, name: "Manager" },
                    servers: [{ id: serverId, name: "Sample", icon: null }],
                }
                const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: "reduce" })
                const errors = []
                page.on("pageerror", (error) => {
                    console.error(error.message)
                    errors.push(error.message)
                })
                page.setDefaultTimeout(6000)
                await page.route("**/*", route)
                await page.exposeFunction("callBackend", async (kind, name, args) => {
                    assert.ok(kind === "query" || kind === "action")
                    return backend[kind](makeFunctionReference(name), args)
                })
                await page.addInitScript(
                    (scenario) => {
                        window.scenario = scenario
                    },
                    { session, serverId, channelId },
                )
                await page.goto("https://fixture.invalid/")
                // Seek to the last frame so the assertion is independent of CPU speed.
                await page.emulateMedia({ reducedMotion: "no-preference" })
                const steps = await page
                    .locator("details")
                    .filter({ hasText: "What no key ever gets" })
                    .evaluate((box) => {
                        const root = document.documentElement
                        root.removeAttribute("data-still")
                        const height = () => box.getBoundingClientRect().height
                        const closed = height()
                        box.open = true
                        const finish = () => box.getAnimations({ subtree: true }).forEach((a) => a.finish())
                        finish()
                        const expanded = height()
                        box.open = false
                        const transitions = box.getAnimations({ subtree: true })
                        for (const animation of transitions) {
                            animation.pause()
                            animation.currentTime = Number(animation.effect.getComputedTiming().endTime) - 0.1
                        }
                        const last = height()
                        finish()
                        const collapsed = height()
                        root.setAttribute("data-still", "")
                        return { closed, expanded, last, collapsed, animated: transitions.length }
                    })
                assert.ok(steps.animated > 0 && steps.expanded > steps.closed)
                assert.ok(Math.abs(steps.last - steps.collapsed) < 1, JSON.stringify(steps))
                assert.equal(steps.collapsed, steps.closed)
                await page.emulateMedia({ reducedMotion: "reduce" })
                const form = page.getByRole("form", { name: "Create a key" })
                await form.getByLabel("Name", { exact: true }).fill("a".repeat(64))
                await form.getByRole("button", { name: "Create key" }).click()
                const secretField = page.getByLabel("The new key")
                await secretField.waitFor()
                const bearerToken = await secretField.inputValue()
                const rename = page.getByRole("button", { name: "Rename", exact: true })
                await rename.click()
                const input = page.getByLabel("Name of the key")
                await input.fill("Cancelled")
                await input.press("Escape")
                await rename.click()
                assert.equal(await input.inputValue(), "a".repeat(64))
                await input.fill("Desktop")
                await input.press("Enter")
                await page
                    .getByRole("region", { name: "Keys for this server" })
                    .getByText("Desktop", { exact: true })
                    .waitFor()
                assert.equal((await backend.query(api.dashboardMcp.readOverview, { bearerToken })).tokenName, "Desktop")
                assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
                await page.keyboard.press("Control+k")
                await page.getByRole("combobox").fill("welcome")
                await page
                    .getByRole("option", { name: /Greetings/ })
                    .first()
                    .click()
                const greeting = page.getByRole("region", { name: "Welcome in a channel" })
                await greeting.getByRole("checkbox", { name: "Welcome in a channel" }).click()
                await greeting.getByRole("combobox", { name: "Channel", exact: true }).fill("announce")
                await page.getByRole("option", { name: "announcements" }).click()
                await greeting.getByText("Use a saved message").click()
                await greeting.getByRole("button", { name: "Write one" }).click()
                const create = page.getByRole("region", { name: "Create draft or template" })
                await create.getByLabel("Name", { exact: true }).fill("intro")
                await create.getByLabel("Message text", { exact: true }).fill("Welcome {user.name}!")
                await create.getByRole("button", { name: "Create", exact: true }).click()
                await page.getByRole("button", { name: /Use intro/ }).click()
                await page.getByText("Welcome Alex!", { exact: true }).waitFor()
                await page.evaluate(() => window.openView("messages"))
                await page.getByRole("combobox", { name: "Channel", exact: true }).fill("announce")
                await page.getByRole("option", { name: "announcements" }).click()
                await page.getByLabel("Message text", { exact: true }).fill("Synthetic announcement")
                await page.getByRole("button", { name: /^Send message/ }).click()
                await page.getByText("Waiting for the bot", { exact: true }).waitFor()
                assert.equal(await run(backend), 1)
                await page.evaluate(() => window.refreshView())
                await page
                    .locator(".item")
                    .getByText(uncertain ? "Outcome unknown" : "Sent", { exact: true })
                    .waitFor()
                const scope = { serverId, sessionToken }
                const job = (await backend.query(api.dashboardViews.messages, scope)).jobs[0]?.id
                assert.ok(job)
                if (uncertain) {
                    // Only a message someone has to look up leads to the page that lists it
                    await page.locator(".item summary").first().click()
                    await page.locator(".item").getByRole("button", { name: "Open Problems" }).waitFor()
                }
                const history = uncertain
                    ? (await backend.query(api.recovery.inbox, scope)).entries
                    : (await backend.query(api.auditLog.page, { ...scope, cursor: null })).entries
                assert.ok(history.some((item) => item.summary?.includes(job)))
                await page.evaluate(() => window.openView("alerts"))
                const switches = page.getByRole("checkbox")
                await page.getByText("Active defense", { exact: true }).waitFor()
                const on = await switches.evaluateAll((all) => all.filter((box) => box.checked).length)
                await page.getByText("Active defense", { exact: true }).click()
                // A ready-made set flips every switch, and the saves follow one after the other
                await page.waitForFunction(
                    (before) =>
                        [...document.querySelectorAll('input[type="checkbox"]')].filter((box) => box.checked).length >
                        before,
                    on,
                )
                assert.deepEqual(errors, [])
                // With several member pages, the title keeps a line of its own above their tabs
                await page.evaluate(() => window.openMember("rolepicker"))
                const title = page.getByRole("heading", { level: 1 })
                await title.waitFor()
                const lines = await title.evaluate(
                    (heading) =>
                        heading.getBoundingClientRect().height / parseFloat(getComputedStyle(heading).lineHeight),
                )
                assert.ok(lines < 2.1, `the title of a member page takes ${lines} lines`)
                await page.close()
            }, uncertain)
        }
    },
)
