import assert from "node:assert/strict"
import { test } from "node:test"
import {
    ChannelType,
    Permissions,
    type Client,
    type GuildChannel,
    type GuildRole,
    type Message,
} from "@neontechspace/fluxerly/effect"
import { createTestClient } from "@neontechspace/fluxerly/effect/testing"
import { Effect } from "effect"
import { MCP_CREATOR_REFUSED, type McpReadReadyJob } from "@neonflux/contracts/mcp"
import { processDashboardMcpPass } from "../src/dashboard-mcp.ts"
import type { DashboardMcpAnswer, DashboardMcpStore } from "../src/dashboard-mcp-store.ts"

const READ_BITS = Permissions.ViewChannel | Permissions.ReadMessageHistory

function fakeClient(options: {
    actorServerBits?: bigint
    channels: GuildChannel[]
    roles?: GuildRole[]
    actorBitsByChannel: Record<string, bigint>
    botBitsByChannel: Record<string, bigint>
    messages?: Message[]
    onThreadsFetch?: () => void
    onRead?: (name: string) => void
}): Client {
    const guild = { id: "10", ownerId: "99", name: "NeonSpace" }
    const roles: GuildRole[] = options.roles ?? [
        {
            id: "10",
            guildId: "10",
            name: "@everyone",
            color: 0,
            position: 0,
            permissions: 0n,
            hoist: false,
            managed: false,
            mentionable: false,
        },
    ]
    const member = ({ userId }: { userId: string }) => {
        options.onRead?.(`member ${userId}`)
        return Effect.succeed({ guildId: "10", userId, roleIds: [], user: { id: userId, bot: userId === "999" } })
    }
    return {
        guilds: {
            get: () => Effect.succeed(undefined),
            fetch: () => {
                options.onRead?.("guild")
                return Effect.succeed(guild)
            },
            getOrFetch: () => Effect.succeed(guild),
        },
        roles: {
            getAll: () => Effect.succeed(undefined),
            fetchAll: () => {
                options.onRead?.("roles")
                return Effect.succeed(roles)
            },
            getAllOrFetch: () => Effect.succeed(roles),
        },
        members: {
            get: () => Effect.succeed(undefined),
            getSelf: () => Effect.succeed(undefined),
            fetch: member,
            getOrFetch: member,
            getOrFetchSelf: () => member({ userId: "999" }),
        },
        users: {
            getSelf: () => Effect.succeed({ id: "999", username: "NeonFlux", bot: true }),
            fetchSelf: () => Effect.succeed({ id: "999", username: "NeonFlux", bot: true }),
            getOrFetchSelf: () => Effect.succeed({ id: "999", username: "NeonFlux", bot: true }),
        },
        channels: {
            fetchAll: () => {
                options.onRead?.("channels")
                return Effect.succeed(options.channels)
            },
            fetch: () => Effect.fail("not found"),
            getOrFetch: () => Effect.fail("not found"),
        },
        threads: {
            fetchActive: () => {
                options.onThreadsFetch?.()
                return Effect.succeed([
                    {
                        id: "301",
                        guildId: "10",
                        parentId: "200",
                        type: ChannelType.PublicThread,
                        name: "Fix setup",
                        archived: false,
                    },
                ])
            },
        },
        permissions: {
            calculate: ({ member, channel }: { member: { userId: string }; channel?: { id: string } }) =>
                !channel
                    ? (options.actorServerBits ?? READ_BITS | Permissions.ManageGuild)
                    : member.userId === "999"
                      ? (options.botBitsByChannel[channel.id] ?? 0n)
                      : (options.actorBitsByChannel[channel.id] ?? 0n),
        },
        messages: {
            fetchHistory: () => Effect.succeed(options.messages ?? []),
        },
    } as unknown as Client
}

