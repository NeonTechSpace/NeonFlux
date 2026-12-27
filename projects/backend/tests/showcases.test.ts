import assert from "node:assert/strict"
import { readdirSync } from "node:fs"
import { ConvexError } from "convex/values"
import { api, internal } from "../convex/_generated/api.js"
import type { MemberContentContext } from "@neonflux/contracts/member-content"
import type { AutomodRule } from "@neonflux/contracts/moderation"
import type { PublishingGrant } from "@neonflux/contracts/publishing-base"
import type { ModerationActor } from "@neonflux/contracts/shared"
import type {
    ShowcaseJob,
    ShowcaseMemberOperation,
    ShowcaseStartResult,
    ShowcaseState,
} from "@neonflux/contracts/showcases"
import { defaultSettings } from "../convex/moderationDomain.ts"
import { convexBackend } from "./convex-backend.ts"
import { botCall } from "./bot-service.ts"
import { fluxerDiscovery, fluxerGuild, fluxerOAuthMe, scopedTest } from "./test-env.ts"

const modules = Object.fromEntries([
    ...readdirSync(new URL("../convex/", import.meta.url))
        .filter((name) => name.endsWith(".ts"))
        .map((name) => [`../convex/${name}`, () => import(`../convex/${name}`)]),
    ["../convex/_generated/api.js", () => import("../convex/_generated/api.js")],
    ["../convex/_generated/server.js", () => import("../convex/_generated/server.js")],
])
const secret = "synthetic-showcase-secret-not-a-credential-000000"
const scopeKeys = ["NEONFLUX_SERVER_ID", "NEONFLUX_SERVER_MODE", "NEONFLUX_BOT_API_SECRET", "FLUXER_CLIENT_ID"] as const
let now = 0
const test = scopedTest({
    clearEnv: scopeKeys,
    env: {
        NEONFLUX_SERVER_MODE: "multi",
        FLUXER_CLIENT_ID: "30",
        NEONFLUX_BOT_API_SECRET: secret,
    },
    setup: (t) => {
        now = 1700000000000
        t.mock.timers.enable({ apis: ["setTimeout"] })
        t.mock.method(Date, "now", () => now)
        t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
            const url = String(input)
            if (url === "https://fluxer.com/.well-known/fluxer") return Response.json(fluxerDiscovery())
            if (url.endsWith("/v1/oauth2/@me"))
                return Response.json(
                    fluxerOAuthMe({ clientId: "30", user: { id: "20", username: "Synthetic member" } }),
                )
            if (url.endsWith("/v1/users/@me/guilds?limit=100"))
                return Response.json([
                    fluxerGuild({ id: "10", name: "Member server", icon: null, owner_id: "99", permissions: "0" }),
                ])
            throw new Error("Unexpected synthetic provider route")
        })
    },
})

const manager: ModerationActor = {
    originServerId: "10",
    userId: "99",
    roleIds: [],
    isOwner: true,
    isAdministrator: false,
    nativePermissionAuthorized: true,
} as ModerationActor
const member = (roleIds: string[] = [], userId = "20"): MemberContentContext => ({
    userId,
    userName: "Synthetic <@1> member",
    roleIds,
    isBot: false,
    timeoutUntil: null,
    botId: "999",
})
const statusOf = (error: unknown) =>
    error instanceof ConvexError ? (error.data as { status?: number }).status : undefined
const content = {
    title: "My @everyone game",
    text: "Built over a weekend <@21>",
    links: ["https://example.org/shot.png", "https://example.org/repo"],
}

