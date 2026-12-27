// Serves the dashboard with an in-memory backend, a simulated bot and a made-up server, so it can be looked at and clicked through
// without a login or a deployment: node tests/browser/demo.mjs [port] [--cloudflare]. Nothing it changes is kept
// /?view=verify plays the check that lets newcomers in, as often as one likes. With --cloudflare the host has made-up Turnstile keys
import { createServer } from "node:http"
import { readFile, readdir } from "node:fs/promises"
import { resolve } from "node:path"
import { build } from "vite"
import tailwind from "@tailwindcss/vite"
import { makeFunctionReference } from "convex/server"
import { convexBackend } from "../../../backend/tests/convex-backend.ts"
import { fluxerDiscovery, fluxerGuild, fluxerOAuthMe } from "../../../backend/tests/test-env.ts"
import { botCall } from "../../../backend/tests/bot-service.ts"
import { defaultRolesSettings } from "../../../backend/convex/rolesDomain.ts"
import { sessionCookieName } from "../../src/server/auth.ts"
import { createVerificationHandler } from "../../src/server/verification.ts"
import { api } from "../../../backend/convex/_generated/api.js"
import { simulateBot } from "../../../bot/tests/dashboard-demo-bot.mjs"

const words = process.argv.slice(2),
    cloudflare = words.includes("--cloudflare"),
    [port = "4390"] = words.filter((word) => !word.startsWith("--"))
const serverId = "1500000000000000001",
    userId = "1500000000000000002"