function makeChannels(): GuildChannel[] {
    return [
        { id: "100", guildId: "10", type: ChannelType.Category, name: "Community", position: 0 } as GuildChannel,
        {
            id: "101",
            guildId: "10",
            parentId: "100",
            type: ChannelType.Text,
            name: "lounge",
            position: 1,
        } as GuildChannel,
        {
            id: "102",
            guildId: "10",
            parentId: "100",
            type: ChannelType.Voice,
            name: "voice-lobby",
            position: 2,
        } as GuildChannel,
        {
            id: "103",
            guildId: "10",
            parentId: "100",
            type: ChannelType.Stage,
            name: "town-hall",
            position: 3,
        } as GuildChannel,
        {
            id: "104",
            guildId: "10",
            parentId: "100",
            type: ChannelType.Link,
            name: "handbook",
            position: 4,
        } as GuildChannel,
        {
            id: "200",
            guildId: "10",
            parentId: "100",
            type: ChannelType.Forum,
            name: "dev-help",
            position: 5,
        } as GuildChannel,
        {
            id: "201",
            guildId: "10",
            parentId: "100",
            type: ChannelType.Media,
            name: "showcase",
            position: 6,
        } as GuildChannel,
        { id: "500", guildId: "10", type: ChannelType.Category, name: "Staff", position: 7 } as GuildChannel,
        {
            id: "501",
            guildId: "10",
            parentId: "500",
            type: ChannelType.Text,
            name: "staff-chat",
            position: 8,
        } as GuildChannel,
    ]
}

test("processDashboardMcpPass enforces dual bot/actor permissions and category denylist/allowlist", async () => {
    const answers: Array<{ jobId: string; answer: DashboardMcpAnswer }> = []
    const jobs: McpReadReadyJob[] = [
        {
            id: "job-channels",
            actorId: "20",
            work: { type: "channels" },
            filterMode: "denylist",
            channelIds: ["500"], // Blacklist whole Staff category
            createdAt: 1000,
            expiresAt: 31000,
        },
        {
            id: "job-blocked-msg",
            actorId: "20",
            work: { type: "messages", channelId: "501", limit: 10 },
            filterMode: "denylist",
            channelIds: ["500"],
            createdAt: 1000,
            expiresAt: 31000,
        },
        {
            id: "job-allowed-msg",
            actorId: "20",
            work: { type: "messages", channelId: "101", limit: 10 },
            filterMode: "allowlist",
            channelIds: [], // Empty allowlist = all readable
            createdAt: 1000,
            expiresAt: 31000,
        },
        {
            id: "job-no-actor-perm",
            actorId: "20",
            work: { type: "messages", channelId: "502", limit: 10 },
            filterMode: "allowlist",
            channelIds: [],
            createdAt: 1000,
            expiresAt: 31000,
        },
    ]
    const store: DashboardMcpStore = {
        ready: () => Effect.succeed({ jobs }),
        answer: (_serverId, jobId, answer) =>
            Effect.sync(() => {
                answers.push({ jobId, answer })
                return { recorded: true }
            }),
    }
    const client = fakeClient({
        channels: [
            ...makeChannels(),
            {
                id: "502",
                guildId: "10",
                parentId: "500",
                type: ChannelType.Text,
                name: "admin-only",
                position: 9,
            } as GuildChannel,
        ],
        actorBitsByChannel: {
            "101": READ_BITS,
            "102": READ_BITS,
            "103": READ_BITS,
            "104": READ_BITS,
            "200": READ_BITS,
            "201": READ_BITS,
            "501": READ_BITS,
        },
        botBitsByChannel: {
            "101": READ_BITS,
            "102": READ_BITS,
            "103": READ_BITS,
            "104": READ_BITS,
            "200": READ_BITS,
            "201": READ_BITS,
            "501": READ_BITS,
            "502": READ_BITS,
        },
        messages: [
            {
                id: "900",
                channelId: "101",
                guildId: "10",
                author: { id: "77", username: "Alex", displayName: "Alex", isBot: false },
                content: "Hey everyone",
                createdAt: "2026-02-01T00:00:00Z",
                attachments: [],
                embeds: [],
            } as unknown as Message,
        ],
    })

    await Effect.runPromise(processDashboardMcpPass(store, "10", client))
    assert.equal(answers.length, 4)

    // Message-readable mode omits blacklisted Staff category (500) and non-message channels (voice/stage/link)
    const chAns = answers[0]!.answer
    assert.equal(chAns.ok, true)
    if (chAns.ok && chAns.result.type === "channels") {
        assert.deepEqual(
            chAns.result.channels.map((c) => [c.id, c.type]),
            [
                ["100", "category"],
                ["101", "text"],
                ["200", "forum"],
                ["201", "media"],
            ],
        )
        assert.deepEqual(
            chAns.result.threads.map((t) => t.id),
            ["301"],
        )
    }

    // Blacklisted child channel is rejected on direct message read
    const blockedAns = answers[1]!.answer
    assert.equal(blockedAns.ok, false)
    if (!blockedAns.ok) assert.match(blockedAns.error, /may not read this channel/)

    // Empty allowlist reads messages cleanly
    const okAns = answers[2]!.answer
    assert.equal(okAns.ok, true)
    if (okAns.ok && okAns.result.type === "messages") {
        assert.equal(okAns.result.messages.length, 1)
        assert.equal(okAns.result.messages[0]!.content, "Hey everyone")
    }

    // Channel readable by bot alone (not token creator) is rejected
    const noPermAns = answers[3]!.answer
    assert.equal(noPermAns.ok, false)
    if (!noPermAns.ok) assert.match(noPermAns.error, /key cannot read message history/)
})