async function fixture() {
    const t = convexBackend(modules)
    let sequence = 1000,
        request = 0
    const raw = (path: string, body: Record<string, unknown>) =>
        botCall(t, path, { serverId: "10", ...body }, { serverId: "10" })
    const http = async (path: string, body: Record<string, unknown>) => {
        const response = await raw(path, body)
        assert.equal(response.status, 200, await response.clone().text())
        return response.json()
    }
    assert.equal((await botCall(t, "/service/installations/join", { serverId: "10" })).status, 200)
    const manage = (operation: unknown, managerAuthorized = true) =>
        raw("/showcase/manage", {
            originServerId: "10",
            messageId: String(++sequence),
            createdAt: now,
            actor: manager,
            managerAuthorized,
            operation,
        })
    // Sign-in lists member servers with the features on at that time, so the member signs in on first use
    let session: string | undefined
    const token = async () =>
        (session ??= (await t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })).sessionToken)
    const ask = async (operation: ShowcaseMemberOperation) =>
        (
            await t.mutation(api.showcases.request, {
                sessionToken: await token(),
                serverId: "10",
                requestId: `00000000-0000-4000-8000-${String(++request).padStart(12, "0")}`,
                operation,
            })
        ).jobId
    const look = async () =>
        t.mutation(api.showcases.look, {
            sessionToken: await token(),
            serverId: "10",
            requestId: `00000000-0000-4000-9000-${String(++request).padStart(12, "0")}`,
        })
    const view = async (cursor?: string) =>
        t.query(api.showcases.member, { sessionToken: await token(), serverId: "10", ...(cursor ? { cursor } : {}) })
    const start = async (jobId: string, who = member()) =>
        (await http("/showcase/start", { jobId, actorId: "20", member: who })) as ShowcaseStartResult
    // The bot's send or edit: claim the dispatch, then record what Fluxer answered
    const deliver = async (
        grant: PublishingGrant,
        outcome: "sent" | "uncertain" | "none",
        messageId = "500",
        threadId?: string,
    ) => {
        const binding = {
            postNo: grant.postNo,
            attemptId: grant.attemptId,
            generation: grant.generation,
            sourceId: grant.sourceId,
            claimToken: "c".repeat(32),
        }
        assert.equal((await http("/publishing/dispatch", binding)).claimed, true)
        if (outcome !== "none")
            await http("/publishing/outcome", {
                ...binding,
                outcome,
                ...(outcome === "sent"
                    ? { messageId: grant.messageId ?? messageId, ...(threadId ? { threadId } : {}) }
                    : {}),
            })
    }
    const complete = async (jobId: string, extra: Record<string, unknown> = {}) =>
        (await http("/showcase/complete", { jobId, ...extra })).job as ShowcaseJob
    const post = async (operation: ShowcaseMemberOperation, messageId = "500") => {
        const jobId = await ask(operation),
            started = await start(jobId)
        assert.ok(started.grant, started.job.error ?? "Expected showcase grant")
        await deliver(started.grant, "sent", messageId)
        return complete(jobId)
    }
    const automod = (rule: Partial<AutomodRule>) =>
        t.run(async (ctx) => {
            await ctx.db.insert("moderationSettings", {
                serverId: "10",
                config: { ...defaultSettings(), automodEnabled: true },
                nextCaseNo: 1,
                nextAppealNo: 1,
            })
            await ctx.db.insert("automodRules", {
                serverId: "10",
                name: "slurs",
                rule: {
                    name: "slurs",
                    type: "words",
                    enabled: true,
                    priority: 0,
                    action: "delete",
                    durationSeconds: 60,
                    patterns: ["forbidden"],
                    domainMode: "block",
                    channelIds: [],
                    exemptChannelIds: [],
                    exemptRoleIds: [],
                    threshold: 1,
                    windowSeconds: 10,
                    ...rule,
                },
            })
        })
    // Moving the clock past the five-minute sign-in admission needs a new sign-in
    const later = (ms: number) => {
        now += ms
        session = undefined
    }
    return { t, raw, http, manage, ask, look, view, start, deliver, complete, post, automod, later }
}

