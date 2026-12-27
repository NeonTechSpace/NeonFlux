import assert from "node:assert/strict"
import { api } from "../convex/_generated/api.js"
import { tokenHash } from "../convex/dashboard.ts"
import { RecoverySource } from "@neonflux/contracts/setup"
import { RECOVERY_PER_SOURCE, RECOVERY_SETTLED_MS } from "../convex/recovery.ts"
import type { RecoveryInbox } from "../dashboard-contracts.js"
import { convexBackend } from "./convex-backend.ts"
import { botCall } from "./bot-service.ts"
import { insertDocument } from "./schema-documents.ts"
import { scopedTest } from "./test-env.ts"

const modules = {
    "../convex/recovery.ts": () => import("../convex/recovery.ts"),
    "../convex/botService.ts": () => import("../convex/botService.ts"),
    "../convex/installations.ts": () => import("../convex/installations.ts"),
    "../convex/_generated/api.js": () => import("../convex/_generated/api.js"),
    "../convex/_generated/server.js": () => import("../convex/_generated/server.js"),
}
const keys = ["NEONFLUX_SERVER_ID", "NEONFLUX_SERVER_MODE", "NEONFLUX_BOT_API_SECRET"] as const
const now = Date.parse("2026-10-01T00:00:00Z"),
    hour = 3600000
const test = scopedTest({
    clearEnv: keys,
    env: { NEONFLUX_SERVER_ID: "10", NEONFLUX_BOT_API_SECRET: "synthetic-recovery-secret-0000000000000000" },
    setup: (t) => {
        t.mock.method(Date, "now", () => now)
    },
})
const backend = () => convexBackend(modules)

