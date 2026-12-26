import assert from "node:assert/strict"
import type { TestContext } from "node:test"
import type {
    ResponseDefinition,
    ResponseEvaluateInput,
    ResponseEvaluateRequest,
    ResponseEvaluateResult,
    ResponseManageResult,
} from "@neonflux/contracts/responses"
import { cleanupResponses } from "../convex/responses.ts"
import { backupWriteConfig } from "../convex/backupWrites.ts"
import { applyResponseConfiguration } from "../convex/configurationResponses.ts"
import { retentionPass } from "../convex/retentionStore.ts"
import { internal } from "../convex/_generated/api.js"
import { CLEANUP_BATCH, RECEIPT_RETENTION } from "../convex/responseDomain.ts"
import { convexBackend } from "./convex-backend.ts"
import { botCall } from "./bot-service.ts"
import { scopedTest, setTestEnv } from "./test-env.ts"

const serverId = "10"
const secret = "synthetic-response-api-secret-0000000000000"
const modules = {
    "../convex/schema.ts": () => import("../convex/schema.ts"),
    "../convex/botService.ts": () => import("../convex/botService.ts"),
    "../convex/afk.ts": () => import("../convex/afk.ts"),
    "../convex/responses.ts": () => import("../convex/responses.ts"),
    "../convex/_generated/api.js": () => import("../convex/_generated/api.js"),
    "../convex/_generated/server.js": () => import("../convex/_generated/server.js"),
}

const test = scopedTest({
    env: { NEONFLUX_SERVER_ID: serverId, NEONFLUX_BOT_API_SECRET: secret },
})

function fixture(ctx: TestContext) {
    let now = 1700000000000
    let sequence = 1000
    ctx.mock.method(Date, "now", () => now)
    const t = convexBackend(modules)
    const post = (path: string, body: unknown) => botCall(t, path, body)
    const management = (
        operation: unknown,
        kind: "custom" | "auto" = "custom",
        extras: Record<string, unknown> = {},
    ) => ({
        serverId,
        messageId: String(++sequence),
        createdAt: now,
        actorId: "20",
        adminAuthorized: true,
        kind,
        operation,
        ...extras,
    })
    const event = (content: string, extras: Partial<ResponseEvaluateRequest> = {}): ResponseEvaluateRequest => ({
        serverId,
        messageId: String(++sequence),
        createdAt: now,
        channelId: "30",
        userId: "20",
        userName: "Synthetic User",
        roleIds: [],
        content,
        ...extras,
    })
    const manage = async (operation: unknown, kind: "custom" | "auto" = "custom") =>
        read<ResponseManageResult>(await post("/responses/manage", management(operation, kind)))
    const create = async (
        name: string,
        kind: "custom" | "auto" = "custom",
        extras: Record<string, unknown> = {},
    ): Promise<ResponseDefinition> => {
        const result = await manage(
            {
                type: "create",
                name,
                reply: { type: "text", text: "Reply" },
                ...(kind === "auto" ? { trigger: { mode: "exact", text: "Hello" } } : {}),
                ...extras,
            },
            kind,
        )
        assert.ok(!result.duplicate && result.type === "definition")
        return result.definition
    }
    const evaluate = async (content: string, extras: Partial<ResponseEvaluateInput> = {}) =>
        read<ResponseEvaluateResult>(await post("/responses/evaluate", { ...event(content), ...extras }))
    const enable = (customEnabled = true, autoEnabled = true) =>
        t.run((c) => c.db.insert("responseSettings", { serverId, customEnabled, autoEnabled }))
    return {
        t,
        post,
        management,
        event,
        manage,
        create,
        evaluate,
        enable,
        now: () => now,
        advance: (ms: number) => {
            now += ms
        },
    }
}

async function read<T>(response: Response): Promise<T> {
    assert.equal(response.status, 200)
    return (await response.json()) as T
}

async function error(response: Response, status: number, message: string) {
    assert.equal(response.status, status)
    assert.deepEqual(await response.json(), { error: message })
}

test("All response routes authenticate before body parsing and hide invalid configuration", async (ctx) => {
    const f = fixture(ctx)
    for (const path of ["/responses/manage", "/responses/evaluate"]) {
        await error(await botCall(f.t, path, "private synthetic malformed body", { secret: null }), 401, "Unauthorized")
        await error(await f.post(path, null), 400, "Invalid request")
        const denied = await f.post(path, { serverId: "11" })
        assert.equal(denied.status, 403)
        assert.deepEqual(await denied.json(), { error: "Server not allowed", code: "NEONFLUX_SCOPE_DENIED" })
    }
    setTestEnv({ NEONFLUX_BOT_API_SECRET: "synthetic-short" })
    await error(await f.post("/responses/manage", null), 503, "Backend not configured")
})

test("Management requires trusted current admin authority and fresh canonical event identity", async (ctx) => {
    const f = fixture(ctx)
    await error(
        await f.post("/responses/manage", f.management({ type: "list" }, "custom", { adminAuthorized: false })),
        403,
        "Administrator permission required",
    )
    // The contract makes adminAuthorized a boolean, so a missing or other value is malformed
    for (const adminAuthorized of [undefined, "true", 1]) {
        await error(
            await f.post("/responses/manage", f.management({ type: "list" }, "custom", { adminAuthorized })),
            400,
            "Invalid definition",
        )
    }
    for (const extras of [{ messageId: "01" }, { actorId: "0" }, { createdAt: -1 }, { createdAt: 1.5 }]) {
        await error(
            await f.post("/responses/manage", f.management({ type: "list" }, "custom", extras)),
            400,
            "Invalid definition",
        )
    }
    for (const createdAt of [f.now() - 15 * 60 * 1000 - 1, f.now() + 60001]) {
        await error(
            await f.post("/responses/manage", f.management({ type: "list" }, "custom", { createdAt })),
            400,
            "Invalid source event",
        )
    }
    assert.equal((await f.t.run((c) => c.db.query("responseReceipts").collect())).length, 0)
})