test("Managers configure showcases in chat with the audit log, and members see the feature at sign-in", async () => {
    const f = await fixture()
    // The contract allows only managerAuthorized true, so false is malformed. A member without Manage community is refused
    assert.equal((await f.manage({ type: "settings", enabled: true }, false)).status, 400)
    assert.equal(
        (
            await f.raw("/showcase/manage", {
                originServerId: "10",
                messageId: "999",
                createdAt: now,
                actor: { ...manager, nativePermissionAuthorized: false },
                managerAuthorized: true,
                operation: { type: "settings", enabled: true },
            })
        ).status,
        403,
    )
    const big = await f.manage({ type: "settings", maxPerMember: 51 })
    assert.equal(big.status, 400, await big.text())
    await assert.rejects(f.view(), (error) => statusOf(error) === 403)
    assert.equal(
        (await f.manage({ type: "settings", enabled: true, channelId: "40", maxPerMember: 2, intervalMinutes: 10 }))
            .status,
        200,
    )
    assert.equal((await f.manage({ type: "access-add", list: "block", kind: "user", ids: ["21"] })).status, 200)
    const state = (await f.http("/showcase/settings", {})) as ShowcaseState
    assert.deepEqual(state, {
        revision: 2,
        settings: { enabled: true, channelId: "40", maxPerMember: 2, intervalMinutes: 10 },
        access: { allowRoleIds: [], blockRoleIds: [], allowUserIds: [], blockUserIds: ["21"] },
    })
    const audit = await f.t.run((ctx) => ctx.db.query("auditLogEntries").collect())
    assert.deepEqual(
        audit.map((row) => row.feature),
        ["showcase", "showcase"],
    )
    const refreshed = await f.t.action(api.dashboard.admit, { accessToken: "synthetic-provider-token" })
    assert.deepEqual(
        refreshed.memberServers?.map((server) => server.features),
        [["showcase"]],
    )
    const overview = (await f.http("/setup/status", {})) as { sections: Array<{ id: string; state: string }> }
    assert.deepEqual(
        overview.sections.filter((row) => row.id === "showcase" || row.id === "profile"),
        [
            { id: "showcase", state: "on" },
            { id: "profile", state: "off" },
        ],
    )
})

test("The bot looks at the channel for the page, and a showcase in a gallery is a plain post with the tags its author chose", async () => {
    const f = await fixture()
    await f.manage({ type: "settings", enabled: true, channelId: "40" })
    const gallery = {
        id: "40",
        forum: true,
        tagRequired: true,
        tags: [
            { id: "71", name: "Bot" },
            { id: "72", name: "Art" },
        ],
    }
    const queue = () => f.http("/showcase/ready", { looks: true })
    const begin = async (jobId: string, channel: unknown = gallery) =>
        (await f.http("/showcase/start", { jobId, actorId: "20", member: member(), channel })) as ShowcaseStartResult

    assert.equal((await f.view()).channel, undefined)
    await f.look()
    const { jobs, channelId } = await queue()
    assert.equal(channelId, "40")
    assert.deepEqual(
        jobs.map((job: ShowcaseJob) => job.operation),
        [{ type: "look" }],
    )
    // A bot from before this knows no such request
    assert.deepEqual(await f.http("/showcase/ready", {}), { jobs: [] })
    assert.equal((await begin(jobs[0].id)).job.state, "applied")
    const seen = await f.view()
    assert.deepEqual(seen.channel, gallery)
    assert.deepEqual(seen.requests, [], "a look is no news for the page")
    // The answer holds for a while
    await f.look()
    assert.deepEqual((await queue()).jobs, [])
    f.later(300001)
    await f.look()
    assert.equal((await queue()).jobs.length, 1)
    await begin((await queue()).jobs[0].id)

    // A tag that is gone since does not count
    const refused = await begin(await f.ask({ type: "create", ...content, tagIds: ["99"] }))
    assert.match(refused.job.error!, /Choose at least one tag/)
    const jobId = await f.ask({ type: "create", ...content, tagIds: ["72", "99"] }),
        started = await begin(jobId)
    assert.deepEqual(started.tagIds, ["72"])
    assert.equal("tagIds" in started.job.operation, false)
    assert.deepEqual(started.grant!.content, {
        content:
            "Built over a weekend <\u200b@21>\n\n<https://example.org/repo>\n\n-# By Synthetic \\<\u200b@1\\> member",
        embed: { image: { url: "https://example.org/shot.png" } },
    })
    await f.deliver(started.grant!, "sent", "500", "600")
    await f.complete(jobId)
    assert.deepEqual((await f.view()).showcases[0]!.tagIds, ["72"])

    // An edit names the tags only when they changed, and one from a page without tags leaves them alone
    const edit = async (operation: object) => {
        f.later(60000)
        const id = await f.ask({ type: "edit", showcaseNo: 1, ...content, ...operation }),
            result = await begin(id)
        await f.deliver(result.grant!, "sent")
        await f.complete(id)
        return result.tagIds
    }
    assert.equal(await edit({ text: "New", tagIds: ["72"] }), undefined)
    assert.equal(await edit({ text: "Newer" }), undefined)
    assert.deepEqual(await edit({ tagIds: ["71", "72"] }), ["71", "72"])
    assert.deepEqual((await f.view()).showcases[0]!.tagIds, ["71", "72"])

    // A text too long for a message goes into the embed
    f.later(600000)
    const long = await begin(
        await f.ask({
            type: "create",
            title: "Long",
            text: "x".repeat(1000),
            links: [1, 2, 3].map((no) => `https://example.org/${String(no).repeat(400)}`),
            tagIds: ["71"],
        }),
    )
    assert.equal(long.grant!.content.content, "")
    assert.equal(long.grant!.content.embed!.title, "Long")
    // Another channel takes its tags along
    await f.manage({ type: "settings", channelId: "41" })
    const moved = await f.view()
    assert.equal(moved.channel, undefined)
    assert.equal(moved.showcases.at(-1)!.tagIds, undefined)
})