test("processDashboardMcpPass handles catalogOnly channel discovery with dual ViewChannel and zero threads", async () => {
    const answers: Array<{ jobId: string; answer: DashboardMcpAnswer }> = []
    let threadsFetched = 0
    const jobs: McpReadReadyJob[] = [
        {
            id: "job-catalog",
            actorId: "20",
            work: { type: "channels", catalogOnly: true },
            filterMode: "allowlist",
            channelIds: [],
            createdAt: 1000,
            expiresAt: 31000,
        },
    ]
    const store: DashboardMcpStore = {
        ready: () => Effect.succeed({ jobs }),
        answer: (_serverId, jobId, answer) =>
            Effect.sync(() => {
                answers.push({ jobId, answer })
                return { recorded: true }
            }),
    }
    const VIEW = Permissions.ViewChannel
    const client = fakeClient({
        channels: [
            ...makeChannels(),
            {
                id: "105",
                guildId: "10",
                parentId: "100",
                type: ChannelType.Announcement,
                name: "news",
                position: 6,
            } as GuildChannel,
            {
                id: "600",
                guildId: "10",
                type: ChannelType.Category,
                name: "Empty Visible",
                position: 9,
            } as GuildChannel,
            {
                id: "700",
                guildId: "10",
                type: ChannelType.Category,
                name: "Hidden Empty",
                position: 10,
            } as GuildChannel,
            {
                id: "502",
                guildId: "10",
                parentId: "500",
                type: ChannelType.Text,
                name: "actor-hidden",
                position: 11,
            } as GuildChannel,
            {
                id: "503",
                guildId: "10",
                parentId: "500",
                type: ChannelType.Voice,
                name: "bot-hidden",
                position: 12,
            } as GuildChannel,
        ],
        actorBitsByChannel: {
            "101": VIEW,
            "102": VIEW,
            "103": VIEW,
            "104": VIEW,
            "105": VIEW,
            "200": VIEW,
            "201": VIEW,
            "501": VIEW,
            "503": VIEW,
            "600": VIEW,
        },
        botBitsByChannel: {
            "101": VIEW,
            "102": VIEW,
            "103": VIEW,
            "104": VIEW,
            "105": VIEW,
            "200": VIEW,
            "201": VIEW,
            "501": VIEW,
            "502": VIEW,
            "600": VIEW,
        },
        onThreadsFetch: () => {
            threadsFetched++
        },
    })

    await Effect.runPromise(processDashboardMcpPass(store, "10", client))
    assert.equal(answers.length, 1)
    assert.equal(threadsFetched, 0)
    const ans = answers[0]!.answer
    assert.equal(ans.ok, true)
    if (ans.ok && ans.result.type === "channels") {
        assert.deepEqual(
            ans.result.channels.map((c) => [c.id, c.type, c.parentId]),
            [
                ["100", "category", null],
                ["101", "text", "100"],
                ["102", "voice", "100"],
                ["103", "stage", "100"],
                ["104", "link", "100"],
                ["200", "forum", "100"],
                ["105", "announcement", "100"],
                ["201", "media", "100"],
                ["500", "category", null],
                ["501", "text", "500"],
                ["600", "category", null],
            ],
        )
        assert.deepEqual(ans.result.threads, [])
        assert.equal(ans.result.threadsTruncated, false)
    }
})