test("Create, show, update, list, disable, enable and delete preserve canonical definitions", async (ctx) => {
    const f = fixture(ctx)
    const created = await f.create("  Salute  ")
    assert.deepEqual(created, {
        kind: "custom",
        name: "salute",
        reply: { type: "text", text: "Reply" },
        channelIds: [],
        roleIds: [],
        cooldownSeconds: 5,
        priority: 0,
        enabled: true,
        createdAt: f.now(),
        updatedAt: f.now(),
    })
    const embed = {
        type: "embed",
        embed: { title: " Hello ", description: "Details for {user.name}", color: 0xffffff },
    }
    for (const op of [
        { type: "update", name: "salute", field: "response", reply: embed },
        { type: "update", name: "salute", field: "channels", channelIds: ["30", "30", "31"] },
        { type: "update", name: "salute", field: "roles", roleIds: ["40", "40"] },
        { type: "update", name: "salute", field: "cooldown", cooldownSeconds: 3600 },
        { type: "disable", name: "salute" },
    ])
        assert.ok(!(await f.manage(op)).duplicate)
    const shown = await f.manage({ type: "show", name: "SALUTE" })
    assert.ok(!shown.duplicate && shown.type === "definition")
    assert.deepEqual(shown.definition.reply, embed)
    assert.deepEqual(shown.definition.channelIds, ["30", "31"])
    assert.deepEqual(shown.definition.roleIds, ["40"])
    assert.equal(shown.definition.enabled, false)
    assert.equal(shown.definition.cooldownSeconds, 3600)
    await f.manage({ type: "enable", name: "salute" })
    const listed = await f.manage({ type: "list" })
    assert.ok(!listed.duplicate && listed.type === "list")
    assert.equal(listed.moduleEnabled, false)
    assert.equal(listed.definitions[0]?.enabled, true)
    assert.deepEqual(await f.manage({ type: "delete", name: "salute" }), {
        duplicate: false,
        type: "deleted",
        kind: "custom",
        name: "salute",
    })
    await error(
        await f.post("/responses/manage", f.management({ type: "show", name: "salute" })),
        404,
        "Definition not found",
    )
})

test("Listing is sorted and paged and names are unique per kind with a combined definition limit", async (ctx) => {
    const f = fixture(ctx)
    for (let i = 11; i >= 1; i--) await f.create(`rule${String(i).padStart(3, "0")}`)
    const page = await f.manage({ type: "list", page: 2 })
    assert.ok(!page.duplicate && page.type === "list")
    assert.equal(page.total, 11)
    assert.equal(page.totalPages, 2)
    assert.equal(page.definitions[0]?.name, "rule011")
    await error(await f.post("/responses/manage", f.management({ type: "list", page: 3 })), 400, "Invalid request")
    await error(
        await f.post(
            "/responses/manage",
            f.management({ type: "create", name: "RULE001", reply: { type: "text", text: "Second" } }),
        ),
        409,
        "Definition already exists",
    )
    await f.create("rule001", "auto")
    for (let i = 12; i <= 99; i++) await f.create(`rule${String(i).padStart(3, "0")}`)
    await error(
        await f.post(
            "/responses/manage",
            f.management({ type: "create", name: "overflow", reply: { type: "text", text: "Reply" } }),
        ),
        429,
        "Definition limit reached",
    )
})

test("Response management cannot create definitions using leveling built-in names", async (ctx) => {
    const f = fixture(ctx)
    for (const kind of ["custom", "auto"] as const) {
        for (const builtin of ["level", "rank", "leaderboard"]) {
            for (const name of [builtin, `  ${builtin.toUpperCase()}  `]) {
                const operation = {
                    type: "create",
                    name,
                    reply: { type: "text", text: "Reply" },
                    ...(kind === "auto" ? { trigger: { mode: "exact", text: "Hello" } } : {}),
                }
                await error(await f.post("/responses/manage", f.management(operation, kind)), 400, "Invalid definition")
            }
        }
    }
    assert.deepEqual(await f.t.run((c) => c.db.query("responseDefinitions").collect()), [])
    assert.deepEqual(await f.t.run((c) => c.db.query("responseReceipts").collect()), [])
    await f.create("level-help")
    await f.create("rank-help", "auto")
})