test("A website showcase posts through publishing as the bot, edits its message and deletes it", async () => {
    const f = await fixture()
    await f.manage({ type: "settings", enabled: true, channelId: "40" })
    const jobId = await f.ask({ type: "create", ...content }),
        started = await f.start(jobId)
    const grant = started.grant!
    // The bot posts as itself, the first HTTPS image link becomes the embed image and mention syntax is broken up
    assert.deepEqual(
        [grant.action, grant.actorId, grant.botId, grant.channelId, grant.source, grant.provenance],
        ["send", "999", "999", "40", { type: "showcase", jobId, createdAt: now }, { type: "showcase", showcaseNo: 1 }],
    )
    assert.deepEqual(grant.content, {
        content: "",
        embed: {
            title: "My @\u200beveryone game",
            description: "Built over a weekend <\u200b@21>\n\nhttps://example.org/repo",
            author: { name: "Synthetic <\u200b@1> member" },
            image: { url: "https://example.org/shot.png" },
        },
    })
    assert.equal((await f.view()).showcases[0]!.status, "posting")
    // A restart before the claim gets the same grant once more, never a second post
    assert.equal((await f.start(jobId)).grant?.attemptId, grant.attemptId)
    await f.deliver(grant, "sent")
    assert.equal((await f.complete(jobId)).state, "applied")
    let mine = (await f.view()).showcases
    assert.deepEqual(
        mine.map((row) => [row.showcaseNo, row.status, row.messageId, row.title]),
        [[1, "posted", "500", content.title]],
    )
    // Staff cannot edit or forget a showcase's tracked post with publishing commands
    const forgotten = await f.raw("/publishing/manage", {
        messageId: "1999",
        createdAt: now,
        actor: manager,
        operation: { type: "forget", postNo: mine[0]!.postNo, expectedGeneration: 1 },
    })
    assert.equal(forgotten.status, 409)
    // An edit changes the posted message and then the stored content
    const edit = await f.ask({ type: "edit", showcaseNo: 1, title: "Renamed", text: "New text", links: [] })
    const editing = await f.start(edit)
    assert.deepEqual(
        [editing.grant?.action, editing.grant?.messageId, editing.grant?.content.embed?.title],
        ["edit", "500", "Renamed"],
    )
    await f.deliver(editing.grant!, "sent")
    assert.equal((await f.complete(edit)).state, "applied")
    mine = (await f.view()).showcases
    assert.deepEqual([mine[0]!.title, mine[0]!.text, mine[0]!.links], ["Renamed", "New text", []])
    // Deleting removes the message through the bot, then the showcase and its tracked post
    const removal = await f.ask({ type: "delete", showcaseNo: 1 })
    assert.deepEqual((await f.start(removal)).remove, { channelId: "40", messageId: "500" })
    assert.equal(
        (await f.complete(removal, { removed: false, fix: "Grant Manage messages" })).error,
        "The showcase message could not be deleted. Grant Manage messages",
    )
    const again = await f.ask({ type: "delete", showcaseNo: 1 })
    await f.start(again)
    assert.equal((await f.complete(again, { removed: true })).state, "applied")
    assert.deepEqual((await f.view()).showcases, [])
    assert.deepEqual(await f.t.run((ctx) => ctx.db.query("publishingPosts").collect()), [])
})