let next = 1500000000000001000n
const id = () => String(next++)
const channel = (name, type = 0, parentId) => ({ id: id(), name, type, ...(parentId && { parentId }) })
const [info, talk, staff, voice] = ["Information", "Community", "Staff", "Voice"].map((name) => channel(name, 4))
const catalog = {
    serverId,
    ownerId: userId,
    channels: [
        info,
        ...["rules", "announcements", "welcome", "roles"].map((name) => channel(name, 0, info.id)),
        talk,
        ...["general", "introductions", "media", "bot-commands", "events", "suggestions"].map((name) =>
            channel(name, 0, talk.id),
        ),
        channel("help-forum", 15, talk.id),
        staff,
        ...["staff-chat", "mod-log", "security-alerts", "tickets"].map((name) => channel(name, 0, staff.id)),
        voice,
        ...["Lounge", "Gaming", "Create a room"].map((name) => channel(name, 2, voice.id)),
    ],
    roles: [
        "Owner",
        "Admin",
        "Moderator",
        "Helper",
        "NeonFlux",
        "Event host",
        "Regular",
        "Member",
        "Artist",
        "Gamer",
    ].map((name, index) => ({
        id: id(),
        name,
        position: 20 - index,
        hoist: index < 4,
    })),
}
Object.assign(process.env, {
    NEONFLUX_SERVER_ID: serverId,
    FLUXER_CLIENT_ID: "30",
    NEONFLUX_BOT_API_SECRET: "synthetic-dashboard-demo-service-secret",
    ...(cloudflare && {
        TURNSTILE_SECRET_KEY: "synthetic-turnstile-secret",
        NEONFLUX_WEBSITE_URL: `http://127.0.0.1:${port}`,
    }),
})
globalThis.fetch = async (input) => {
    const url = String(input)
    if (cloudflare && url.endsWith("/siteverify"))
        return Response.json({ success: true, action: "verification_start", hostname: "127.0.0.1" })
    if (url.endsWith("/.well-known/fluxer")) return Response.json(fluxerDiscovery())
    if (url.endsWith("/v1/oauth2/@me"))
        return Response.json(fluxerOAuthMe({ clientId: "30", user: { id: userId, username: "Luna" } }))
    if (url.endsWith("/v1/users/@me/guilds?limit=100"))
        return Response.json([fluxerGuild({ id: serverId, name: "Neon Harbor", owner_id: userId, permissions: "32" })])
    throw new Error("The demo has no network")
}
const folder = new URL("../../../backend/convex/", import.meta.url)
const names = [
    ...(await readdir(folder)).filter((name) => name.endsWith(".ts")),
    "_generated/api.js",
    "_generated/server.js",
]
const backend = convexBackend(
    Object.fromEntries(names.map((name) => [`../convex/${name}`, () => import(new URL(name, folder).href)])),
)
const { sessionToken } = await backend.action(api.dashboard.admit, { accessToken: "synthetic-dashboard-oauth" })
const session = {
    sessionToken,
    convexUrl: "https://synthetic.invalid",
    mode: "multi",
    user: { id: userId, name: "Luna" },
    servers: [{ id: serverId, name: "Neon Harbor", icon: null }],
    ...(cloudflare && { turnstileSiteConfigured: true }),
}
void simulateBot({ backend, serverId, userId, catalog, secret: process.env.NEONFLUX_BOT_API_SECRET }).catch((error) =>
    console.error("Simulated bot stopped", error),
)
// What members see needs something they can use
const idOf = (list, name) => list.find((entry) => entry.name === name).id
const start = async (family, ...operations) => {
    let revision = 0
    for (const operation of operations)
        for (let tries = 0; tries < 20; tries++) {
            // The bot applies one change after the other, so a second one waits its turn
            const answer = await backend
                .action(api.dashboardConfiguration.queue, {
                    sessionToken,
                    serverId,
                    family,
                    operation,
                    expectedConfigRevision: revision,
                    requestId: crypto.randomUUID(),
                })
                .catch(() => undefined)
            if (answer?.queued) break
            revision = answer?.revision ?? revision
            await new Promise((resolve) => setTimeout(resolve, 700))
        }
}
void Promise.all([
    start(
        "rolepicker",
        {
            type: "menu-set",
            name: "interests",
            mode: "multi",
            roleIds: ["Artist", "Gamer"].map((name) => idOf(catalog.roles, name)),
        },
        { type: "module", enabled: true },
    ),
    start("profile", { type: "settings", enabled: true }),
    start("showcase", { type: "settings", enabled: true, channelId: idOf(catalog.channels, "media") }),
]).catch((error) => console.error("The starting settings failed", error))
// The check that lets newcomers in, with the real backend functions and the real website route. Only the bot's part is short: It hands
// out a link without a waiting time and confirms the role a moment after a check was passed
const joinedAt = new Date(Date.now() - 60000).toISOString(),
    memberRole = idOf(catalog.roles, "Member")
const member = {
    originServerId: serverId,
    userId,
    joinedAt,
    roleIds: [],
    isBot: false,
    timeoutUntil: null,
    botId: "999",
    botAuthorized: true,
    roles: [{ roleId: memberRole, permissions: "0", botCanManage: true, actorCanManage: true }],
}
const bot = async (path, body) => {
    const response = await botCall(backend, path, { serverId, ...body })
    if (!response.ok) throw new Error(`${path} answered ${response.status}: ${await response.text()}`)
    return response.json()
}
/** The rules message people react to, when the dashboard has not posted one */
const rulesPanel = () =>
    backend.run(async (ctx) => {
        const settings = await ctx.db
            .query("roleSettings")
            .withIndex("by_server", (q) => q.eq("serverId", serverId))
            .unique()
        const on = { verificationEnabled: true }
        if (settings) await ctx.db.patch(settings._id, { config: { ...settings.config, ...on } })
        else
            await ctx.db.insert("roleSettings", {
                serverId,
                dashboardRevision: 0,
                nextPanelRevision: 2,
                config: { ...defaultRolesSettings(), ...on },
            })
        const found = (
            await ctx.db
                .query("rolePanels")
                .withIndex("by_server_name", (q) => q.eq("serverId", serverId))
                .collect()
        ).find((panel) => panel.kind === "verification")
        if (found?.published?.revision === found?.revision && found?.enabled) return found
        if (found) await ctx.db.delete(found._id)
        const mappings = [{ emoji: "✅", roleId: memberRole, prerequisiteRoleIds: [], exclusionRoleIds: [] }]
        const made = await ctx.db.insert("rolePanels", {
            serverId,
            name: "rules",
            kind: "verification",
            revision: 1,
            enabled: true,
            exclusive: false,
            mappings,
            withdrawing: false,
            published: {
                revision: 1,
                publishedAt: Date.now(),
                postNo: 1,
                postGeneration: 1,
                channelId: idOf(catalog.channels, "rules"),
                messageId: id(),
                botId: "999",
                content: { content: "Be kind and have fun" },
                mappings,
                exclusive: false,
            },
        })
        return ctx.db.get(made)
    })