test("failed suggestion recovery names its destination rather than its proposed forum title", async () => {
    const t = backend(),
        args = await session(t)
    await t.run(async (ctx) => {
        for (const [postNo, threadId] of [
            [1, undefined],
            [2, "40"],
        ] as const) {
            await insertDocument(ctx, "publishingAttempts", "10", {
                postNo,
                action: "send",
                outcome: "failed",
                unresolved: false,
                createdAt: now,
                channelId: "30",
                forumPostName: "Synthetic suggestion title",
                ...(threadId ? { threadId } : {}),
                consumer: { type: "suggestion-card", suggestionNo: postNo, cardGeneration: 1, desiredRevision: 1 },
            })
        }
    })
    const entries = (await t.query(api.recovery.inbox, args)).entries.flatMap((entry) =>
        entry.kind === "work" && entry.source === "suggestions" ? [entry.summary] : [],
    )
    assert.equal(entries.length, 2)
    assert(entries.some((summary) => /could not be sent in (?:the )?channel (?:<#)?30/.test(summary)))
    assert(entries.some((summary) => /could not be sent in (?:the )?forum post (?:<#)?40/.test(summary)))
    assert(entries.every((summary) => !summary.includes("as a forum post")))
})
test("a failed edit leaves the list once a later edit of the same post worked, and stays while the later one failed too", async () => {
    const t = backend(),
        args = await session(t)
    await t.run(async (ctx) => {
        for (const [postNo, outcome, generation] of [
            [1, "sent", 3],
            [2, "failed", 3],
            [3, "sent", 2],
        ] as const) {
            await insertDocument(ctx, "publishingPosts", "10", { postNo, generation, outcome, channelId: "30" })
            await insertDocument(ctx, "publishingAttempts", "10", {
                postNo,
                generation: 2,
                action: "edit",
                outcome: "failed",
                unresolved: false,
                createdAt: now,
                channelId: "30",
            })
        }
    })
    const entries = (await t.query(api.recovery.inbox, args)).entries.flatMap((entry) =>
        entry.kind === "work" && entry.source === "publishing" ? [entry.summary.split(":")[0]] : [],
    )
    assert.deepEqual(entries.sort(), ["Post #2", "Post #3"])
})
async function session(t: ReturnType<typeof backend>) {
    const sessionToken = "a".repeat(64)
    await t.run(async (ctx) => {
        await ctx.db.insert("dashboardSessions", {
            memberServers: [],
            tokenHash: await tokenHash(sessionToken),
            accessToken: "synthetic-sealed-token",
            userId: "20",
            userName: "Synthetic manager",
            servers: [{ id: "10", name: "Synthetic server" }],
            expiresAt: now + hour,
            lifetimeAt: now + 24 * hour,
        })
    })
    return { sessionToken, serverId: "10" }
}

test("the recovery inbox collects open and recent problems from each source, current state first and then newest first", async () => {
    const t = backend(),
        args = await session(t)
    await t.run(async (ctx) => {
        // An unknown send waits for reconcile, a reconciled one and an old failure do not show
        await insertDocument(ctx, "publishingAttempts", "10", {
            postNo: 7,
            action: "send",
            outcome: "uncertain",
            unresolved: true,
            createdAt: now - 3 * hour,
            forumPostName: "Synthetic post",
        })
        await insertDocument(ctx, "publishingAttempts", "10", {
            postNo: 6,
            action: "send",
            outcome: "uncertain",
            unresolved: false,
            createdAt: now - 4 * hour,
        })
        await insertDocument(ctx, "publishingAttempts", "10", {
            postNo: 5,
            action: "edit",
            outcome: "failed",
            unresolved: false,
            createdAt: now - RECOVERY_SETTLED_MS - hour,
        })
        // Schedule entries name their schedule, and a post whose schedule was forgotten has nothing left to recheck
        await insertDocument(ctx, "schedules", "10", { scheduleNo: 2, name: "news" })
        await insertDocument(ctx, "publishingAttempts", "10", {
            postNo: 8,
            action: "send",
            outcome: "uncertain",
            unresolved: true,
            createdAt: now - hour,
            consumer: { type: "schedule", scheduleNo: 2, planRevision: 1, occurrenceNo: 3, deliveryId: "1" },
        })
        await insertDocument(ctx, "scheduleDeliveries", "10", {
            scheduleNo: 2,
            occurrenceNo: 4,
            channelId: "50",
            state: "blocked",
            active: true,
            dueAt: now - 1.5 * hour,
            nextCheckAt: now,
        })
        await insertDocument(ctx, "publishingAttempts", "10", {
            postNo: 11,
            action: "send",
            outcome: "failed",
            unresolved: false,
            createdAt: now - 3.5 * hour,
            consumer: { type: "schedule", scheduleNo: 5, planRevision: 1, occurrenceNo: 1, deliveryId: "2" },
        })
        // An event post names its event, and one whose event was forgotten has nothing left to recheck
        await insertDocument(ctx, "events", "10", { eventNo: 3, name: "study" })
        await insertDocument(ctx, "publishingAttempts", "10", {
            postNo: 9,
            action: "send",
            outcome: "uncertain",
            unresolved: true,
            createdAt: now - 2.5 * hour,
            consumer: { type: "event", eventNo: 3, revision: 2, purpose: "card" },
        })
        await insertDocument(ctx, "publishingAttempts", "10", {
            postNo: 10,
            action: "send",
            outcome: "failed",
            unresolved: false,
            createdAt: now - 4.5 * hour,
            consumer: { type: "event", eventNo: 4, revision: 1, purpose: "reminder" },
        })
        // A suggestion card names the publication check and the reconcile command
        await insertDocument(ctx, "publishingAttempts", "10", {
            postNo: 12,
            action: "send",
            outcome: "uncertain",
            unresolved: true,
            createdAt: now - 2.75 * hour,
            consumer: { type: "suggestion-card", suggestionNo: 6, cardGeneration: 2, desiredRevision: 3 },
        })
        await insertDocument(ctx, "feedSources", "10", {
            provider: "bluesky",
            accountId: "did:plc:syntheticaaaaaaaaaaaaaaa",
            handle: "news.example.test",
        })
        await insertDocument(ctx, "feedSubscriptions", "10", {
            provider: "bluesky",
            accountId: "did:plc:syntheticaaaaaaaaaaaaaaa",
            channelId: "56",
            enabled: false,
            problem: "permission",
            updatedAt: now - 6.6 * hour,
        })
        await insertDocument(ctx, "counters", "10", {
            channelId: "58",
            kind: "role",
            roleId: "40",
            template: "Staff: {count}",
            enabled: true,
            countProblem: "twoFactor",
            updatedAt: now - 6.7 * hour,
        })
        await insertDocument(ctx, "twitchSources", "10", { twitchChannelId: "12345", title: "Synthetic Streamer" })
        await insertDocument(ctx, "twitchSubscriptions", "10", {
            twitchChannelId: "12345",
            channelId: "55",
            enabled: false,
            problem: "permission",
            updatedAt: now - 6.5 * hour,
        })
        await insertDocument(ctx, "counters", "10", {
            channelId: "57",
            kind: "members",
            template: "Members: {count}",
            enabled: false,
            problem: "permission",
            updatedAt: now - 6.6 * hour,
        })
        await insertDocument(ctx, "giveaways", "10", {
            giveawayNo: 3,
            channelId: "62",
            problem: "permission",
            problemAt: now - 6.605 * hour,
        })
        await insertDocument(ctx, "boardSettings", "10", { enabled: true })
        await insertDocument(ctx, "boards", "10", {
            name: "stars",
            emoji: "⭐",
            channelId: "59",
            threshold: 3,
            problem: "permission",
            updatedAt: now - 6.61 * hour,
        })
        await insertDocument(ctx, "stickyMessages", "10", {
            channelId: "64",
            intervalSeconds: 30,
            problem: "permission",
            problemAt: now - 6.7 * hour,
        })
        await insertDocument(ctx, "lockdowns", "10", {
            state: "active",
            startedAt: now - 6.76 * hour,
            counts: { queued: 0, writing: 0, locked: 0, uncertain: 1, failed: 0, skipped: 0, restored: 0 },
        })
        await insertDocument(ctx, "lockdownChannels", "10", {
            channelId: "58",
            phase: "lock",
            state: "uncertain",
        })
        await insertDocument(ctx, "antiNukeIncidents", "10", {
            incidentNo: 2,
            actorId: "37",
            outcome: "uncertain",
            createdAt: now - 6.77 * hour,
        })
        await insertDocument(ctx, "jailRecords", "10", {
            userId: "38",
            state: "jail-uncertain",
            caseNo: 91,
            createdAt: now - 6.78 * hour,
        })
        await insertDocument(ctx, "rightsSuspensions", "10", {
            userId: "39",
            reason: "limit",
            at: now - 6.79 * hour,
        })
        // A YouTube alert names its video by title, never by ID
        await insertDocument(ctx, "youtubeDeliveries", "10", {
            youtubeChannelId: "UC1",
            videoId: "v1",
            title: "Synthetic upload",
        })
        // A channel NeonFlux turned off names its fix, with the channel by the name YouTube commands take
        await insertDocument(ctx, "youtubeSources", "10", { youtubeChannelId: "UC2", title: "Synthetic Channel" })
        await insertDocument(ctx, "youtubeSubscriptions", "10", {
            youtubeChannelId: "UC2",
            channelId: "54",
            enabled: false,
            problem: "permission",
            updatedAt: now - 6.75 * hour,
        })
        await insertDocument(ctx, "publishingAttempts", "10", {
            postNo: 13,
            action: "send",
            outcome: "uncertain",
            unresolved: true,
            createdAt: now - 0.5 * hour,
            consumer: { type: "youtube", youtubeChannelId: "UC1", videoId: "v1" },
        })
        await insertDocument(ctx, "temporaryRoleGrants", "10", {
            userId: "30",
            roleId: "40",
            endsAt: now - 2 * hour,
            nextCheckAt: now + hour,
            updatedAt: now - 9 * hour,
            problem: "uncertain",
        })
        await insertDocument(ctx, "temporaryRoleGrants", "10", {
            userId: "31",
            roleId: "41",
            endsAt: now + hour,
            nextCheckAt: now + hour,
            updatedAt: now - 9 * hour,
        })
        await insertDocument(ctx, "greetingDeliveries", "10", {
            deliveryNo: 4,
            route: "goodbye",
            userId: "32",
            state: "failed",
            reason: "configuration",
            createdAt: now - 5 * hour,
        })
        // Members with closed direct messages, which staff can do nothing about
        for (let i = 0; i < 12; i++)
            await insertDocument(ctx, "greetingDeliveries", "10", {
                deliveryNo: 50 + i,
                route: "dm",
                userId: "39",
                state: "failed",
                createdAt: now - hour,
            })
        await insertDocument(ctx, "tickets", "10", {
            ticketNo: 3,
            state: "uncertain",
            active: true,
            createdAt: now - 6 * hour,
        })
        await insertDocument(ctx, "roleAttempts", "10", {
            userId: "33",
            roleId: "42",
            action: "add",
            consumerKey: "autorole:4",
            outcome: "uncertain",
            createdAt: now - 7 * hour,
        })
        await insertDocument(ctx, "roleAttempts", "10", {
            userId: "34",
            roleId: "43",
            action: "add",
            consumerKey: "onboarding",
            outcome: "uncertain",
            createdAt: now - 7.5 * hour,
            dispatchExpiresAt: now - 7.5 * hour,
        })
        await insertDocument(ctx, "roleAttempts", "10", {
            userId: "36",
            roleId: "44",
            action: "add",
            consumerKey: "picker:colors",
            outcome: "uncertain",
            createdAt: now - 7.6 * hour,
            dispatchExpiresAt: now - 7.6 * hour,
        })
        // A stopped role removal continues by its panel's name, and autorole and the rules panel need no name
        await insertDocument(ctx, "rolePanels", "10", { name: "colors", kind: "reaction" })
        await insertDocument(ctx, "roleWithdrawals", "10", {
            consumerKey: "panel:colors:2",
            step: 1,
            status: "blocked",
            createdAt: now - 7.25 * hour,
        })
        await insertDocument(ctx, "roleWithdrawals", "10", {
            consumerKey: "autorole:3",
            step: 1,
            status: "blocked",
            createdAt: now - 7.75 * hour,
        })
        // Cleanup says why it stopped in plain words and names no message, and a birthday post waits for its channel
        await insertDocument(ctx, "cleanupPolicies", "10", { channelId: "52", enabled: true, blockedReason: "history" })
        await insertDocument(ctx, "cleanupTargets", "10", {
            channelId: "51",
            messageId: "70",
            state: "failed",
            replayBlocked: true,
            updatedAt: now - 5.5 * hour,
        })
        await insertDocument(ctx, "milestoneDeliveries", "10", {
            kind: "birthday",
            userId: "35",
            channelId: "53",
            active: true,
            state: "blocked",
            dueAt: now - 6.5 * hour,
        })
        // Metadata logs are on without a destination, so the feature needs setup
        await insertDocument(ctx, "metadataLogSettings", "10", {
            enabled: true,
            failed: 1,
            uncertain: 2,
            routes: [
                { category: "membership", enabled: false, revision: 1, channelId: "65", ownerId: "20" },
                { category: "resources", enabled: false, revision: 1 },
            ],
            // A channel no route posts to any more is not worth a line
            blockedChannels: [
                { channelId: "65", reason: "permission", since: now, tries: 1, nextAt: now, recordNo: 1 },
            ],
        })
        // The synthetic moderation settings hold DEFCON 1, and a warning about the thread limit stays while it is recent
        await insertDocument(ctx, "moderationSettings", "10")
        await insertDocument(ctx, "helpDeskSettings", "10", { warnedAt: now - 0.25 * hour })
        await insertDocument(ctx, "dashboardSetupJobs", "10", {
            state: "done",
            createdAt: now - 8 * hour,
            expiresAt: now,
            checkedAt: now - 8 * hour,
            problems: [{ kind: "permissions", feature: "moderation", permissions: ["KickMembers"] }],
        })
    })
    const inbox = await t.query(api.recovery.inbox, args)
    const shown = inbox.entries.map((entry) =>
        entry.kind === "work"
            ? `${entry.source}: ${entry.summary} | ${entry.next}`
            : entry.kind === "setup"
              ? `setup: ${entry.problem.kind}`
              : `feature: ${entry.feature}`,
    )
    assert.deepEqual(shown, [
        "feature: logs",
        // The channel that is off leaves YouTube alerts needing a step
        "feature: youtube",
        "feature: twitch",
        "feature: feeds",
        "feature: boards",
        "defcon: DEFCON 1 is active, so NeonFlux pauses automatic posts and other automation | !defcon status, then !defcon set 3 once the threat has passed",
        "logs: Metadata logs: 1 delivery failed and 2 have an unknown outcome. Security alerts are delivered the same way | !logs events list, then !logs delivery show <record> or !logs delivery reconcile <record>",
        "cleanup: Cleanup in <#52> stopped: NeonFlux could not read the channel's messages | Give NeonFlux View channel, Read message history and Manage messages in that channel. It checks again on its own",
        "helpdesk: The server neared Fluxer's limit of 1,000 active threads | Close or archive old forum posts, or let NeonFlux apply each channel's auto-archive time with !helpdesk archive on",
        "youtube: YouTube alert for the video Synthetic upload: NeonFlux could not confirm whether post #13 was sent in channel <#1> | !publish reconcile 13, or record what happened with !publish resolve 13 sent <message-id> or !publish resolve 13 failed. NeonFlux never posts an alert twice",
        "schedules: Schedule news, date 3: NeonFlux could not confirm whether post #8 was sent in channel <#1> | !publish schedule reconcile news 8",
        "schedules: Schedule news, date 4 is waiting: NeonFlux cannot post in <#50> | Give NeonFlux View channel, Send messages and Embed links in that channel. It tries again on its own",
        "temproles: Temporary role <@&40> of <@30>: NeonFlux could not confirm the last role change | !temprole reconcile <@30>",
        "events: Card of event study: NeonFlux could not confirm whether post #9 was sent in channel <#1> | !event reconcile study 9",
        "suggestions: Card of suggestion #6: NeonFlux could not confirm whether post #12 was sent in channel <#1> | !suggest publication 6, then !suggest reconcile 6",
        "publishing: Post #7: NeonFlux could not confirm whether it was sent in channel <#1> | !publish reconcile 7, or record what happened with !publish resolve 7 sent <message-id> or !publish resolve 7 failed",
        "schedules: Schedule #5, date 1: Post #11 could not be sent in channel <#1>, and nothing changed | The schedule was forgotten, so NeonFlux cannot recheck the post. Check the channel in Fluxer if it matters",
        "events: Reminder of event #4: Post #10 could not be sent in channel <#1>, and nothing changed | The event was forgotten, so NeonFlux cannot recheck the post. Check the channel in Fluxer if it matters",
        "greetings: Goodbye greeting #4 for <@32>: Not sent because the greeting settings changed | !goodbye status 4. NeonFlux never sends a greeting twice",
        "cleanup: Cleanup in <#51>: A message could not be deleted | !cleanup status <#51> messages shows it. NeonFlux never repeats a deletion, so check the message yourself",
        "tickets: Ticket #3: NeonFlux could not confirm whether its channel was created | !ticket show 3. Check Fluxer for a leftover channel. The owner or an Administrator can free the slot with !ticket abandon 3",
        "milestones: Birthday post for <@35> is waiting: NeonFlux cannot post in <#53> | Give NeonFlux View channel, Send messages and Embed links in that channel. It tries again on its own",
        "twitch: Twitch alerts for Synthetic Streamer are off: NeonFlux cannot post in <#55> | Give NeonFlux View channel, Send messages and Embed links in that channel, then turn the alerts back on with !twitch add Synthetic Streamer #channel",
        "feeds: Bluesky posts of news.example.test are off: NeonFlux cannot post in <#56> | Give NeonFlux View channel, Send messages and Embed links in that channel, then turn the posts back on with !feed add bluesky news.example.test #channel",
        'counters: A counter is off: NeonFlux cannot rename <#57> | Give NeonFlux View channel and Manage channels in that channel, then turn it back on with !counter set <#57> "Members: {count}"',
        "giveaways: Giveaway #3 cannot draw: NeonFlux cannot read its entries in <#62> | Give NeonFlux View channel and Read message history there. It tries again on its own",
        "boards: Board stars is stopped: NeonFlux cannot post in <#59> | Give NeonFlux View channel, Send messages and Embed links in that channel, then turn it back on with !board set stars channel <#59>",
        "counters: A counter in <#58> cannot read its count, so the channel keeps its name | Fluxer refuses NeonFlux's member search while this server requires two-factor authentication for moderation. Give NeonFlux Manage nicknames instead of its moderation permissions, or remove that requirement",
        "sticky: The sticky message in <#64> stopped: NeonFlux cannot post there | Give NeonFlux View channel and Send messages in that channel, then save it again, on the dashboard or with !sticky interval <#64> 30",
        "youtube: YouTube alerts for Synthetic Channel are off: NeonFlux cannot post in <#54> | Give NeonFlux View channel, Send messages and Embed links in that channel, then turn the alerts back on with !youtube add Synthetic Channel #channel",
        "lockdown: NeonFlux could not confirm whether it locked <#58> in the lockdown | !lockdown status reads the channel and settles it, and NeonFlux never repeats the change on its own",
        "antinuke: Anti-nuke incident 2: NeonFlux could not confirm its response | !antinuke incident 2 reads the member and settles it. Check what they can still do",
        "jail: NeonFlux could not confirm a jail | !mod recover 91 reads the member and settles it, and NeonFlux never repeats the change on its own",
        "rights: 1 member's bot-only rights are suspended, after a limit or anti-nuke | Staff see who with !mod rights status. Check what happened, then the server owner can run !mod rights clear @member",
        "roles: <@33>: NeonFlux could not confirm whether it gave <@&42> | !autorole reconcile <@33>",
        "removals: Panel colors: Taking back its roles stopped at a role change that needs a check | Continue with !roles next colors, or !roles delete colors to finish a deletion",
        "roles: <@34>: NeonFlux could not confirm whether it gave <@&43> | !onboarding reconcile <@34>",
        "roles: <@36>: NeonFlux could not confirm whether it gave <@&44> | !rolepicker reconcile <@36>",
        "removals: Autorole: Taking back its roles stopped at a role change that needs a check | Continue with !autorole next",
        "setup: permissions",
    ])
    assert.equal(inbox.truncated, false)
    assert.equal(inbox.cut, undefined)
    // Problems with roles lead to the page of what gave the role, whatever their instructions say
    assert.deepEqual(
        inbox.entries.flatMap((entry) =>
            entry.kind === "work" && (entry.source === "roles" || entry.source === "removals") ? [entry.section] : [],
        ),
        ["autorole", "reaction", "onboarding", "rolepicker", "autorole"],
    )
    // A source added to the contract fails here until this scenario shows it, which needs a reader in recovery.ts
    assert.deepEqual(
        [...new Set(inbox.entries.flatMap((entry) => (entry.kind === "work" ? [entry.source] : [])))].sort(),
        [...RecoverySource.literals].sort(),
    )
    // The bot reads the same inbox for !recovery
    assert.deepEqual(await (await botCall(t, "/recovery/list", { serverId: "10" })).json(), inbox)
    await assert.rejects(t.query(api.recovery.inbox, { ...args, serverId: "11" }))
})

test("each source shows at most its newest entries", async () => {
    const t = backend(),
        args = await session(t)
    await t.run(async (ctx) => {
        for (let i = 0; i < RECOVERY_PER_SOURCE + 5; i++)
            await insertDocument(ctx, "publishingAttempts", "10", {
                postNo: i + 1,
                action: "send",
                outcome: "uncertain",
                unresolved: true,
                createdAt: now - hour + i,
            })
    })
    const posts = ((await t.query(api.recovery.inbox, args)) as RecoveryInbox).entries.map((entry) =>
        entry.kind === "work" ? entry.summary.split(":")[0] : "",
    )
    assert.deepEqual(
        posts,
        Array.from({ length: RECOVERY_PER_SOURCE }, (_, i) => `Post #${RECOVERY_PER_SOURCE + 5 - i}`),
    )
})

test("a blocked role removal is listed behind any number of finished ones", async () => {
    const t = backend(),
        args = await session(t)
    await t.run(async (ctx) => {
        // Finished removals come first in consumer order and are newer, which once hid the blocked one
        for (let i = 0; i < 60; i++)
            await insertDocument(ctx, "roleWithdrawals", "10", {
                consumerKey: `autorole:${i}`,
                step: 1,
                status: "complete",
                createdAt: now - i,
                expiresAt: now + hour,
            })
        await insertDocument(ctx, "roleWithdrawals", "10", {
            consumerKey: "panel:zz:1",
            step: 1,
            status: "blocked",
            createdAt: now - hour,
        })
    })
    const removals = ((await t.query(api.recovery.inbox, args)) as RecoveryInbox).entries.flatMap((entry) =>
        entry.kind === "work" && entry.source === "removals" ? [entry.summary] : [],
    )
    assert.equal(removals.length, 1)
    assert.match(removals[0]!, /zz/)
})

test("a source with two kinds of work shows at most its newest entries across both", async () => {
    const t = backend(),
        args = await session(t)
    await t.run(async (ctx) => {
        for (let i = 0; i < RECOVERY_PER_SOURCE; i++)
            await insertDocument(ctx, "roleAttempts", "10", {
                userId: String(100 + i),
                roleId: "42",
                action: "add",
                consumerKey: "autorole:4",
                outcome: "uncertain",
                createdAt: now - hour + i,
            })
        for (let i = 0; i < 3; i++)
            await insertDocument(ctx, "roleWithdrawals", "10", {
                consumerKey: `autorole:${i}`,
                step: 1,
                status: "blocked",
                createdAt: now - 1 - i,
            })
        for (let i = 0; i < RECOVERY_PER_SOURCE; i++)
            await insertDocument(ctx, "cleanupTargets", "10", {
                channelId: String(60 + i),
                messageId: String(70 + i),
                state: "failed",
                replayBlocked: true,
                updatedAt: now - hour + i,
            })
        for (const channelId of ["52", "53"])
            await insertDocument(ctx, "cleanupPolicies", "10", { channelId, enabled: true, blockedReason: "history" })
    })
    const inbox = (await t.query(api.recovery.inbox, args)) as RecoveryInbox
    const summaries = (source: string) =>
        inbox.entries.flatMap((entry) => (entry.kind === "work" && entry.source === source ? [entry.summary] : []))
    // Stopped role removals are their own source, so they never push unconfirmed role changes out
    const roles = summaries("roles")
    assert.equal(roles.length, RECOVERY_PER_SOURCE)
    for (let i = 0; i < RECOVERY_PER_SOURCE; i++) assert(roles.some((summary) => summary.startsWith(`<@${100 + i}>`)))
    assert.equal(summaries("removals").filter((summary) => summary.startsWith("Autorole:")).length, 3)
    // Blocked policies are current state and come first, then the newest failed deletions
    const cleanup = summaries("cleanup")
    assert.deepEqual(
        cleanup.map((summary) => /<#(\d+)>/.exec(summary)![1]).sort(),
        ["52", "53", ...Array.from({ length: RECOVERY_PER_SOURCE - 2 }, (_, i) => String(62 + i))].sort(),
    )
})

test("stopped role removals page past the newest 10 to the last one, in the inbox and for the bot", async () => {
    const t = backend(),
        args = await session(t)
    await t.run(async (ctx) => {
        for (let i = 0; i < 25; i++)
            await insertDocument(ctx, "roleWithdrawals", "10", {
                consumerKey: `autorole:${i}`,
                step: 1,
                status: "blocked",
                createdAt: now - hour + i,
            })
    })
    const removals = (inbox: RecoveryInbox) =>
        inbox.entries.flatMap((entry) =>
            entry.kind === "work" && entry.source === "removals" ? [entry.at! - (now - hour)] : [],
        )
    const first = (await t.query(api.recovery.inbox, args)) as RecoveryInbox
    assert.deepEqual(removals(first), [24, 23, 22, 21, 20, 19, 18, 17, 16, 15])
    assert.equal(first.nextRemovalsBefore, now - hour + 15)
    // A page holds only stopped removals, and the last one has no cursor
    const second = (await t.query(api.recovery.inbox, {
        ...args,
        removalsBefore: first.nextRemovalsBefore!,
    })) as RecoveryInbox
    assert.deepEqual(removals(second), [14, 13, 12, 11, 10, 9, 8, 7, 6, 5])
    assert.equal(second.entries.length, 10)
    const bot = (await (
        await botCall(t, "/recovery/list", { serverId: "10", removalsBefore: second.nextRemovalsBefore })
    ).json()) as RecoveryInbox
    assert.deepEqual([removals(bot), bot.nextRemovalsBefore], [[4, 3, 2, 1, 0], undefined])
})

test("a stopped cleanup channel is shown behind any number of healthy ones", async () => {
    const t = backend(),
        args = await session(t)
    await t.run(async (ctx) => {
        for (let i = 0; i < 60; i++)
            await insertDocument(ctx, "cleanupPolicies", "10", {
                channelId: String(100 + i),
                enabled: true,
                nextCheckAt: now + i,
            })
        await insertDocument(ctx, "cleanupPolicies", "10", {
            channelId: "99",
            enabled: true,
            nextCheckAt: now + hour,
            blockedReason: "history",
        })
    })
    const inbox = (await t.query(api.recovery.inbox, args)) as RecoveryInbox
    assert.deepEqual(
        inbox.entries.flatMap((entry) => (entry.kind === "work" && entry.source === "cleanup" ? [entry.summary] : [])),
        ["Cleanup in <#99> stopped: NeonFlux could not read the channel's messages"],
    )
})

test("a full inbox still shows the first 10 stopped role removals, so the next page starts right after them", async () => {
    const t = backend(),
        args = await session(t)
    await t.run(async (ctx) => {
        for (let i = 0; i < 12; i++)
            await insertDocument(ctx, "roleWithdrawals", "10", {
                consumerKey: `autorole:${i}`,
                step: 1,
                status: "blocked",
                createdAt: now - hour + i,
            })
        // 100 newer problems of the latest permission check fill the inbox on their own
        await insertDocument(ctx, "dashboardSetupJobs", "10", {
            state: "done",
            checkedAt: now,
            problems: Array.from({ length: 100 }, (_, i) => ({ kind: "gateway", state: `synthetic-${i}` })),
        })
    })
    const first = (await t.query(api.recovery.inbox, args)) as RecoveryInbox
    const removals = first.entries.flatMap((entry) =>
        entry.kind === "work" && entry.source === "removals" ? [entry.at! - (now - hour)] : [],
    )
    assert.deepEqual(removals, [11, 10, 9, 8, 7, 6, 5, 4, 3, 2])
    assert.deepEqual([first.entries.length, first.truncated], [100, true])
    assert.equal(first.nextRemovalsBefore, now - hour + 2)
})

test("The inbox names the sources that hold more than it lists", async () => {
    const t = backend(),
        args = await session(t)
    await t.run(async (ctx) => {
        for (let i = 0; i < 12; i++)
            await insertDocument(ctx, "roleAttempts", "10", {
                consumerKey: "autorole:1",
                userId: `${100 + i}`,
                roleId: "42",
                action: "add",
                outcome: "uncertain",
                createdAt: now - hour + i,
            })
    })
    const inbox = (await t.query(api.recovery.inbox, args)) as RecoveryInbox
    assert.equal(inbox.entries.length, 10)
    assert.deepEqual(inbox.cut, ["roles"])
})

test("Recovery selects work before limiting each page, even behind healthy or settled rows", async () => {
    const t = backend(),
        args = await session(t)
    await t.run(async (ctx) => {
        await insertDocument(ctx, "tickets", "10", {
            state: "uncertain",
            ticketNo: 7,
            channelId: "20",
            transition: "close",
            createdAt: now - hour,
        })
        await insertDocument(ctx, "tickets", "11", { state: "uncertain", ticketNo: 8 })
        await insertDocument(ctx, "greetingDeliveries", "10", { state: "uncertain", createdAt: now - hour })
        await insertDocument(ctx, "roleAttempts", "10", {
            outcome: "uncertain",
            createdAt: now - hour,
            dispatchExpiresAt: now - hour,
        })
        await insertDocument(ctx, "publishingAttempts", "10", {
            outcome: "uncertain",
            unresolved: true,
            createdAt: now - hour,
        })
        await insertDocument(ctx, "temporaryRoleGrants", "10", { problem: "permission", nextCheckAt: now + hour })
        for (const table of ["scheduleDeliveries", "milestoneDeliveries"] as const)
            await insertDocument(ctx, table, "10", {
                active: true,
                state: "blocked",
                dueAt: now - hour,
                createdAt: now - hour,
                nextCheckAt: now + hour,
            })
        for (let i = 0; i < 55; i++) {
            await insertDocument(ctx, "tickets", "10", { state: "retired", ticketNo: 8 + i, createdAt: now })
            await insertDocument(ctx, "greetingDeliveries", "10", { state: "sent", createdAt: now })
            await insertDocument(ctx, "roleAttempts", "10", {
                outcome: "uncertain",
                observationAt: now,
                createdAt: now,
                dispatchExpiresAt: now,
            })
            await insertDocument(ctx, "publishingAttempts", "10", {
                outcome: "uncertain",
                unresolved: false,
                createdAt: now,
            })
            await insertDocument(ctx, "temporaryRoleGrants", "10", { problem: "waiting", nextCheckAt: now })
            for (const table of ["scheduleDeliveries", "milestoneDeliveries"] as const)
                await insertDocument(ctx, table, "10", { active: true, createdAt: now, nextCheckAt: now })
        }
    })
    const entries = (await t.query(api.recovery.inbox, args)).entries.flatMap((entry) =>
        entry.kind === "work" ? [entry] : [],
    )
    assert.deepEqual(entries.map((entry) => entry.source).sort(), [
        "greetings",
        "milestones",
        "publishing",
        "roles",
        "schedules",
        "temproles",
        "tickets",
    ])
    assert.match(entries.find((entry) => entry.source === "tickets")!.next, /ticket reconcile 7/)
})

test("An unknown opening whose slot was freed offers no further abandon or channel check command", async () => {
    const t = backend(),
        args = await session(t)
    await t.run((ctx) => insertDocument(ctx, "tickets", "10", { state: "uncertain", ticketNo: 7, active: false }))
    const [entry] = (await t.query(api.recovery.inbox, args)).entries
    assert.ok(entry?.kind === "work" && entry.source === "tickets")
    assert.match(entry.next, /!ticket show 7/)
    assert.doesNotMatch(entry.next, /!ticket (abandon|reconcile)/)
})

test("Half-finished closes and lost transcripts are listed with the command that goes on, and running or settled ones are not", async () => {
    const t = backend(),
        args = await session(t)
    await t.run(async (ctx) => {
        const ticket = (ticketNo: number, state: string, extra = {}) =>
            insertDocument(ctx, "tickets", "10", { ticketNo, state, active: state !== "closed", ...extra })
        await ticket(1, "closing", { transition: "close", completedSteps: 1 })
        await ticket(2, "reopening", { transition: "reopen", completedSteps: 1 })
        await ticket(3, "closed", { transcriptFailed: true })
        await ticket(4, "closed", { transcriptFailed: true, erased: true })
        await ticket(5, "retired", { transcriptFailed: true })
        await ticket(6, "open")
        const running = await insertDocument(ctx, "ticketAttempts", "10", { ticketNo: 7, outcome: "pending" })
        await ticket(7, "closing", { transition: "close", completedSteps: 1, currentAttemptId: running })
    })
    const next = (await t.query(api.recovery.inbox, args)).entries.map((entry) =>
        entry.kind === "work" ? entry.next : entry.kind,
    )
    assert.equal(next.length, 3)
    for (const command of ["!ticket close 1", "!ticket reopen 2", "!ticket transcript 3 capture"])
        assert.equal(next.filter((step) => step.includes(command)).length, 1, command)
})