test("A member with no showcase limit pages through every showcase on the website", async () => {
    const f = await fixture()
    await f.manage({ type: "settings", enabled: true, channelId: "40" })
    assert.equal((await f.post({ type: "create", ...content })).state, "applied")
    // 50 newer showcases on a server with no per-member limit, sharing the first one's post
    await f.t.run(async (ctx) => {
        const first = (await ctx.db.query("showcases").first())!
        const { _id, _creationTime, ...row } = first
        for (let showcaseNo = 2; showcaseNo <= 51; showcaseNo++)
            await ctx.db.insert("showcases", { ...row, showcaseNo, createdAt: row.createdAt + showcaseNo })
    })
    const newest = await f.view()
    assert.deepEqual(
        newest.showcases.map((row) => row.showcaseNo),
        Array.from({ length: 50 }, (_, index) => 51 - index),
    )
    assert.ok(newest.nextCursor)
    const older = await f.view(newest.nextCursor)
    assert.deepEqual(
        older.showcases.map((row) => row.showcaseNo),
        [1],
    )
    assert.equal(older.nextCursor, null)
})

test("A member deletes showcases in a row, ten of them waiting, while posts keep their smaller limit", async () => {
    const f = await fixture()
    await f.manage({ type: "settings", enabled: true, channelId: "40" })
    await f.post({ type: "create", ...content })
    for (let waiting = 0; waiting < 10; waiting++) await f.ask({ type: "delete", showcaseNo: 1 })
    await assert.rejects(f.ask({ type: "delete", showcaseNo: 1 }), /earlier requests to finish/)
    const { requests } = await f.view()
    assert.equal(requests.filter((row) => row.state === "queued").length, 10, "the page sees all that wait")
    await f.ask({ type: "create", ...content })
    await f.ask({ type: "create", ...content })
    await assert.rejects(f.ask({ type: "create", ...content }), /earlier requests to finish/)
})