test("Domain validation rejects reserved names, scripts, unknown templates and oversized values", async (ctx) => {
    const f = fixture(ctx)
    for (const name of [
        "ping",
        "afk",
        "custom",
        "auto",
        "welcome",
        "goodbye",
        "event",
        "cleanup",
        "milestone",
        "suggest",
        "recovery",
        "With Space",
        "x".repeat(33),
        "-bad",
    ]) {
        await error(
            await f.post(
                "/responses/manage",
                f.management({ type: "create", name, reply: { type: "text", text: "Reply" } }),
            ),
            400,
            "Invalid definition",
        )
    }
    for (const reply of [
        { type: "text", text: " " },
        { type: "text", text: "x".repeat(2001) },
        { type: "text", text: "{unknown}" },
        { type: "script", text: "Synthetic script" },
        { type: "embed", embed: { title: "x".repeat(257), description: "Description" } },
        { type: "embed", embed: { title: "", description: "x".repeat(4001) } },
        { type: "embed", embed: { title: "", description: " " } },
        { type: "embed", embed: { title: "", description: "Description", color: -1 } },
        { type: "embed", embed: { title: "", description: "Description", color: 0x1000000 } },
    ])
        await error(
            await f.post("/responses/manage", f.management({ type: "create", name: "valid", reply })),
            400,
            "Invalid definition",
        )
    await f.create("valid")
    // A scope holds as many channels and roles as a server can have
    const channels = Array.from({ length: 500 }, (_, i) => String(100000000000000000n + BigInt(i))),
        roles = Array.from({ length: 250 }, (_, i) => String(200000000000000000n + BigInt(i)))
    await f.manage({ type: "update", name: "valid", field: "channels", channelIds: channels })
    await f.manage({ type: "update", name: "valid", field: "roles", roleIds: roles })
    const scoped = await f.manage({ type: "show", name: "valid" })
    assert.ok(!scoped.duplicate && scoped.type === "definition")
    assert.deepEqual([scoped.definition.channelIds, scoped.definition.roleIds], [channels, roles])
    for (const operation of [
        { type: "update", name: "valid", field: "channels", channelIds: Array(501).fill("30") },
        { type: "update", name: "valid", field: "roles", roleIds: Array(251).fill("30") },
        { type: "update", name: "valid", field: "roles", roleIds: ["01"] },
        { type: "update", name: "valid", field: "cooldown", cooldownSeconds: 3601 },
        { type: "update", name: "valid", field: "cooldown", cooldownSeconds: 0.5 },
        { type: "update", name: "valid", field: "priority", priority: 1 },
    ])
        await error(await f.post("/responses/manage", f.management(operation)), 400, "Invalid definition")
    for (const trigger of [
        { mode: "regex", text: "Hello" },
        { mode: "exact", text: " " },
        { mode: "contains", text: "x".repeat(201) },
    ]) {
        await error(
            await f.post(
                "/responses/manage",
                f.management(
                    { type: "create", name: "automatic", reply: { type: "text", text: "Reply" }, trigger },
                    "auto",
                ),
            ),
            400,
            "Invalid definition",
        )
    }
    assert.equal((await f.t.run((c) => c.db.query("responseDefinitions").collect())).length, 1)
    // Names that no built-in command uses are free for a server's own commands
    for (const name of ["pings", "customs", "autos"]) await f.create(name)
})

test("Validators remain authoritative when called through internal mutation entry points", async (ctx) => {
    const f = fixture(ctx)
    await assert.rejects(
        f.t.mutation(internal.responses.manage, {
            request: f.management({ type: "create", name: "bad", reply: { type: "text", text: "{secret}" } }),
        }),
    )
    await assert.rejects(
        f.t.mutation(internal.responses.manage, {
            request: f.management({ type: "list" }, "custom", { adminAuthorized: false }),
        }),
    )
    assert.deepEqual(await f.t.run((c) => c.db.query("responseDefinitions").collect()), [])
})

test("Custom commands match a whole first token and render only supported templates once", async (ctx) => {
    const f = fixture(ctx)
    await f.enable()
    await f.create("greet", "custom", {
        reply: { type: "text", text: "{user.name}|{user.id}|{user.mention}|{channel.id}|{server.id}|{args}" },
    })
    assert.deepEqual(await f.evaluate("!greeting"), { send: false, customNames: ["greet"] })
    const reply = await f.evaluate("  !GREET   arbitrary {user.id} <@999>  ", { userName: "Name {server.id}" })
    assert.ok(reply.send)
    assert.equal(reply.ruleName, "greet")
    assert.deepEqual(reply.reply, { type: "text", text: "Name {server.id}|20|<@20>|30|10|arbitrary {user.id} <@999>" })
})

test("A custom command says its own words when nothing is typed after it", async (ctx) => {
    const f = fixture(ctx)
    await f.enable()
    await f.create("hug", "custom", {
        reply: { type: "embed", embed: { title: "{args|A hug}", description: "{user.name} hugs {args|everyone}" } },
    })
    const said = async (content: string, userId: string) => {
        const answer = await f.evaluate(content, { userId })
        assert.ok(answer.send && answer.reply.type === "embed")
        return [answer.reply.embed.title, answer.reply.embed.description]
    }
    assert.deepEqual(await said("!hug", "20"), ["A hug", "Synthetic User hugs everyone"])
    assert.deepEqual(await said("!hug   ", "21"), ["A hug", "Synthetic User hugs everyone"])
    assert.deepEqual(await said("!hug Alex", "22"), ["Alex", "Synthetic User hugs Alex"])
    // Only the words after the command can be missing, and a placeholder inside the text would not be filled in
    for (const text of ["Hi {user.name|you}", "Hi {args|{user.name}}", "Hi {args|every{one}"])
        await error(
            await f.post(
                "/responses/manage",
                f.management({ type: "create", name: "refused", reply: { type: "text", text } }),
            ),
            400,
            "Invalid definition",
        )
})

test("Automatic ordering uses priority, exact mode, then stable name and excludes every prefix message", async (ctx) => {
    const f = fixture(ctx)
    await f.enable()
    await f.create("zexact", "auto")
    await f.create("contains", "auto", { trigger: { mode: "contains", text: "  hello  " } })
    await f.create("aexact", "auto")
    const first = await f.evaluate(" HELLO ")
    assert.ok(first.send)
    assert.equal(first.ruleName, "aexact")
    await f.manage({ type: "update", name: "contains", field: "priority", priority: 100 }, "auto")
    const second = await f.evaluate("Hello", { userId: "21" })
    assert.ok(second.send)
    assert.equal(second.ruleName, "contains")
    for (const content of ["!unknown Hello", " !unknown Hello", "!", "\n!ping Hello"])
        assert.deepEqual(await f.evaluate(content), { send: false })
    await f.manage(
        { type: "update", name: "contains", field: "trigger", trigger: { mode: "exact", text: "Changed" } },
        "auto",
    )
    await f.manage({ type: "disable", name: "zexact" }, "auto")
    await f.manage({ type: "disable", name: "aexact" }, "auto")
    assert.deepEqual(await f.evaluate("Hello", { userId: "22" }), { send: false })
    const changed = await f.evaluate("changed", { userId: "22" })
    assert.ok(changed.send)
    assert.equal(changed.ruleName, "contains")
})

