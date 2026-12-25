import assert from "node:assert/strict"
import { LINK_HOST_DEFAULTS } from "@neonflux/contracts/link-previews"
import { convexBackend } from "./convex-backend.ts"
import { botCall } from "./bot-service.ts"
import { scopedTest } from "./test-env.ts"

const secret = "synthetic-links-secret-not-a-credential-00000"
const test = scopedTest({ env: { NEONFLUX_SERVER_ID: "1", NEONFLUX_BOT_API_SECRET: secret } })
const modules = {
    "../convex/schema.ts": () => import("../convex/schema.ts"),
    "../convex/botService.ts": () => import("../convex/botService.ts"),
    "../convex/linkPreviews.ts": () => import("../convex/linkPreviews.ts"),
    "../convex/_generated/api.js": () => import("../convex/_generated/api.js"),
    "../convex/_generated/server.js": () => import("../convex/_generated/server.js"),
}
const manager = {
    originServerId: "1",
    userId: "10",
    roleIds: [],
    isOwner: false,
    isAdministrator: false,
    nativePermissionAuthorized: true,
}
async function read(response: Response): Promise<any> {
    assert.equal(response.status, 200, JSON.stringify(await response.clone().json()))
    return response.json()
}
function fixture() {
    const db = convexBackend(modules)
    let sequence = 1000
    const manage = (patch: Record<string, unknown>, actor = manager) =>
        botCall(db, "/links/manage", {
            originServerId: "1",
            serverId: "1",
            messageId: String(++sequence),
            createdAt: Date.now(),
            actor,
            managerAuthorized: true,
            operation: { type: "settings", patch },
        })
    const get = async () => (await read(await botCall(db, "/links/get", { serverId: "1" }))).settings
    return { db, manage, get }
}

test("Link previews start off with every platform's default host", async () => {
    const f = fixture()
    assert.deepEqual(await f.get(), { enabled: false, hosts: LINK_HOST_DEFAULTS, ignoredChannelIds: [] })
    assert.equal((await botCall(f.db, "/links/get", { serverId: "1" }, { secret: null })).status, 401)
    assert.equal((await botCall(f.db, "/links/get", { serverId: "2" })).status, 403)
})

test("A host changes for its platform alone, turns off and goes back to the default, which is not stored", async () => {
    const f = fixture()
    await read(await f.manage({ enabled: true, hosts: { x: "preview.example.com", tiktok: null } }))
    await read(await f.manage({ ignoredChannelIds: ["30", "31"] }))
    assert.deepEqual(await f.get(), {
        enabled: true,
        hosts: { ...LINK_HOST_DEFAULTS, x: "preview.example.com", tiktok: null },
        ignoredChannelIds: ["30", "31"],
    })
    await read(await f.manage({ hosts: { x: "default", tiktok: LINK_HOST_DEFAULTS.tiktok } }))
    assert.deepEqual((await f.get()).hosts, LINK_HOST_DEFAULTS)
    // So a later release's defaults reach a server that chose none
    const [row] = await f.db.run((ctx) => ctx.db.query("linkPreviewSettings").collect())
    assert.deepEqual(row!.hosts, {})
    const entries = await f.db.run((ctx) => ctx.db.query("auditLogEntries").collect())
    assert(entries.some((entry) => entry.feature === "links" && entry.summary.includes("preview.example.com")))
})

test("Hosts must be plain domains outside the platforms, and only a manager changes them", async () => {
    const f = fixture()
    for (const host of [
        "https://example.com",
        "example.com/path",
        "localhost",
        "x.com",
        "www.reddit.com",
        "EXAMPLE.com",
        "",
    ])
        assert.equal((await f.manage({ hosts: { x: host } })).status, 400, host)
    assert.equal((await f.manage({})).status, 400)
    assert.equal((await f.manage({ ignoredChannelIds: ["30", "30"] })).status, 400)
    assert.equal((await f.manage({ enabled: true }, { ...manager, nativePermissionAuthorized: false })).status, 403)
})