test("Limits, access lists, lockdown and automod rules refuse a showcase with their reason", async () => {
    const f = await fixture()
    await f.manage({ type: "settings", enabled: true, channelId: "40", maxPerMember: 2, intervalMinutes: 10 })
    await f.manage({ type: "access-add", list: "block", kind: "role", ids: ["60"] })
    const refused = async (who = member()) => {
        const jobId = await f.ask({ type: "create", ...content }),
            started = await f.start(jobId, who)
        assert.equal(started.grant, undefined)
        return started.job.error
    }
    assert.equal(await refused(member(["60"])), "You cannot post showcases in this server")
    assert.equal((await f.post({ type: "create", ...content })).state, "applied")
    assert.match((await refused())!, /wait 10 minutes .* in 10 minutes$/)
    await f.manage({ type: "settings", intervalMinutes: 2 * 1440 })
    f.later(600000)
    assert.match((await refused())!, /wait 2 days .* in 1 day 23 hours 50 minutes$/)
    await f.manage({ type: "settings", intervalMinutes: 10 })
    assert.equal((await f.post({ type: "create", ...content }, "501")).state, "applied")
    f.later(600000)
    // The cap counts showcases that still exist
    assert.equal(await refused(), "You have 2 showcases, the most this server allows. Delete one first")
    await f.manage({ type: "settings", maxPerMember: null, intervalMinutes: null })
    await f.automod({ patterns: ["weekend"], exemptRoleIds: ["61"] })
    assert.equal(
        await refused(),
        "The server's automod rule slurs blocked this showcase. Change the text or links and try again",
    )
    // Exempt roles pass, as they do for messages
    assert.ok((await f.start(await f.ask({ type: "create", ...content }), member(["61"]))).grant)
    await f.t.run(async (ctx) => {
        const row = (await ctx.db.query("moderationSettings").first())!
        await ctx.db.patch(row._id, { config: { ...row.config, defcon: 2 } })
    })
    assert.equal(await refused(member(["61"])), "The server is in lockdown, so showcases are paused")
})

test("An unconfirmed post is never sent again, blocks changes and stays with the member's data until resolved", async () => {
    const f = await fixture()
    await f.manage({ type: "settings", enabled: true, channelId: "40" })
    const jobId = await f.ask({ type: "create", ...content }),
        grant = (await f.start(jobId)).grant!
    await f.deliver(grant, "none")
    // The bot claimed the send but never reported, so the expiry after the dispatch window records it as unconfirmed
    assert.equal((await f.complete(jobId)).state, "queued")
    now += 130000
    await f.t.mutation(internal.showcases.expireRequest, { id: jobId as never })
    const job = (await f.view()).requests.find((row) => row.id === jobId)!
    assert.equal(
        job.error,
        `Fluxer did not confirm the last post of this showcase, and it is never sent again automatically. Ask staff to check it with !publish reconcile ${grant.postNo}`,
    )
    assert.equal(job.unconfirmed, true)
    assert.equal((await f.view()).showcases[0]!.status, "unconfirmed")
    const removal = await f.ask({ type: "delete", showcaseNo: 1 })
    assert.equal((await f.start(removal)).job.error, job.error)
    const deleted = (await (
        await botCall(f.t, "/service/member-data/delete", {
            userId: "20",
            userName: "member",
            serverId: "10",
            cursor: null,
        })
    ).json()) as { kept: Array<{ feature: string }> }
    assert.deepEqual(
        deleted.kept.map((item) => item.feature),
        ["Showcases"],
    )
    // Staff record that nothing was sent, and the member deletes the showcase without a message to remove
    await f.http("/publishing/manage", {
        messageId: "1998",
        createdAt: now,
        actor: manager,
        operation: { type: "resolve", postNo: grant.postNo, expectedGeneration: 1, outcome: "failed" },
    })
    assert.equal((await f.view()).requests.find((row) => row.id === jobId)?.unconfirmed, undefined)
    assert.equal((await f.view()).showcases[0]!.status, "failed")
    const cleared = await f.ask({ type: "delete", showcaseNo: 1 })
    assert.deepEqual([(await f.start(cleared)).job.state, (await f.view()).showcases], ["applied", []])
})

test("Deleting a member's data removes their showcase's publishing attempts, which hold its text", async () => {
    const f = await fixture()
    await f.manage({ type: "settings", enabled: true, channelId: "40" })
    assert.equal((await f.post({ type: "create", ...content })).state, "applied")
    const attempts = () => f.t.run((ctx) => ctx.db.query("publishingAttempts").collect())
    assert.ok((await attempts()).some((row) => JSON.stringify(row.content).includes("Built over a weekend")))
    const response = await botCall(f.t, "/service/member-data/delete", {
        userId: "20",
        userName: "member",
        serverId: "10",
        cursor: null,
    })
    assert.equal(response.status, 200)
    assert.deepEqual([(await f.view()).showcases, await attempts()], [[], []])
})