test("Channel and any-role scopes apply together in the backend", async (ctx) => {
    const f = fixture(ctx)
    await f.enable()
    await f.create("scoped")
    await f.manage({ type: "update", name: "scoped", field: "channels", channelIds: ["30"] })
    await f.manage({ type: "update", name: "scoped", field: "roles", roleIds: ["40", "41"] })
    assert.deepEqual(await f.evaluate("!scoped", { channelId: "31", roleIds: ["40"] }), { send: false, defined: true })
    assert.deepEqual(await f.evaluate("!scoped", { roleIds: [] }), { send: false, defined: true })
    assert.deepEqual(await f.evaluate("!scoped", { roleIds: ["42"] }), { send: false, defined: true })
    assert.equal((await f.evaluate("!scoped", { roleIds: ["41"] })).send, true)
    await f.manage({ type: "update", name: "scoped", field: "channels", channelIds: [] })
    await f.manage({ type: "update", name: "scoped", field: "roles", roleIds: [] })
    assert.equal((await f.evaluate("!scoped", { channelId: "99", userId: "22" })).send, true)
})

test("An unknown command lists the custom commands the member could use here, for a typo hint", async (ctx) => {
    const f = fixture(ctx)
    await f.enable()
    await f.create("open")
    await f.create("elsewhere")
    await f.manage({ type: "update", name: "elsewhere", field: "channels", channelIds: ["30"] })
    await f.create("rolelimited")
    await f.manage({ type: "update", name: "rolelimited", field: "roles", roleIds: ["40"] })
    await f.create("paused")
    await f.manage({ type: "disable", name: "paused" })
    await f.create("automatic", "auto")
    assert.deepEqual(await f.evaluate("!opne", { channelId: "31" }), { send: false, customNames: ["open"] })
    assert.deepEqual(await f.evaluate("!opne", { channelId: "30" }), {
        send: false,
        customNames: ["elsewhere", "open"],
    })
    await f.manage({ type: "disable", name: "open" })
    await f.manage({ type: "disable", name: "elsewhere" })
    assert.deepEqual(await f.evaluate("!opne"), { send: false })
    await f.manage({ type: "enable", name: "open" })
    assert.deepEqual(await f.evaluate("plain chat"), { send: false })
})

test("Channel restrictions treat a message in a thread as in its parent channel", async (ctx) => {
    const f = fixture(ctx)
    await f.enable()
    await f.create("scoped")
    await f.manage({ type: "update", name: "scoped", field: "channels", channelIds: ["30"] })
    assert.deepEqual(await f.evaluate("!scoped", { channelId: "31" }), { send: false, defined: true })
    assert.equal((await f.evaluate("!scoped", { channelId: "31", parentChannelId: "30", userId: "22" })).send, true)
    await assert.rejects(f.evaluate("!scoped", { channelId: "31", parentChannelId: "31", userId: "23" }))
})

test("Both module switches preserve definitions and management remains available while off", async (ctx) => {
    const f = fixture(ctx)
    await f.enable()
    await f.create("customrule")
    await f.create("automatic", "auto")
    for (const kind of ["custom", "auto"] as const) await f.manage({ type: "module", enabled: false }, kind)
    // A command that exists is known while custom commands are off, so the bot does not take it for a typo
    assert.deepEqual(await f.evaluate("!customrule"), { send: false, defined: true })
    assert.deepEqual(await f.evaluate("!customrul"), { send: false })
    for (const kind of ["custom", "auto"] as const) {
        const added = await f.manage(
            {
                type: "create",
                name: "addedwhileoff",
                reply: { type: "text", text: "Reply" },
                ...(kind === "auto" ? { trigger: { mode: "exact", text: "Hello" } } : {}),
            },
            kind,
        )
        assert.ok(!added.duplicate && added.type === "definition" && added.moduleOff === true)
        await f.manage({ type: "delete", name: "addedwhileoff" }, kind)
    }
    assert.deepEqual(await f.evaluate("Hello"), { send: false, autoIdle: true })
    const result = await f.manage({ type: "list" })
    assert.ok(!result.duplicate && result.type === "list")
    assert.equal(result.total, 1)
    assert.equal(result.moduleEnabled, false)
    await f.manage({
        type: "update",
        name: "customrule",
        field: "response",
        reply: { type: "text", text: "Changed while off" },
    })
    await f.manage({ type: "module", enabled: true })
    const response = await f.evaluate("!customrule")
    assert.ok(response.send)
    assert.deepEqual(response.reply, { type: "text", text: "Changed while off" })
})

test("Rendered bounds are checked after substitutions for text and embed fields", async (ctx) => {
    const f = fixture(ctx)
    await f.enable()
    await f.create("args", "custom", { reply: { type: "text", text: "You wrote {args}, twice {args}" } })
    // What the member typed is cut so that the answer fits, and never in the middle of an emoji
    const long = await f.evaluate(`!args ${"😀".repeat(1500)}`)
    assert.ok(long.send && long.reply.type === "text")
    assert.ok(long.reply.text.length > 1990 && long.reply.text.length <= 2000)
    assert.ok(long.reply.text.startsWith("You wrote 😀") && long.reply.text.isWellFormed())
    await f.create("embed", "auto", {
        reply: {
            type: "embed",
            embed: { title: "{user.name}{user.name}", description: "{args}Description", color: 1 },
        },
    })
    await error(
        await f.post("/responses/evaluate", f.event("Hello", { userName: "n".repeat(200) })),
        400,
        "Rendered response exceeds limits",
    )
    await f.manage(
        {
            type: "update",
            name: "embed",
            field: "response",
            reply: { type: "embed", embed: { title: "{user.name}", description: "{args}Description", color: 1 } },
        },
        "auto",
    )
    const rendered = await f.evaluate("hello")
    assert.ok(rendered.send)
    assert.deepEqual(rendered.reply, {
        type: "embed",
        embed: { title: "Synthetic User", description: "Description", color: 1 },
    })
})

