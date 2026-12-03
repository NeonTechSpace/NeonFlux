import assert from "node:assert/strict"
import { test } from "node:test"
import { ChannelType, Permissions, type Client, type GuildChannel, type Message } from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"
import type { McpReadReadyJob } from "@neonflux/contracts/mcp"
import { processDashboardMcpPass } from "../src/dashboard-mcp.ts"
import type { DashboardMcpAnswer, DashboardMcpStore } from "../src/dashboard-mcp-store.ts"

const READ_BITS = Permissions.ViewChannel | Permissions.ReadMessageHistory

function fakeClient(options: {
    channels: GuildChannel[]
    actorBitsByChannel: Record<string, bigint>
    botBitsByChannel: Record<string, bigint>
    messages?: Message[]
}): Client {
    const guild = { id: "10", ownerId: "99", name: "NeonSpace" }
    const roles = [{ id: "10", guildId: "10", name: "@everyone", position: 0, permissions: 0n }]
    const member = ({ userId }: { userId: string }) =>
        Effect.succeed({ guildId: "10", userId, roleIds: [], user: { id: userId, bot: userId === "999" } })
    return {
        guilds: {
            get: () => Effect.succeed(undefined),
            fetch: () => Effect.succeed(guild),
            getOrFetch: () => Effect.succeed(guild),
        },
        roles: {
            getAll: () => Effect.succeed(undefined),
            fetchAll: () => Effect.succeed(roles),
            getAllOrFetch: () => Effect.succeed(roles),
        },
        members: {
            get: () => Effect.succeed(undefined),
            getSelf: () => Effect.succeed(undefined),
            fetch: member,
            getOrFetch: member,
        },
        users: {
            getSelf: () => Effect.succeed({ id: "999", username: "NeonFlux", bot: true }),
            fetchSelf: () => Effect.succeed({ id: "999", username: "NeonFlux", bot: true }),
        },
        channels: {
            fetchAll: () => Effect.succeed(options.channels),
            fetch: () => Effect.fail("not found"),
            getOrFetch: () => Effect.fail("not found"),
        },
        threads: {
            fetchActive: () =>
                Effect.succeed([
                    {
                        id: "301",
                        guildId: "10",
                        parentId: "200",
                        type: ChannelType.PublicThread,
                        name: "Fix setup",
                        archived: false,
                    },
                ]),
        },
        permissions: {
            calculate: ({ member, channel }: { member: { userId: string }; channel?: { id: string } }) =>
                !channel
                    ? READ_BITS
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
            id: "200",
            guildId: "10",
            parentId: "100",
            type: ChannelType.Forum,
            name: "dev-help",
            position: 2,
        } as GuildChannel,
        { id: "500", guildId: "10", type: ChannelType.Category, name: "Staff", position: 3 } as GuildChannel,
        {
            id: "501",
            guildId: "10",
            parentId: "500",
            type: ChannelType.Text,
            name: "staff-chat",
            position: 4,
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
                position: 5,
            } as GuildChannel,
        ],
        actorBitsByChannel: { "101": READ_BITS, "200": READ_BITS, "501": READ_BITS },
        botBitsByChannel: { "101": READ_BITS, "200": READ_BITS, "501": READ_BITS, "502": READ_BITS },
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

    // Blacklisted Staff category (500) and its child staff-chat (501) are omitted from channels list
    const chAns = answers[0]!.answer
    assert.equal(chAns.ok, true)
    if (chAns.ok && chAns.result.type === "channels") {
        assert.deepEqual(
            chAns.result.channels.map((c) => c.id),
            ["100", "101", "200"],
        )
        assert.deepEqual(
            chAns.result.threads.map((t) => t.id),
            ["301"],
        )
    }

    // Blacklisted child channel is rejected on direct message read
    const blockedAns = answers[1]!.answer
    assert.equal(blockedAns.ok, false)
    if (!blockedAns.ok) assert.match(blockedAns.error, /channel filter/)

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
    if (!noPermAns.ok) assert.match(noPermAns.error, /token cannot read message history/)
})