test("A send that fails removes the new showcase and names the fix", async () => {
    const f = await fixture()
    await f.manage({ type: "settings", enabled: true, channelId: "40" })
    const jobId = await f.ask({ type: "create", ...content }),
        grant = (await f.start(jobId)).grant!
    await f.http("/publishing/outcome", {
        postNo: grant.postNo,
        attemptId: grant.attemptId,
        generation: grant.generation,
        sourceId: grant.sourceId,
        outcome: "failed",
    })
    const job = await f.complete(jobId, { fix: "Grant Send messages to the NeonFlux role" })
    assert.equal(job.error, "The showcase could not be posted. Grant Send messages to the NeonFlux role")
    assert.deepEqual((await f.view()).showcases, [])
})

test("A jailed member cannot post or edit a showcase on the website, and can still delete their own", async () => {
    const f = await fixture()
    await f.manage({ type: "settings", enabled: true, channelId: "40" })
    const posted = await f.ask({ type: "create", ...content })
    await f.deliver((await f.start(posted)).grant!, "sent")
    await f.complete(posted)
    await f.t.run((ctx) =>
        ctx.db.insert("jailRecords", {
            serverId: "10",
            userId: "20",
            state: "active",
            roleIds: [],
            caseNo: 1,
            createdAt: now,
        }),
    )
    const created = await f.start(await f.ask({ type: "create", ...content }))
    assert.equal(created.grant, undefined)
    assert.match(created.job?.error ?? "", /while you are jailed/)
    const edited = await f.start(await f.ask({ type: "edit", showcaseNo: 1, title: "Out", text: "Out", links: [] }))
    assert.equal(edited.grant, undefined)
    assert.match(edited.job?.error ?? "", /while you are jailed/)
    assert.deepEqual((await f.start(await f.ask({ type: "delete", showcaseNo: 1 }))).remove, {
        channelId: "40",
        messageId: "500",
    })
})

test("A member who is quarantined or did not accept the rules cannot post a showcase, and can still delete their own", async () => {
    const f = await fixture()
    await f.manage({ type: "settings", enabled: true, channelId: "40" })
    await f.post({ type: "create", ...content })
    const refused = async (who: MemberContentContext) => {
        const started = await f.start(await f.ask({ type: "create", ...content }), who)
        f.later(120000)
        assert.equal(started.grant, undefined)
        return started.job.error ?? ""
    }
    const joinedAt = "2023-01-01T00:00:00.000Z",
        newcomer = { ...member(), joinedAt }
    await f.t.run((ctx) =>
        ctx.db.insert("rolePanels", {
            serverId: "10",
            name: "rules",
            kind: "verification",
            enabled: false,
            revision: 1,
            exclusive: false,
            mappings: [{ emoji: "ok", roleId: "40", prerequisiteRoleIds: [], exclusionRoleIds: [] }],
            withdrawing: false,
        }),
    )
    assert.match(await refused(newcomer), /rules/)
    await f.t.run(async (ctx) => {
        await ctx.db.delete((await ctx.db.query("rolePanels").first())!._id)
    })
    const quarantine = await f.raw("/moderation/manage", {
        messageId: "9000",
        createdAt: now,
        actor: manager,
        operation: {
            type: "action",
            action: { type: "quarantine", targetId: "20", durationSeconds: 86400, reason: "Synthetic quarantine" },
            context: {
                botActionAuthorized: true,
                actorCanManageTarget: true,
                botCanManageTarget: true,
                targetProtected: false,
                botId: "999",
                currentTimeoutUntil: null,
            },
        },
    })
    assert.equal(quarantine.status, 200, await quarantine.clone().text())
    assert.match(await refused(newcomer), /quarantined/)
    assert.ok((await f.start(await f.ask({ type: "delete", showcaseNo: 1 }), newcomer)).remove)
})