test("Stored and rendered required fields must remain nonempty after SDK field normalization", async (ctx) => {
    const f = fixture(ctx)
    await f.enable()
    for (const reply of [
        { type: "text", text: " \u000c\u202e " },
        { type: "embed", embed: { title: "Title", description: "\u202e" } },
    ])
        await error(
            await f.post("/responses/manage", f.management({ type: "create", name: "normalized", reply })),
            400,
            "Invalid definition",
        )
    await f.create("normalized", "custom", { reply: { type: "text", text: "{user.name}" } })
    await error(
        await f.post(
            "/responses/manage",
            f.management({
                type: "update",
                name: "normalized",
                field: "response",
                reply: { type: "text", text: "\u202e" },
            }),
        ),
        400,
        "Invalid definition",
    )
    await error(
        await f.post("/responses/evaluate", f.event("!normalized", { userName: "\u202e" })),
        400,
        "Rendered response exceeds limits",
    )
    await f.manage({
        type: "update",
        name: "normalized",
        field: "response",
        reply: { type: "embed", embed: { title: "", description: "{user.name}" } },
    })
    await error(
        await f.post("/responses/evaluate", f.event("!normalized", { userName: "\u202e" })),
        400,
        "Rendered response exceeds limits",
    )
    for (const mode of ["exact", "contains"]) {
        await error(
            await f.post(
                "/responses/manage",
                f.management(
                    {
                        type: "create",
                        name: "trigger-normalized",
                        trigger: { mode, text: " \u000c\u202e " },
                        reply: { type: "text", text: "Reply" },
                    },
                    "auto",
                ),
            ),
            400,
            "Invalid definition",
        )
    }
    await f.create("trigger-normalized", "auto")
    await error(
        await f.post(
            "/responses/manage",
            f.management(
                {
                    type: "update",
                    name: "trigger-normalized",
                    field: "trigger",
                    trigger: { mode: "exact", text: "\u202e" },
                },
                "auto",
            ),
        ),
        400,
        "Invalid definition",
    )
})

test("Setting a cooldown to zero ends a wait that was already running", async (ctx) => {
    const f = fixture(ctx)
    await f.enable()
    await f.create("wait")
    await f.manage({ type: "update", name: "wait", field: "cooldown", cooldownSeconds: 60 })
    assert.equal((await read<ResponseEvaluateResult>(await f.post("/responses/evaluate", f.event("!wait")))).send, true)
    assert.equal(
        (await read<ResponseEvaluateResult>(await f.post("/responses/evaluate", f.event("!wait")))).send,
        false,
    )
    await f.manage({ type: "update", name: "wait", field: "cooldown", cooldownSeconds: 0 })
    assert.equal((await read<ResponseEvaluateResult>(await f.post("/responses/evaluate", f.event("!wait")))).send, true)
})

test("Immutable event receipts prevent lost-response retries and concurrent duplicate evaluations", async (ctx) => {
    const f = fixture(ctx)
    await f.enable()
    await f.create("once")
    await f.manage({ type: "update", name: "once", field: "cooldown", cooldownSeconds: 0 })
    const event = f.event("!once")
    const results = await Promise.all([f.post("/responses/evaluate", event), f.post("/responses/evaluate", event)])
    const values = await Promise.all(results.map((r) => read<ResponseEvaluateResult>(r)))
    assert.equal(values.filter((v) => v.send).length, 1)
    assert.deepEqual(await read(await f.post("/responses/evaluate", event)), { send: false, defined: true })
    const receipts = await f.t.run((c) => c.db.query("responseReceipts").collect())
    assert.equal(receipts.filter((r) => r.messageId === event.messageId).length, 1)
    assert.ok(
        receipts.every((r) => !Object.keys(r).some((k) => ["content", "userName", "roleIds", "reply"].includes(k))),
    )
})

test("Management replay stays duplicate after delete and recreate and after a module switch", async (ctx) => {
    const f = fixture(ctx)
    const create = f.management({ type: "create", name: "original", reply: { type: "text", text: "Original" } })
    assert.equal((await read<ResponseManageResult>(await f.post("/responses/manage", create))).duplicate, false)
    await f.manage({ type: "delete", name: "original" })
    await f.create("original", "custom", { reply: { type: "text", text: "Replacement" } })
    assert.deepEqual(await read(await f.post("/responses/manage", create)), { duplicate: true })
    const module = f.management({ type: "module", enabled: false })
    await f.post("/responses/manage", module)
    await f.manage({ type: "module", enabled: true })
    assert.deepEqual(await read(await f.post("/responses/manage", module)), { duplicate: true })
    const shown = await f.manage({ type: "show", name: "original" })
    assert.ok(!shown.duplicate && shown.type === "definition")
    assert.deepEqual(shown.definition.reply, { type: "text", text: "Replacement" })
})

test("Cooldown is per definition and user across channels", async (ctx) => {
    const f = fixture(ctx)
    await f.enable()
    await f.create("cool")
    const event = f.event("!cool")
    assert.equal((await read<ResponseEvaluateResult>(await f.post("/responses/evaluate", event))).send, true)
    assert.deepEqual(await f.evaluate("!cool", { channelId: "31" }), { send: false, defined: true })
    assert.equal((await f.evaluate("!cool", { channelId: "31", userId: "21" })).send, true)
    f.advance(4999)
    assert.deepEqual(await f.evaluate("!cool"), { send: false, defined: true })
    f.advance(1)
    assert.equal((await f.evaluate("!cool")).send, true)
    assert.deepEqual(await read(await f.post("/responses/evaluate", event)), { send: false, defined: true })
})