test("processDashboardMcpPass lists server roles sorted by position descending with numeric ID tie-breaking", async () => {
    const answers: Array<{ jobId: string; answer: DashboardMcpAnswer }> = []
    const jobs: McpReadReadyJob[] = [
        {
            id: "job-roles",
            actorId: "20",
            work: { type: "roles" },
            filterMode: "allowlist",
            channelIds: [],
            createdAt: 1000,
            expiresAt: 31000,
        },
    ]
    const store: DashboardMcpStore = {
        ready: () => Effect.succeed({ jobs }),
        answer: (_serverId, jobId, answer) =>
            Effect.sync(() => {
                answers.push({ jobId, answer })
                return { recorded: true }
            }),
    }
    const client = fakeClient({
        channels: [],
        roles: [
            {
                id: "10",
                guildId: "10",
                name: "@everyone",
                color: 0,
                position: 0,
                permissions: 0n,
                hoist: false,
                managed: false,
                mentionable: false,
            },
            {
                id: "100",
                guildId: "10",
                name: "Helper",
                color: 0x22c55e,
                position: 5,
                permissions: 0n,
                hoist: false,
                managed: true,
                mentionable: true,
            },
            {
                id: "90",
                guildId: "10",
                name: "VIP",
                color: 0xf59e0b,
                position: 5,
                permissions: 0n,
                hoist: true,
                managed: false,
                mentionable: false,
            },
            {
                id: "40",
                guildId: "10",
                name: "Admin",
                color: 0xef4444,
                position: 10,
                permissions: Permissions.Administrator,
                hoist: true,
                managed: false,
                mentionable: false,
            },
        ],
        actorBitsByChannel: {},
        botBitsByChannel: {},
    })

    await Effect.runPromise(processDashboardMcpPass(store, "10", client))
    assert.equal(answers.length, 1)
    const ans = answers[0]!.answer
    assert.equal(ans.ok, true)
    if (ans.ok && ans.result.type === "roles") {
        assert.deepEqual(ans.result.roles, [
            {
                id: "40",
                name: "Admin",
                position: 10,
                color: 0xef4444,
                hoist: true,
                managed: false,
                mentionable: false,
            },
            {
                id: "90",
                name: "VIP",
                position: 5,
                color: 0xf59e0b,
                hoist: true,
                managed: false,
                mentionable: false,
            },
            {
                id: "100",
                name: "Helper",
                position: 5,
                color: 0x22c55e,
                hoist: false,
                managed: true,
                mentionable: true,
            },
            {
                id: "10",
                name: "@everyone",
                position: 0,
                color: 0,
                hoist: false,
                managed: false,
                mentionable: false,
            },
        ])
    }
})

test("MCP manager checks accept owners, administrators and managers and reject a member without Manage community", async () => {
    for (const [actorId, actorServerBits, authorized] of [
        ["99", 0n, true],
        ["20", Permissions.Administrator, true],
        ["20", Permissions.ManageGuild, true],
        ["20", READ_BITS, false],
    ] as const) {
        const answers: DashboardMcpAnswer[] = []
        const client = fakeClient({ actorServerBits, channels: [], actorBitsByChannel: {}, botBitsByChannel: {} })
        const store: DashboardMcpStore = {
            ready: () =>
                Effect.succeed({
                    jobs: [
                        {
                            id: "manager",
                            actorId,
                            work: { type: "manager" },
                            filterMode: "allowlist",
                            channelIds: [],
                            createdAt: 1000,
                            expiresAt: 31000,
                        },
                    ],
                }),
            answer: (_serverId, _jobId, answer) => {
                answers.push(answer)
                return Effect.succeed({ recorded: true })
            },
        }
        await Effect.runPromise(processDashboardMcpPass(store, "10", client))
        assert.equal(answers.length, 1)
        assert.equal(answers[0]!.ok, authorized)
        if (authorized)
            assert.deepEqual(answers[0], {
                ok: true,
                creatorManages: true,
                result: { type: "manager", originServerId: "10", actorId, managerAuthorized: true },
            })
        else assert.deepEqual(answers[0], { ok: false, creatorManages: false, error: MCP_CREATOR_REFUSED })
    }
})

const CREATOR_READS = ["guild", "roles", "member 20", "member 999"]

async function answerWork(work: McpReadReadyJob["work"], options: Partial<Parameters<typeof fakeClient>[0]>) {
    const answers: DashboardMcpAnswer[] = []
    const reads: string[] = []
    const store: DashboardMcpStore = {
        ready: () =>
            Effect.succeed({
                jobs: [
                    {
                        id: "job",
                        actorId: "20",
                        work,
                        filterMode: "allowlist",
                        channelIds: [],
                        createdAt: 1000,
                        expiresAt: 31000,
                    },
                ],
            }),
        answer: (_serverId, _jobId, answer) => {
            answers.push(answer)
            return Effect.succeed({ recorded: true })
        },
    }
    const client = fakeClient({
        channels: makeChannels(),
        actorBitsByChannel: { "101": READ_BITS },
        botBitsByChannel: { "101": READ_BITS },
        onRead: (name) => reads.push(name),
        ...options,
    })
    await Effect.runPromise(processDashboardMcpPass(store, "10", client))
    assert.equal(answers.length, 1)
    return { answer: answers[0]!, reads }
}