const newCheck = async () => {
    const panel = await rulesPanel()
    await backend.run(async (ctx) => {
        for (const row of await ctx.db.query("verificationLinks").collect()) await ctx.db.delete(row._id)
    })
    const linkToken = crypto.randomUUID().replaceAll("-", "")
    const { challengeId } = await bot("/verification/issue", {
        createdAt: Date.now(),
        context: member,
        panelName: panel.name,
        revision: panel.revision,
        messageId: panel.published.messageId,
        panelVerified: true,
        reactionPresent: true,
        linkToken,
    })
    return { linkToken, challengeId }
}
const giveRole = (challengeId) => {
    setTimeout(() => {
        bot("/verification/claim", { challengeId, context: member, panelVerified: true })
            .then(() => bot("/verification/delivery", { challengeId, outcome: "succeeded" }))
            .catch((error) => console.error("The role was not given", error))
    }, 1500)
}
const reviewed = async (challengeId) => {
    await bot("/verification/review", {
        challengeId,
        context: member,
        actor: {
            originServerId: serverId,
            userId,
            roleIds: [],
            isOwner: true,
            isAdministrator: true,
            nativePermissionAuthorized: true,
        },
        panelVerified: true,
    })
    giveRole(challengeId)
    return {}
}
/** Answers a member search with made-up people, as the bot does with Fluxer's */
const people = ["Rin", "Lena", "Marisol", "Mara", "Marko", "Jo", "Kit"].map((name, index) => ({
    id: String(1500000000000000100n + BigInt(index)),
    name,
    username: `${name.toLowerCase()}_${index + 11}`,
}))
const findPeople = async () => {
    const { jobs } = await (await botCall(backend, "/member-search/ready", { serverId })).json()
    for (const { userId, requestedAt, text } of jobs) {
        const wanted = text.toLowerCase(),
            members = people.filter(
                ({ id, name, username }) =>
                    [name.toLowerCase(), username].some((value) => value.includes(wanted)) ||
                    text.split(" ").includes(id),
            )
        await botCall(backend, "/member-search/answer", {
            originServerId: serverId,
            serverId,
            userId,
            requestedAt,
            answer: { ok: true, members },
        })
    }
}
/** Answers the member list of the verification page and carries out its changes */
const verified = new Set(["Marko", "Jo"].map((name) => idOf(people, name)))
const answerDesk = async () => {
    const { jobs } = await bot("/verification/desk/ready", {})
    for (const job of jobs) {
        if (job.kind !== "list") {
            setTimeout(() => {
                if (job.kind === "grant") verified.add(job.memberId)
                else verified.delete(job.memberId)
                bot("/verification/desk/finish", { id: job.id }).catch((error) =>
                    console.error("The change was not finished", error),
                )
            }, 1200)
            continue
        }
        const wanted = job.text.toLowerCase(),
            members = people
                .map((person, index) => ({
                    ...person,
                    role: verified.has(person.id),
                    ...(index === 0 ? { staff: true } : {}),
                }))
                .filter(({ name, username, role, staff }) =>
                    job.filter === "verified"
                        ? role
                        : job.filter === "waiting"
                          ? !role && !staff
                          : [name.toLowerCase(), username].some((value) => value.includes(wanted)),
                )
        await bot("/verification/desk/answer", { id: job.id, answer: { ok: true, members } })
    }
}
const unlimited = { check: () => ({ allowed: true, retryAfterSeconds: 0 }) }
const verificationAnswer = async (request, body) => {
    const origin = request.headers.origin,
        call = (kind, name) => (args) => backend[kind](api.verification[name], args)
    const handler = createVerificationHandler(
        origin,
        { inspect: call("action", "inspect"), start: call("action", "start"), ride: call("mutation", "ride") },
        cloudflare ? "synthetic-site-key" : "",
        { rateLimiter: unlimited, rideLimiter: unlimited },
    )
    const answered = await handler(
        new Request(new URL(request.url, origin), {
            method: "POST",
            headers: { origin, cookie: `${sessionCookieName(origin)}=${sessionToken}` },
            body,
        }),
    )
    const text = await answered.text(),
        view = JSON.parse(text).view
    if (view?.status === "solved") giveRole(view.challengeId)
    return [text, answered.status]
}
const { output } = await build({
    configFile: false,
    plugins: [tailwind()],
    logLevel: "error",
    define: { "process.env.NODE_ENV": '"production"' },
    build: { write: false, rollupOptions: { input: resolve("tests/browser/demo.jsx") } },
})
const style = output.find((file) => file.fileName.endsWith(".css")),
    entry = output.find((file) => file.isEntry)