test("Delete preserves receipts and AFK records and old cooldowns do not bind a recreated definition", async (ctx) => {
    const f = fixture(ctx)
    await f.enable()
    await f.create("delete")
    const event = f.event("!delete")
    assert.equal((await read<ResponseEvaluateResult>(await f.post("/responses/evaluate", event))).send, true)
    await f.t.run((c) =>
        c.db.insert("afkStatuses", { serverId, userId: "20", reason: "Synthetic AFK", since: f.now() }),
    )
    await f.manage({ type: "delete", name: "delete" })
    await f.create("delete")
    assert.deepEqual(await read(await f.post("/responses/evaluate", event)), { send: false, defined: true })
    assert.equal((await f.evaluate("!delete")).send, true)
    assert.equal((await f.t.run((c) => c.db.query("afkStatuses").collect())).length, 1)
})

test("Cleanup expires receipts and cooldowns in bounded batches", async (ctx) => {
    const f = fixture(ctx)
    await f.enable()
    await f.create("expiry")
    const event = f.event("!expiry")
    assert.equal((await read<ResponseEvaluateResult>(await f.post("/responses/evaluate", event))).send, true)
    f.advance(5000)
    const first = await f.t.run((ctx) => retentionPass(ctx, cleanupResponses))
    assert.deepEqual(first, { receiptsDeleted: 0, cooldownsDeleted: 1, more: false })
    f.advance(RECEIPT_RETENTION)
    const second = await f.t.run((ctx) => retentionPass(ctx, cleanupResponses))
    assert.deepEqual(second, { receiptsDeleted: 2, cooldownsDeleted: 0, more: false })
    await error(await f.post("/responses/evaluate", event), 400, "Invalid source event")
    await f.t.run(async (c) => {
        for (let i = 0; i <= CLEANUP_BATCH; i++)
            await c.db.insert("responseReceipts", { serverId, messageId: String(5000 + i), expiresAt: 2 })
    })
    assert.equal((await f.t.run((ctx) => retentionPass(ctx, cleanupResponses))).receiptsDeleted, CLEANUP_BATCH)
    assert.equal((await f.t.run((ctx) => retentionPass(ctx, cleanupResponses))).receiptsDeleted, 1)
    assert.equal((await f.t.run((c) => c.db.query("responseReceipts").collect())).length, 0)
})

test("Only a reply reserves its message, so silent evaluations write nothing", async (ctx) => {
    const f = fixture(ctx)
    const receipts = async (messageId: string) =>
        (await f.t.run((c) => c.db.query("responseReceipts").collect())).filter((row) => row.messageId === messageId)
            .length
    const noMatch = f.event("!future"),
        plain = f.event("Hello")
    assert.deepEqual(await read(await f.post("/responses/evaluate", noMatch)), { send: false })
    assert.deepEqual(await read(await f.post("/responses/evaluate", plain)), { send: false, autoIdle: true })
    assert.equal((await receipts(noMatch.messageId)) + (await receipts(plain.messageId)), 0)
    assert.equal((await f.t.run((c) => c.db.query("responseSettings").collect())).length, 0)
    await f.create("future")
    await f.manage({ type: "update", name: "future", field: "cooldown", cooldownSeconds: 0 })
    await f.manage({ type: "module", enabled: true })
    // A message that matched nothing at first may reply after a definition appears, and then exactly once
    assert.equal((await read<ResponseEvaluateResult>(await f.post("/responses/evaluate", noMatch))).send, true)
    assert.deepEqual(await read(await f.post("/responses/evaluate", noMatch)), { send: false, defined: true })
    assert.equal(await receipts(noMatch.messageId), 1)
    await f.manage({ type: "module", enabled: false })
    const disabled = f.event("!future")
    assert.deepEqual(await read(await f.post("/responses/evaluate", disabled)), { send: false, defined: true })
    assert.equal(await receipts(disabled.messageId), 0)
    await f.manage({ type: "module", enabled: true })
    assert.equal((await read<ResponseEvaluateResult>(await f.post("/responses/evaluate", disabled))).send, true)
})