test("A live read says whether the creator still manages the server without another Fluxer read, and refuses one who does not", async () => {
    for (const work of [
        { type: "channels" },
        { type: "roles" },
        { type: "messages", channelId: "101", limit: 5 },
    ] as const) {
        const allowed = await answerWork(work, {})
        assert.equal(allowed.answer.ok, true)
        assert.equal(allowed.answer.creatorManages, true)
        assert.deepEqual(allowed.reads, work.type === "roles" ? CREATOR_READS : [...CREATOR_READS, "channels"])

        // The creator can still read the channel, but the key ends with the right to manage. Nothing is read for them
        const refused = await answerWork(work, { actorServerBits: READ_BITS })
        assert.deepEqual(refused.answer, { ok: false, creatorManages: false, error: MCP_CREATOR_REFUSED })
        assert.deepEqual(refused.reads, CREATOR_READS)
    }
    // A read that fails for its own reason still answers for the creator
    const blocked = await answerWork({ type: "messages", channelId: "501", limit: 5 }, {})
    assert.equal(blocked.answer.ok, false)
    assert.equal(blocked.answer.creatorManages, true)
})

test("Channels an assistant reads at once are read side by side, and a full page asks for the next one", async () => {
    let answered = 0
    const all = Promise.withResolvers<void>(),
        client = fakeClient({
            channels: makeChannels(),
            actorBitsByChannel: { "101": READ_BITS },
            botBitsByChannel: { "101": READ_BITS },
        })
    const jobs = ["a", "b", "c", "d"].map((id) => ({
        id,
        actorId: "20",
        work: { type: "messages" as const, channelId: "101", limit: 5 },
        filterMode: "allowlist" as const,
        channelIds: [],
        createdAt: 1000,
        expiresAt: 31000,
    }))
    const pass = processDashboardMcpPass(
        {
            ready: () => Effect.succeed({ jobs }),
            // Nobody gets past this until all four have an answer
            answer: () =>
                Effect.promise(() => {
                    if (++answered === jobs.length) all.resolve()
                    return all.promise
                }).pipe(Effect.as({ recorded: true })),
        },
        "10",
        client,
    )
    const next = await Effect.runPromise(pass.pipe(Effect.timeout("2 seconds")))
    assert.equal(answered, jobs.length)
    assert.ok(next)
})

test("A creator who left the server no longer manages it, while a Fluxer failure says nothing about them", async () => {
    for (const [status, body, creatorManages] of [
        [404, { code: "UNKNOWN_MEMBER", message: "Synthetic missing member" }, false],
        [404, { code: "UNKNOWN_GUILD", message: "Synthetic missing server" }, undefined],
        [404, { message: "Synthetic 404 without a code" }, undefined],
        [403, { code: "MISSING_ACCESS", message: "Synthetic refusal" }, undefined],
    ] as const) {
        const answers: DashboardMcpAnswer[] = []
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const native = yield* createTestClient({ logging: { level: "silent" } })
                    const f = native.fixtures,
                        ids = f.ids,
                        creator = f.nextId()
                    native.rest.respond("GET /users/@me", { body: f.botUser() })
                    native.rest.respond(`GET /guilds/${ids.guild}`, { body: f.guild({ owner_id: ids.user }) })
                    native.rest.respond(`GET /guilds/${ids.guild}/roles`, {
                        body: [f.role({ id: ids.guild, permissions: "0" })],
                    })
                    native.rest.respond(`GET /guilds/${ids.guild}/members/${creator}`, { status, body })
                    const store: DashboardMcpStore = {
                        ready: () =>
                            Effect.succeed({
                                jobs: [
                                    {
                                        id: "check",
                                        actorId: creator,
                                        work: { type: "manager" },
                                        filterMode: "allowlist",
                                        channelIds: [],
                                        createdAt: 1000,
                                        expiresAt: 31000,
                                    },
                                ],
                            }),
                        answer: (_serverId, _jobId, answer) => {
                            answers.push(answer)
                            return Effect.succeed({ recorded: true })
                        },
                    }
                    yield* processDashboardMcpPass(store, ids.guild, native.client)
                }),
            ),
        )
        assert.equal(answers.length, 1)
        assert.equal(answers[0]!.ok, false)
        assert.equal(answers[0]!.creatorManages, creatorManages, JSON.stringify(body))
    }
})