test("!showcase list goes on before the last number shown, for everyone's and for one member's", async () => {
    const f = await fixture()
    await f.manage({ type: "settings", enabled: true, channelId: "40" })
    for (let i = 0; i < 12; i++) {
        await f.post({ type: "create", ...content, title: `Showcase ${i + 1}` }, String(500 + i))
        f.later(120000)
    }
    for (const who of [{}, { authorId: "20" }]) {
        const first = await f.http("/showcase/list", who)
        assert.deepEqual([first.showcases.length, first.more, first.showcases[9].showcaseNo], [10, true, 3])
        const rest = await f.http("/showcase/list", { ...who, beforeNo: 3 })
        assert.deepEqual(
            [rest.showcases.map((row: { showcaseNo: number }) => row.showcaseNo), rest.more],
            [[2, 1], false],
        )
    }
})

test("A forum or media showcase sets forumPostName, edits its thread starter with rename, checks parent automod rules and deletes its forum post", async () => {
    const f = await fixture()
    await f.manage({ type: "settings", enabled: true, channelId: "41" })
    const created = await f.ask({ type: "create", ...content }),
        started = await f.start(created)
    const grant = started.grant!
    assert.equal(grant.channelId, "41")
    assert.equal(grant.forumPostName, content.title)
    // Fluxer creates the forum post thread 410 holding starter message 510
    await f.deliver(grant, "sent", "510", "410")
    assert.equal((await f.complete(created)).state, "applied")
    const mine = (await f.view()).showcases
    assert.deepEqual(
        mine.map((row) => [row.showcaseNo, row.channelId, row.messageId, row.status]),
        [[1, "410", "510", "posted"]],
    )
    // Automod channel rules on the parent forum channel still govern edits in the post thread
    await f.automod({ patterns: ["blocked"], channelIds: ["41"] })
    const blockedEdit = await f.start(
        await f.ask({ type: "edit", showcaseNo: 1, title: "Clean", text: "blocked text", links: [] }),
    )
    assert.equal(blockedEdit.grant, undefined)
    assert.match(blockedEdit.job.error ?? "", /automod rule slurs/)
    // Editing with a new title targets the post thread and carries forumPostTitle for renaming
    const renamed = await f.ask({ type: "edit", showcaseNo: 1, title: "Renamed showcase", text: "Updated", links: [] })
    const editing = await f.start(renamed)
    assert.deepEqual(
        [editing.grant?.action, editing.grant?.channelId, editing.grant?.messageId, editing.forumPostTitle],
        ["edit", "410", "510", "Renamed showcase"],
    )
    // Retrying start before claim preserves forumPostTitle
    assert.equal((await f.start(renamed)).forumPostTitle, "Renamed showcase")
    await f.deliver(editing.grant!, "sent", "510")
    assert.equal((await f.complete(renamed)).state, "applied")
    // Editing with the same title omits forumPostTitle
    const sameTitle = await f.ask({
        type: "edit",
        showcaseNo: 1,
        title: "Renamed showcase",
        text: "Updated again",
        links: [],
    })
    const sameStart = await f.start(sameTitle)
    assert.equal(sameStart.grant?.channelId, "410")
    assert.equal(sameStart.forumPostTitle, undefined)
    await f.deliver(sameStart.grant!, "sent", "510")
    assert.equal((await f.complete(sameTitle)).state, "applied")
    // Deleting marks the removal as a forum post targeting the thread ID
    const deletion = await f.ask({ type: "delete", showcaseNo: 1 })
    assert.deepEqual((await f.start(deletion)).remove, {
        channelId: "410",
        messageId: "510",
        forumPost: true,
    })
    assert.equal((await f.complete(deletion, { removed: true })).state, "applied")
    assert.deepEqual((await f.view()).showcases, [])
})