const types = {
    css: "text/css",
    js: "text/javascript",
    woff2: "font/woff2",
    webp: "image/webp",
    avif: "image/avif",
    png: "image/png",
    svg: "image/svg+xml",
    ico: "image/x-icon",
}
const answer = async (request, response) => {
    const { pathname } = new URL(request.url, "http://demo")
    const send = (body, type, status = 200) => response.writeHead(status, { "content-type": type }).end(body)
    try {
        if (pathname === "/call") {
            const { kind, name, args } = JSON.parse(Buffer.concat(await request.toArray()).toString())
            if (!["query", "mutation", "action"].includes(kind)) return send("{}", "application/json", 400)
            try {
                const value = await backend[kind](makeFunctionReference(name), args)
                if (name === "memberSearch:request") await findPeople()
                if (name.startsWith("verificationDesk:") && kind === "mutation") await answerDesk()
                return send(JSON.stringify({ value: value ?? null }), "application/json")
            } catch (error) {
                return send(JSON.stringify({ error: String(error?.message ?? error) }), "application/json")
            }
        }
        if (pathname === "/api/verification") {
            const [text, status] = await verificationAnswer(request, Buffer.concat(await request.toArray()))
            return send(text, "application/json", status)
        }
        if (pathname === "/verify/new") return send(JSON.stringify(await newCheck()), "application/json")
        if (pathname === "/verify/staff")
            return send(
                JSON.stringify(await reviewed(Buffer.concat(await request.toArray()).toString())),
                "application/json",
            )
        const file = output.find((candidate) => `/${candidate.fileName}` === pathname)
        if (file) return send(file.code ?? file.source, types[pathname.split(".").at(-1)] ?? "application/octet-stream")
        if (/^\/(?:fonts|art|favicon)[\w./-]+$/.test(pathname) && !pathname.includes(".."))
            return send(
                await readFile(`public${pathname}`),
                types[pathname.split(".").at(-1)] ?? "application/octet-stream",
            )
        send(
            `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>NeonFlux dashboard demo</title><link rel="stylesheet" href="/${style.fileName}"></head><body><div id="app"></div><script>window.scenario=${JSON.stringify({ session, serverId, catalog })}</script><script type="module" src="/${entry.fileName}"></script></body></html>`,
            "text/html",
        )
    } catch (error) {
        send(String(error), "text/plain", 500)
    }
}
createServer((request, response) => void answer(request, response)).listen(Number(port), "127.0.0.1", () =>
    console.log(`http://127.0.0.1:${port}`),
)