test("The autoresponder test picks what evaluate picks, reports a cooldown fall-through and writes nothing but its own receipt", async (ctx) => {
    const f = fixture(ctx)
    await f.enable()
    const sample = (text: string, extras: Record<string, unknown> = {}) => ({
        type: "test",
        text,
        channelId: "30",
        roleIds: [],
        ...extras,
    })
    const test = (text: string, extras: Record<string, unknown> = {}) => f.manage(sample(text, extras), "auto")
    const snapshot = () =>
        f.t.run(async (c) => ({
            audits: await c.db.query("auditLogEntries").collect(),
            revisions: await c.db.query("serverConfigurationRevisions").collect(),
            cooldowns: await c.db.query("responseCooldowns").collect(),
            settings: await c.db.query("responseSettings").collect(),
            definitions: await c.db.query("responseDefinitions").collect(),
            receipts: (await c.db.query("responseReceipts").collect()).length,
        }))
    await f.create("wave", "auto")
    await f.create("salute", "auto", { trigger: { mode: "contains", text: "hello" } })
    await f.manage({ type: "update", name: "salute", field: "priority", priority: 10 }, "auto")
    await f.manage({ type: "update", name: "wave", field: "cooldown", cooldownSeconds: 60 }, "auto")
    await f.manage({ type: "update", name: "salute", field: "cooldown", cooldownSeconds: 60 }, "auto")
    const before = await snapshot()
    // The winner is the one evaluate picks, and trying a sample sets no cooldown
    assert.deepEqual(await test("Hello"), {
        duplicate: false,
        type: "test",
        outcome: "answer",
        answer: { name: "salute", mode: "contains", priority: 10 },
    })
    assert.deepEqual(await test("nothing here"), { duplicate: false, type: "test", outcome: "none" })
    const after = await snapshot()
    assert.deepEqual({ ...after, receipts: 0 }, { ...before, receipts: 0 })
    // Each test reserved only its own command message
    assert.equal(after.receipts, before.receipts + 2)
    const real = await f.evaluate("Hello")
    assert.ok(real.send)
    assert.equal(real.ruleName, "salute")
    // The better match is cooling down for this member, so the next one would answer
    assert.deepEqual(await test("Hello"), {
        duplicate: false,
        type: "test",
        outcome: "answer",
        answer: { name: "wave", mode: "exact", priority: 0 },
        cooling: "salute",
    })
    const next = await f.evaluate("Hello")
    assert.ok(next.send)
    assert.equal(next.ruleName, "wave")
    // Only matches in their cooldown leave nothing to answer now
    assert.deepEqual(await test("Hello"), { duplicate: false, type: "test", outcome: "cooling", cooling: "salute" })
    assert.deepEqual(await f.evaluate("Hello"), { send: false })
    // Another member has no cooldown
    const other = async (text: string, extras: Record<string, unknown> = {}) =>
        read<ResponseManageResult>(
            await f.post("/responses/manage", f.management(sample(text, extras), "auto", { actorId: "21" })),
        )
    assert.deepEqual(await other("Hello"), {
        duplicate: false,
        type: "test",
        outcome: "answer",
        answer: { name: "salute", mode: "contains", priority: 10 },
    })
    // Channel and role scopes apply to the sample like to a message, and a thread counts as its parent
    await f.manage({ type: "update", name: "salute", field: "channels", channelIds: ["31"] }, "auto")
    await f.manage({ type: "update", name: "wave", field: "roles", roleIds: ["41"] }, "auto")
    assert.deepEqual(await test("Hello"), { duplicate: false, type: "test", outcome: "none" })
    assert.deepEqual(await test("Hello", { channelId: "31" }), {
        duplicate: false,
        type: "test",
        outcome: "cooling",
        cooling: "salute",
    })
    assert.deepEqual(await test("Hello", { roleIds: ["41"] }), {
        duplicate: false,
        type: "test",
        outcome: "cooling",
        cooling: "wave",
    })
    assert.equal(
        ((await other("Hello", { channelId: "32", parentChannelId: "31" })) as { outcome?: string }).outcome,
        "answer",
    )
    // Text that starts with the prefix never triggers, and a module switched off answers nothing
    assert.deepEqual(await test("!Hello"), { duplicate: false, type: "test", outcome: "prefix" })
    await f.manage({ type: "module", enabled: false }, "auto")
    assert.deepEqual(await test("Hello"), { duplicate: false, type: "test", outcome: "off" })
})

test("Role IDs are requested only when a definition could reply", async (ctx) => {
    const f = fixture(ctx)
    await f.enable()
    const { roleIds: _roleIds, ...unscoped } = f.event("!open")
    const withoutRoles = (content: string, extras: Partial<ResponseEvaluateRequest> = {}) => {
        const { roleIds: _, ...event } = f.event(content, extras)
        return event
    }
    await f.create("open")
    await f.create("scoped")
    await f.manage({ type: "update", name: "scoped", field: "roles", roleIds: ["41"] })
    assert.deepEqual(await read(await f.post("/responses/evaluate", unscoped)), { send: false, memberRequired: true })
    assert.equal(
        (await read<ResponseEvaluateResult>(await f.post("/responses/evaluate", { ...unscoped, roleIds: [] }))).send,
        true,
    )
    const scoped = withoutRoles("!scoped")
    assert.deepEqual(await read(await f.post("/responses/evaluate", scoped)), { send: false, memberRequired: true })
    assert.equal(
        (await f.t.run((c) => c.db.query("responseReceipts").collect())).some((r) => r.messageId === scoped.messageId),
        false,
    )
    assert.deepEqual(await read(await f.post("/responses/evaluate", { ...scoped, roleIds: ["42"] })), {
        send: false,
        defined: true,
    })
    assert.equal(
        (await read<ResponseEvaluateResult>(await f.post("/responses/evaluate", { ...scoped, roleIds: ["41"] }))).send,
        true,
    )
    // A scoped definition on cooldown for this member needs no roles
    assert.deepEqual(await read(await f.post("/responses/evaluate", withoutRoles("!scoped"))), {
        send: false,
        defined: true,
    })
    // The scoped automatic response outranks the open one, so roles decide which replies
    await f.create("aopen", "auto")
    await f.create("bscoped", "auto")
    await f.manage({ type: "update", name: "bscoped", field: "roles", roleIds: ["41"] }, "auto")
    await f.manage({ type: "update", name: "bscoped", field: "priority", priority: 10 }, "auto")
    assert.deepEqual(await read(await f.post("/responses/evaluate", withoutRoles("Hello", { userId: "21" }))), {
        send: false,
        memberRequired: true,
    })
    const routed = await read<ResponseEvaluateResult>(
        await f.post("/responses/evaluate", { ...withoutRoles("Hello", { userId: "21" }), roleIds: [] }),
    )
    assert.ok(routed.send)
    assert.equal(routed.ruleName, "aopen")
    await error(
        await f.post("/responses/evaluate", { ...withoutRoles("Hello"), roleIds: "41" }),
        400,
        "Invalid request",
    )
})

test("Legacy rules compete with indexed rules immediately and keep their original cooldowns", async (tc) => {
    const f = fixture(tc)
    await f.enable()
    await f.create("partial", "auto", { trigger: { mode: "contains", text: "world" } })
    const legacy = await f.t.run(async (ctx) => {
        const rule = {
            serverId,
            kind: "auto" as const,
            name: "legacy",
            enabled: true,
            reply: { type: "text" as const, text: "Legacy" },
            trigger: { mode: "exact" as const, text: "Hello World" },
            roleIds: ["40"],
            channelIds: ["30"],
            priority: 0,
            cooldownSeconds: 60,
            createdAt: f.now(),
            updatedAt: f.now(),
        }
        await ctx.db.insert("responseDefinitions", { ...rule, serverId: "11", priority: 100 })
        const id = await ctx.db.insert("responseDefinitions", rule)
        await ctx.db.insert("responseCooldowns", {
            serverId,
            definitionId: id,
            userId: "21",
            nextEligibleAt: f.now() + 60000,
        })
        return id
    })
    const sample = await f.manage({ type: "test", text: "Hello World", channelId: "30", roleIds: ["40"] }, "auto")
    assert.ok(!sample.duplicate && sample.type === "test" && sample.outcome === "answer")
    assert.equal(sample.answer?.name, "legacy")
    assert.equal((await f.t.run((ctx) => ctx.db.get(legacy)))?.matcherId, undefined)
    const run = (userId: string, roleIds: string[]) =>
        f.evaluate("  HELLO WORLD  ", { userId, roleIds, channelId: "31", parentChannelId: "30" })
    const first = await run("20", ["40"])
    assert.ok(first.send && first.ruleName === "legacy")
    assert.ok((await f.t.run((ctx) => ctx.db.get(legacy)))?.matcherId)
    for (const [userId, roleIds] of [
        ["20", ["40"]],
        ["21", ["40"]],
        ["22", []],
    ] as const) {
        const next = await run(userId, [...roleIds])
        assert.ok(next.send && next.ruleName === "partial")
    }
    const fresh = await run("23", ["40"])
    assert.ok(fresh.send && fresh.ruleName === "legacy")
})

test("Dashboard saves, restores and template imports replace the live matcher with the saved definition", async (tc) => {
    const f = fixture(tc)
    await f.enable()
    const definition = {
        name: "welcomeprobe",
        enabled: true,
        reply: { type: "text" as const, text: "Dashboard" },
        trigger: { mode: "exact" as const, text: "Wave" },
        roleIds: [],
        channelIds: [],
        priority: 0,
        cooldownSeconds: 0,
    }
    await f.t.run((ctx) =>
        applyResponseConfiguration(
            ctx,
            serverId,
            { kind: "auto", operation: { type: "definition-create", definition } },
            f.now(),
        ),
    )
    const first = await f.evaluate("WaVE")
    assert.ok(first.send && first.reply.type === "text" && first.reply.text === "Dashboard")
    const restore = (origin: "backup" | "template", enabled: boolean) =>
        f.t.run((ctx) =>
            backupWriteConfig(
                { ctx, serverId, origin, key: origin, ownerId: "20", roles: [], now: f.now() },
                {
                    family: "response",
                    sourceId: "auto_welcomeprobe",
                    value: {
                        ...definition,
                        kind: "auto",
                        enabled,
                        roleIds: ["44"],
                        channelIds: ["30"],
                        trigger: { mode: "contains", text: "HOWDY" },
                        reply: { type: "text", text: origin },
                    },
                },
            ),
        )
    await restore("backup", true)
    assert.deepEqual(await f.evaluate("wave", { roleIds: ["44"] }), { send: false })
    assert.deepEqual(await f.evaluate("howdy there"), { send: false })
    const after = await f.evaluate("howdy there", { roleIds: ["44"] })
    assert.ok(after.send && after.reply.type === "text" && after.reply.text === "backup")
    await restore("template", false)
    assert.deepEqual(await f.evaluate("howdy there", { roleIds: ["44"] }), { send: false, autoIdle: true })
    await f.manage({ type: "enable", name: definition.name }, "auto")
    const enabled = await f.evaluate("howdy there", { roleIds: ["44"] })
    assert.ok(enabled.send && enabled.reply.type === "text" && enabled.reply.text === "template")
    await f.manage(
        { type: "update", name: definition.name, field: "trigger", trigger: { mode: "exact", text: "New" } },
        "auto",
    )
    assert.deepEqual(await f.evaluate("howdy there", { roleIds: ["44"] }), { send: false })
    assert.equal((await f.evaluate("new", { roleIds: ["44"] })).send, true)
    await f.manage({ type: "delete", name: definition.name }, "auto")
    assert.deepEqual(await f.evaluate("new", { roleIds: ["44"] }), { send: false, autoIdle: true })
    assert.deepEqual(await f.t.run((ctx) => ctx.db.query("responseMatchers").collect()), [])
})

test("A plain miss lists every enabled autoresponder's trigger when the bot asks, and says when none is left", async (ctx) => {
    const f = fixture(ctx)
    await f.enable()
    await f.create("greeting", "auto", { trigger: { mode: "exact", text: "Hello There" } })
    await f.create("joining", "auto", { trigger: { mode: "contains", text: "How do I join" } })
    await f.create("paused", "auto", { trigger: { mode: "exact", text: "paused" } })
    await f.manage({ type: "disable", name: "paused" }, "auto")
    const ask = (content: string, extras: { channelId?: string } = {}) =>
        f.evaluate(content, { triggers: true, ...extras })
    const autoTriggers = [
        { mode: "contains", text: "how do i join" },
        { mode: "exact", text: "hello there" },
    ]
    assert.deepEqual(await ask("good morning"), { send: false, autoTriggers })
    assert.deepEqual(await f.evaluate("good morning"), { send: false })
    // A match out of its channels is a miss too, and a reply or a command brings no list
    await f.manage({ type: "update", name: "greeting", field: "channels", channelIds: ["30"] }, "auto")
    assert.deepEqual(await ask("hello there", { channelId: "31" }), { send: false, autoTriggers })
    assert.equal((await ask("hello there", { channelId: "30" })).send, true)
    assert.deepEqual(await ask("!unknown"), { send: false })
    for (const name of ["greeting", "joining"]) await f.manage({ type: "disable", name }, "auto")
    assert.deepEqual(await ask("good morning"), { send: false, autoIdle: true })
})
