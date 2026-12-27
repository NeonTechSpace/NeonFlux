import { v } from "convex/values"
import { query, type QueryCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import {
    RECOVERY_LIMIT,
    RecoveryListRequest,
    type DashboardOverviewSection,
    type RecoveryEntry,
    type RecoveryInbox,
    type RecoverySource,
    type SetupProblem,
} from "@neonflux/contracts/setup"
import { serviceQuery } from "./serviceGuard.ts"
import { dashboardSession } from "./dashboard.ts"
import { readSetupSections } from "./setupCheck.ts"
import { config as moderationConfig, readSettings as readModeration } from "./moderationStore.ts"
import { readHelpDesk } from "./helpDesk.ts"
import { TEMPORARY_ROLE_KEY } from "./temporaryRolesStore.ts"
import { ONBOARDING_ROLE_KEY } from "./onboardingDomain.ts"
import { decode, fail } from "./validation.ts"
import { youtubeSource, youtubeSubscriptions } from "./youtubeStore.ts"
import { twitchSource, twitchSubscriptions } from "./twitchStore.ts"
import { lockdownChannelsIn, readLockdown } from "./lockdownStore.ts"
import { readJailSettings } from "./jailStore.ts"
import { RIGHTS_SUSPENDED_COUNT_LIMIT } from "@neonflux/contracts/rights"
import { feedDelivery, feedSource, feedSubscriptions } from "./feedStore.ts"
import { isGameStore, feedProviderNames } from "@neonflux/contracts/feeds"
import { readCounters } from "./countersStore.ts"
import { counterCountProblemText } from "@neonflux/contracts/counters"
import { giveawayRow } from "./giveawaysStore.ts"
import { readBoards } from "./boardsStore.ts"
import { readStickies } from "./sticky.ts"
import { bodiesGone } from "./ticketStore.ts"

// The recovery inbox: failed, stuck or uncertain work that a feature already records, the features that are on but cannot act and the
// problems of the latest permission check. Indexes select problems before the page limit, so healthy rows never hide them.
// Stopped role removals continue in pages, so every one of them can be listed
export const RECOVERY_PER_SOURCE = 10
/** Failures that nothing can resolve anymore stay in the inbox this long, so it shows what needs attention now */
export const RECOVERY_SETTLED_MS = 7 * 86400000
// A jail this long past its end is one its release could not run
const JAIL_RELEASE_LATE_MS = 5 * 60000

type Work = Extract<RecoveryEntry, { kind: "work" }>
const work = (
    source: RecoverySource,
    summary: string,
    next: string,
    at?: number,
    section?: DashboardOverviewSection,
): Work => ({
    kind: "work",
    source,
    ...(at !== undefined ? { at } : {}),
    summary,
    next,
    ...(section ? { section } : {}),
})
/** The page of the feature that gave a role, by the key of what gave it */
const roleSection = (key: string, panelKind: "reaction" | "verification" | undefined): DashboardOverviewSection =>
    key.startsWith("panel:")
        ? panelKind === "verification"
            ? "verification"
            : "reaction"
        : key.startsWith("autorole:")
          ? "autorole"
          : key === TEMPORARY_ROLE_KEY
            ? "temproles"
            : key === "level"
              ? "leveling"
              : key === ONBOARDING_ROLE_KEY
                ? "onboarding"
                : "rolepicker"
const newest = <T>(rows: T[], at: (row: T) => number) =>
    rows.sort((a, b) => at(b) - at(a)).slice(0, RECOVERY_PER_SOURCE)
const retried = "NeonFlux tries again every 10 minutes"
// Members, roles and channels are mention markup, which chat shows as names and the website's recovery inbox shows the same way.
// Commands name a member by mention and a panel by name, so staff type them as chat shows them
const member = (id: string) => `<@${id}>`,
    role = (id: string) => `<@&${id}>`,
    channel = (id: string) => `<#${id}>`

// Posts of every feature go through the publisher, whose attempts keep an unknown outcome open until it is reconciled or resolved
async function publishingEntry(ctx: QueryCtx, attempt: Doc<"publishingAttempts">): Promise<Work> {
    const consumer = attempt.consumer,
        post = attempt.postNo,
        unknown = attempt.outcome === "uncertain",
        subject = consumer ? `Post #${post}` : "It"
    // A send to a forum or media channel creates a forum post, whose thread is known once Fluxer answered
    const done = `${attempt.action === "send" ? "sent" : "edited"}${attempt.threadId ? ` in the forum post ${channel(attempt.threadId)}` : ` in channel ${channel(attempt.channelId)}`}`
    const outcome = unknown
        ? `NeonFlux could not confirm whether ${subject.toLowerCase()} was ${done}`
        : `${subject} could not be ${done}, and nothing changed`
    if (!consumer)
        return work(
            "publishing",
            `Post #${post}: ${outcome}${attempt.source?.type === "dashboard-message" ? " · Request " + attempt.source.jobId : ""}`,
            unknown
                ? `!publish reconcile ${post}, or record what happened with !publish resolve ${post} sent <message-id> or !publish resolve ${post} failed`
                : `!publish status ${post}, then send or edit it again`,
            attempt.createdAt,
        )
    if (consumer.type === "schedule") {
        // Schedule commands name the schedule, so its row is read once by number. A forgotten schedule has nothing left to recheck
        const schedule = await ctx.db
            .query("schedules")
            .withIndex("by_number", (q) => q.eq("serverId", attempt.serverId).eq("scheduleNo", consumer.scheduleNo))
            .unique()
        return work(
            "schedules",
            `Schedule ${schedule?.name ?? `#${consumer.scheduleNo}`}, date ${consumer.occurrenceNo}: ${outcome}`,
            !schedule
                ? "The schedule was forgotten, so NeonFlux cannot recheck the post. Check the channel in Fluxer if it matters"
                : unknown
                  ? `!publish schedule reconcile ${schedule.name} ${post}`
                  : `!publish schedule status ${schedule.name}`,
            attempt.createdAt,
        )
    }
    if (consumer.type === "event") {
        // Event commands name the event, so its row is read once by number. A forgotten event has nothing left to recheck
        const event = await ctx.db
            .query("events")
            .withIndex("by_number", (q) => q.eq("serverId", attempt.serverId).eq("eventNo", consumer.eventNo))
            .unique()
        return work(
            "events",
            `${consumer.purpose === "card" ? "Card" : "Reminder"} of event ${event?.name ?? `#${consumer.eventNo}`}: ${outcome}`,
            !event
                ? "The event was forgotten, so NeonFlux cannot recheck the post. Check the channel in Fluxer if it matters"
                : unknown
                  ? `!event reconcile ${event.name} ${post}`
                  : `!event status ${event.name}`,
            attempt.createdAt,
        )
    }
    if (consumer.type === "milestone")
        return work(
            "milestones",
            `${consumer.kind === "birthday" ? "Birthday" : "Anniversary"} post for ${member(consumer.userId)}: ${outcome}`,
            unknown ? `!milestone reconcile ${consumer.kind} ${post}` : `!milestone status ${consumer.kind}`,
            attempt.createdAt,
        )
    if (consumer.type === "youtube") {
        // The alert names its video by title, read once from the server's own delivery row
        const delivery = await ctx.db
            .query("youtubeDeliveries")
            .withIndex("by_video", (q) =>
                q
                    .eq("serverId", attempt.serverId)
                    .eq("youtubeChannelId", consumer.youtubeChannelId)
                    .eq("videoId", consumer.videoId),
            )
            .first()
        return work(
            "youtube",
            `YouTube alert for ${delivery ? `the video ${delivery.title}` : "a new video"}: ${outcome}`,
            unknown
                ? `!publish reconcile ${post}, or record what happened with !publish resolve ${post} sent <message-id> or !publish resolve ${post} failed. NeonFlux never posts an alert twice`
                : "!youtube status shows the channel's alerts",
            attempt.createdAt,
        )
    }
    if (consumer.type === "board") {
        // A count update that failed is corrected by a later one, so only a post's unknown outcome needs staff
        return work(
            "boards",
            `A board post: ${outcome}`,
            unknown
                ? `!publish reconcile ${post}, or record what happened with !publish resolve ${post} sent <message-id> or !publish resolve ${post} failed. NeonFlux never posts a message on a board twice`
                : "!board list shows the boards",
            attempt.createdAt,
        )
    }
    if (consumer.type === "feed") {
        // The post names itself by its opening words, read once from the server's own delivery row
        const delivery = await feedDelivery(
            ctx,
            attempt.serverId,
            consumer.provider,
            consumer.accountId,
            consumer.itemId,
        )
        return work(
            "feeds",
            `${feedProviderNames[consumer.provider]} post ${delivery ? delivery.title : "from a followed account"}: ${outcome}`,
            unknown
                ? `!publish reconcile ${post}, or record what happened with !publish resolve ${post} sent <message-id> or !publish resolve ${post} failed. NeonFlux never posts a feed post twice`
                : "!feed status shows the followed accounts",
            attempt.createdAt,
        )
    }
    if (consumer.type === "giveaway") {
        const row = await giveawayRow(ctx, attempt.serverId, consumer.giveawayNo)
        return work(
            "giveaways",
            `Card of giveaway #${consumer.giveawayNo}${row ? ` for ${row.prize}` : ""}: ${outcome}`,
            unknown
                ? `!publish reconcile ${post}, or record what happened with !publish resolve ${post} sent <message-id> or !publish resolve ${post} failed. NeonFlux never posts a card twice`
                : `!giveaway show ${consumer.giveawayNo}`,
            attempt.createdAt,
        )
    }
    if (consumer.type === "twitch") {
        // The alert names its stream by title, read once from the server's own delivery row
        const delivery = await ctx.db
            .query("twitchDeliveries")
            .withIndex("by_stream", (q) =>
                q
                    .eq("serverId", attempt.serverId)
                    .eq("twitchChannelId", consumer.twitchChannelId)
                    .eq("streamId", consumer.streamId),
            )
            .first()
        return work(
            "twitch",
            `Twitch alert for ${delivery ? `the stream ${delivery.title}` : "a new stream"}: ${outcome}`,
            unknown
                ? `!publish reconcile ${post}, or record what happened with !publish resolve ${post} sent <message-id> or !publish resolve ${post} failed. NeonFlux never posts an alert twice`
                : "!twitch status shows the channel's alerts",
            attempt.createdAt,
        )
    }
    return work(
        "suggestions",
        `Card of suggestion #${consumer.suggestionNo}: ${outcome}`,
        `!suggest publication ${consumer.suggestionNo}, then !suggest reconcile ${consumer.suggestionNo}`,
        attempt.createdAt,
    )
}

async function readPublishing(ctx: QueryCtx, serverId: string, now: number) {
    const unknown = await ctx.db
        .query("publishingAttempts")
        .withIndex("by_recovery", (q) => q.eq("serverId", serverId).eq("outcome", "uncertain").eq("unresolved", true))
        .order("desc")
        .take(RECOVERY_PER_SOURCE)
    const failed = await ctx.db
        .query("publishingAttempts")
        .withIndex("by_pending", (q) =>
            q
                .eq("serverId", serverId)
                .eq("outcome", "failed")
                .gt("createdAt", now - RECOVERY_SETTLED_MS),
        )
        .order("desc")
        // A failed count update needs nothing from staff, since the next change corrects the card
        .filter((q) => q.or(q.neq(q.field("consumer.type"), "board"), q.neq(q.field("action"), "edit")))
        .take(RECOVERY_PER_SOURCE)
    // A failed edit needs nothing from staff once a later edit of the same post worked
    const open = await Promise.all(
        failed.map(async (attempt) => {
            const post = await ctx.db
                .query("publishingPosts")
                .withIndex("by_server_post", (q) => q.eq("serverId", serverId).eq("postNo", attempt.postNo))
                .unique()
            return post?.outcome === "sent" && post.generation > attempt.generation ? [] : [attempt]
        }),
    )
    return Promise.all(
        newest([...unknown, ...open.flat()], (attempt) => attempt.createdAt).map((attempt) =>
            publishingEntry(ctx, attempt),
        ),
    )
}

async function readRoles(ctx: QueryCtx, serverId: string) {
    const attempts = await ctx.db
        .query("roleAttempts")
        .withIndex("by_recovery", (q) =>
            q.eq("serverId", serverId).eq("outcome", "uncertain").eq("observationAt", undefined),
        )
        .order("desc")
        .take(RECOVERY_PER_SOURCE)
    const entries: Work[] = []
    for (const attempt of attempts) {
        const key = attempt.consumerKey,
            user = attempt.userId,
            panel = /^panel:(.+):\d+$/.exec(key)?.[1]
        const kind = panel
            ? (
                  await ctx.db
                      .query("rolePanels")
                      .withIndex("by_server_name", (q) => q.eq("serverId", serverId).eq("name", panel))
                      .unique()
              )?.kind
            : undefined
        const who = member(user),
            next = panel
                ? kind === "verification"
                    ? `!verify reconcile ${who}`
                    : `!roles reconcile ${panel} ${who}`
                : key.startsWith("autorole:")
                  ? `!autorole reconcile ${who}`
                  : key === TEMPORARY_ROLE_KEY
                    ? `!temprole reconcile ${who}`
                    : key === "level"
                      ? `!level reconcile ${who}`
                      : key === ONBOARDING_ROLE_KEY
                        ? `!onboarding reconcile ${who}`
                        : `!rolepicker reconcile ${who}`
        entries.push(
            work(
                "roles",
                `${member(user)}: NeonFlux could not confirm whether it ${attempt.action === "add" ? "gave" : "removed"} ${role(attempt.roleId)}`,
                next,
                attempt.createdAt,
                roleSection(key, kind),
            ),
        )
    }
    return entries
}

// Role removals that stopped at a change that needs a check, newest first by when each started, 10 at a time. before continues the list
async function readRemovals(ctx: QueryCtx, serverId: string, before?: number) {
    const rows = await ctx.db
        .query("roleWithdrawals")
        .withIndex("by_server_status", (q) =>
            before === undefined
                ? q.eq("serverId", serverId).eq("status", "blocked")
                : q.eq("serverId", serverId).eq("status", "blocked").lt("createdAt", before),
        )
        .order("desc")
        .take(RECOVERY_PER_SOURCE + 1)
    const shown = rows.slice(0, RECOVERY_PER_SOURCE),
        entries: Work[] = []
    for (const row of shown) {
        const panel = /^panel:(.+):\d+$/.exec(row.consumerKey)?.[1]
        const kind = panel
            ? (
                  await ctx.db
                      .query("rolePanels")
                      .withIndex("by_server_name", (q) => q.eq("serverId", serverId).eq("name", panel))
                      .unique()
              )?.kind
            : undefined
        // Autorole and the rules panel continue their newest removal, and a reaction panel is named. A stopped deletion
        // is finished by deleting again, since only its last revision's withdrawal carries the deletion
        const command = !panel
            ? "!autorole next"
            : kind === "verification"
              ? "!verify next"
              : `!roles next ${panel}, or !roles delete ${panel} to finish a deletion`
        entries.push(
            work(
                "removals",
                `${panel ? `Panel ${panel}` : "Autorole"}: Taking back its roles stopped at a role change that needs a check`,
                `Continue with ${command}`,
                row.createdAt,
                roleSection(row.consumerKey, kind),
            ),
        )
    }
    return { entries, ...(rows.length > shown.length ? { next: shown.at(-1)!.createdAt } : {}) }
}

const temporaryProblems: Record<
    Exclude<NonNullable<Doc<"temporaryRoleGrants">["problem"]>, "waiting">,
    [string, string]
> = {
    permission: ["NeonFlux lacks Manage roles", `Grant Manage roles to the NeonFlux role. ${retried}`],
    role: ["the role ranks at or above NeonFlux's highest role", `Move the NeonFlux role above the role. ${retried}`],
    refused: ["Fluxer refused the change", `!health names missing permissions. ${retried}`],
    unavailable: ["Fluxer could not be read", retried],
    uncertain: ["NeonFlux could not confirm the last role change", ""],
}
async function readTemporaryRoles(ctx: QueryCtx, serverId: string, now: number) {
    // A grant waiting for its member needs no staff step, since NeonFlux tries again until it ends
    const grants = (
        await Promise.all(
            (Object.keys(temporaryProblems) as (keyof typeof temporaryProblems)[]).map((problem) =>
                ctx.db
                    .query("temporaryRoleGrants")
                    .withIndex("by_recovery", (q) => q.eq("serverId", serverId).eq("problem", problem))
                    .order("desc")
                    .take(RECOVERY_PER_SOURCE),
            ),
        )
    ).flat()
    // A removal problem dates from the end time, and an unconfirmed grant or renewal from its last change
    const at = (grant: Doc<"temporaryRoleGrants">) => (grant.endsAt <= now ? grant.endsAt : grant.updatedAt)
    return newest(grants, at).map((grant) => {
        const [why, next] = temporaryProblems[grant.problem as keyof typeof temporaryProblems]
        return work(
            "temproles",
            `Temporary role ${role(grant.roleId)} of ${member(grant.userId)}: ${why}`,
            next || `!temprole reconcile ${member(grant.userId)}`,
            at(grant),
        )
    })
}

// Closes and reopens that stopped after their first step, and tickets whose transcript could not be saved
async function readStoppedTickets(ctx: QueryCtx, serverId: string) {
    const entries: Work[] = []
    for (const state of ["closing", "reopening"] as const) {
        const rows = await ctx.db
            .query("tickets")
            .withIndex("by_recovery", (q) => q.eq("serverId", serverId).eq("state", state))
            .order("desc")
            .take(RECOVERY_PER_SOURCE)
        for (const ticket of rows) {
            const attempt = ticket.currentAttemptId ? await ctx.db.get(ticket.currentAttemptId) : null
            // Its next step is running right now
            if (attempt?.outcome === "pending") continue
            entries.push(
                work(
                    "tickets",
                    state === "closing"
                        ? `Ticket #${ticket.ticketNo} is only half closed, so its member may still write in it`
                        : `Ticket #${ticket.ticketNo} is only half reopened`,
                    state === "closing"
                        ? `!ticket close ${ticket.ticketNo} finishes it`
                        : `!ticket reopen ${ticket.ticketNo} finishes it`,
                    attempt?.finishedAt ?? ticket.createdAt,
                ),
            )
        }
    }
    for (const state of ["closed", "open"] as const) {
        const rows = await ctx.db
            .query("tickets")
            .withIndex("by_transcript_failed", (q) =>
                q.eq("serverId", serverId).eq("transcriptFailed", true).eq("state", state),
            )
            .order("desc")
            .take(RECOVERY_PER_SOURCE)
        for (const ticket of rows)
            if (!bodiesGone(ticket))
                entries.push(
                    work(
                        "tickets",
                        `Ticket #${ticket.ticketNo}: its transcript could not be saved`,
                        `!ticket show ${ticket.ticketNo} names what is wrong. After that, !ticket transcript ${ticket.ticketNo} capture saves it`,
                        ticket.closedAt ?? ticket.createdAt,
                    ),
                )
    }
    return newest(entries, (entry) => entry.at ?? 0)
}
async function readTickets(ctx: QueryCtx, serverId: string) {
    const tickets = await ctx.db
        .query("tickets")
        .withIndex("by_recovery", (q) => q.eq("serverId", serverId).eq("state", "uncertain"))
        .order("desc")
        .take(RECOVERY_PER_SOURCE)
    const entries: Work[] = []
    for (const ticket of tickets) {
        const attempt = ticket.currentAttemptId ? await ctx.db.get(ticket.currentAttemptId) : null
        const action =
            attempt?.grant?.action === "delete"
                ? "its channel was deleted"
                : ticket.transition
                  ? `it was ${ticket.transition === "close" ? "closed" : "reopened"}`
                  : "its channel was created"
        // Reconciliation can only inspect a known channel. Abandon frees the slot but does not delete a channel
        const next = ticket.channelId
            ? `!ticket reconcile ${ticket.ticketNo}`
            : `!ticket show ${ticket.ticketNo}. Check Fluxer for a leftover channel. ${
                  ticket.active
                      ? `The owner or an Administrator can free the slot with !ticket abandon ${ticket.ticketNo}`
                      : "The slot is already free"
              }`
        entries.push(
            work(
                "tickets",
                `Ticket #${ticket.ticketNo}: NeonFlux could not confirm whether ${action}`,
                next,
                attempt?.createdAt ?? ticket.createdAt,
            ),
        )
    }
    return entries
}

// Why the cleanup worker stopped in a channel, in plain words instead of the stage it records
const cleanupStops: Partial<Record<string, string>> = {
    authority: "NeonFlux could not confirm its permissions there",
    history: "NeonFlux could not read the channel's messages",
    malformed: "NeonFlux could not save the messages it read",
    target: "A message could not be deleted",
}
async function readCleanup(ctx: QueryCtx, serverId: string, now: number) {
    // A claimed deletion that failed or has no known result, for a week like other settled failures
    const targets = newest(
        (
            await Promise.all(
                (["failed", "uncertain"] as const).map((state) =>
                    ctx.db
                        .query("cleanupTargets")
                        .withIndex("by_recovery_unresolved", (q) =>
                            q
                                .eq("serverId", serverId)
                                .eq("state", state)
                                .eq("replayBlocked", true)
                                .gt("updatedAt", now - RECOVERY_SETTLED_MS),
                        )
                        .order("desc")
                        .take(RECOVERY_PER_SOURCE),
                ),
            )
        ).flat(),
        (target) => target.updatedAt,
    )
    const entries = targets.map((target) =>
        work(
            "cleanup",
            `Cleanup in ${channel(target.channelId)}: ${target.state === "failed" ? "A message could not be deleted" : "NeonFlux could not confirm whether a message was deleted"}`,
            `!cleanup status ${channel(target.channelId)} messages shows it. NeonFlux never repeats a deletion, so check the message yourself`,
            target.updatedAt,
        ),
    )
    // Only stopped policies have a reason, so a server with hundreds of cleanup channels reads just those
    const policies = await ctx.db
        .query("cleanupPolicies")
        .withIndex("by_blocked", (q) => q.eq("serverId", serverId).eq("enabled", true).gt("blockedReason", ""))
        .take(RECOVERY_PER_SOURCE)
    // NeonFlux turned these off, since Fluxer says their channel does not exist
    const gone = await ctx.db
        .query("cleanupPolicies")
        .withIndex("by_blocked", (q) => q.eq("serverId", serverId).eq("enabled", false).gt("blockedReason", ""))
        .take(RECOVERY_PER_SOURCE)
    // A blocked policy is current state and comes before the deletions, which are newest first
    return [
        ...gone.map((policy) =>
            work(
                "cleanup",
                `Cleanup in ${channel(policy.channelId)} is off: The channel is gone or NeonFlux may not see it`,
                `Remove it with !cleanup delete ${policy.channelId} confirm. If the channel still exists, give NeonFlux View channel there and turn cleanup on again`,
            ),
        ),
        ...policies.map((policy) =>
            work(
                "cleanup",
                `Cleanup in ${channel(policy.channelId)} stopped: ${cleanupStops[policy.blockedReason!] ?? "Something went wrong"}`,
                "Give NeonFlux View channel, Read message history and Manage messages in that channel. It checks again on its own",
            ),
        ),
        ...entries,
    ].slice(0, RECOVERY_PER_SOURCE)
}

/** Greetings read for each state, since members with closed direct messages are left out of them */
const GREETING_READS = 100
const greetingNames = { welcome: "Welcome greeting", dm: "DM greeting", goodbye: "Goodbye greeting" } as const
const greetingCommands = { welcome: "!welcome", dm: "!welcome dm", goodbye: "!goodbye" } as const
const greetingReasons: Record<NonNullable<Doc<"greetingDeliveries">["reason"]>, string> = {
    verification: "the member did not verify",
    eligibility: "the member could not get it",
    configuration: "the greeting settings changed",
    membership: "the member left or rejoined",
    lifetime: "it waited too long",
}
async function readGreetings(ctx: QueryCtx, serverId: string, now: number) {
    const rows = (
        await Promise.all(
            (["uncertain", "failed"] as const).map((state) =>
                ctx.db
                    .query("greetingDeliveries")
                    .withIndex("by_recovery", (q) => {
                        const range = q.eq("serverId", serverId).eq("state", state)
                        return state === "failed" ? range.gt("createdAt", now - RECOVERY_SETTLED_MS) : range
                    })
                    .order("desc")
                    .take(GREETING_READS),
            ),
        )
    )
        .flat()
        // A member with closed direct messages gets no greeting there, which staff can do nothing about
        .filter((row) => row.route !== "dm" || row.state !== "failed" || row.noDispatch)
    return newest(rows, (row) => row.createdAt).map((row) =>
        work(
            "greetings",
            `${greetingNames[row.route]} #${row.deliveryNo} for ${member(row.userId)}: ${
                row.state === "failed"
                    ? `Not sent${row.reason ? ` because ${greetingReasons[row.reason]}` : ""}`
                    : "NeonFlux could not confirm whether it was sent"
            }`,
            `${greetingCommands[row.route]} status ${row.deliveryNo}. NeonFlux never sends a greeting twice`,
            row.finishedAt ?? row.createdAt,
        ),
    )
}

async function readBlockedDeliveries(ctx: QueryCtx, serverId: string) {
    const permissions =
        "Give NeonFlux View channel, Send messages and Embed links in that channel. It tries again on its own"
    const schedules = await ctx.db
        .query("scheduleDeliveries")
        .withIndex("by_recovery", (q) => q.eq("serverId", serverId).eq("active", true).eq("state", "blocked"))
        .order("desc")
        .take(RECOVERY_PER_SOURCE)
    const milestones = await ctx.db
        .query("milestoneDeliveries")
        .withIndex("by_recovery", (q) => q.eq("serverId", serverId).eq("active", true).eq("state", "blocked"))
        .order("desc")
        .take(RECOVERY_PER_SOURCE)
    // Dates of the last week that ended without a post, because NeonFlux could not post in the channel all day
    const missed = (
        await ctx.db
            .query("scheduleDeliveries")
            .withIndex("by_recovery", (q) =>
                q
                    .eq("serverId", serverId)
                    .eq("active", false)
                    .eq("state", "skipped")
                    .gt("dueAt", Date.now() - RECOVERY_SETTLED_MS),
            )
            .order("desc")
            .take(5 * RECOVERY_PER_SOURCE)
    )
        .filter((row) => row.reason === "permission")
        .slice(0, RECOVERY_PER_SOURCE)
    // Schedule commands name the schedule, so each entry reads its schedule's row once by number
    const scheduleName = async (scheduleNo: number) =>
        (
            await ctx.db
                .query("schedules")
                .withIndex("by_number", (q) => q.eq("serverId", serverId).eq("scheduleNo", scheduleNo))
                .unique()
        )?.name ?? `#${scheduleNo}`
    return [
        ...(await Promise.all(
            schedules.map(async (row) =>
                work(
                    "schedules",
                    `Schedule ${await scheduleName(row.scheduleNo)}, date ${row.occurrenceNo} is waiting: NeonFlux cannot post in ${channel(row.channelId)}`,
                    permissions,
                    row.dueAt,
                ),
            ),
        )),
        ...(await Promise.all(
            missed.map(async (row) => {
                const name = await scheduleName(row.scheduleNo)
                return work(
                    "schedules",
                    `Schedule ${name}, date ${row.occurrenceNo} was not posted: NeonFlux could not post in ${channel(row.channelId)} that day`,
                    `Give NeonFlux View channel, Send messages and Embed links in that channel, or choose another with !publish schedule update ${name} destination #channel, so its next dates post`,
                    row.dueAt,
                )
            }),
        )),
        ...milestones.map((row) =>
            work(
                "milestones",
                `${row.kind === "birthday" ? "Birthday" : "Anniversary"} post for ${member(row.userId)} is waiting: NeonFlux cannot post in ${channel(row.channelId)}`,
                permissions,
                row.dueAt,
            ),
        ),
    ]
}

// Followed channels NeonFlux turned off, with the fix, and channels whose subscription at YouTube's hub keeps failing
async function readYoutube(ctx: QueryCtx, serverId: string) {
    const entries: Work[] = []
    for (const row of await youtubeSubscriptions(ctx, serverId)) {
        const source = await youtubeSource(ctx, row.youtubeChannelId),
            name = source?.title ?? row.youtubeChannelId,
            hubError = source?.lastError
        if (source?.missing) {
            entries.push(
                work(
                    "youtube",
                    `YouTube alerts for ${name} cannot arrive: YouTube knows no channel with this ID`,
                    `Check the ID, remove it with !youtube remove ${name}, then add the right one`,
                    row.createdAt,
                ),
            )
            continue
        }
        // YouTube commands take a followed channel's name, so the steps name it as entries do
        const again = `then turn the alerts back on with !youtube add ${name} #channel`
        if (row.problem === "channel")
            entries.push(
                work(
                    "youtube",
                    `YouTube alerts for ${name} are off: Their channel ${channel(row.channelId)} is gone, hidden from NeonFlux or cannot hold alerts`,
                    `If it still exists, give NeonFlux View channel there. Otherwise choose a text, announcement or forum channel, ${again}`,
                    row.updatedAt,
                ),
            )
        else if (row.problem === "permission")
            entries.push(
                work(
                    "youtube",
                    `YouTube alerts for ${name} are off: NeonFlux cannot post in ${channel(row.channelId)}`,
                    `Give NeonFlux View channel, Send messages and Embed links in that channel, ${again}`,
                    row.updatedAt,
                ),
            )
        else if (hubError)
            entries.push(
                work(
                    "youtube",
                    `YouTube alerts for ${name} may miss videos: ${hubError}`,
                    `NeonFlux asks YouTube again on its own, waiting longer after each failure. !youtube status ${name} shows the latest attempt`,
                ),
            )
    }
    return entries
}
// Followed channels NeonFlux turned off, with the fix, and streamers whose EventSub subscription or login lookup failed
async function readTwitch(ctx: QueryCtx, serverId: string) {
    const entries: Work[] = []
    for (const row of await twitchSubscriptions(ctx, serverId)) {
        const source = await twitchSource(ctx, row.twitchChannelId),
            name = source?.title ?? source?.login ?? row.twitchChannelId,
            hubError = source?.lastError
        // Twitch commands take a followed channel's name, so the steps name it as entries do
        const again = `then turn the alerts back on with !twitch add ${name} #channel`
        if (row.problem === "channel")
            entries.push(
                work(
                    "twitch",
                    `Twitch alerts for ${name} are off: Their channel ${channel(row.channelId)} is gone, hidden from NeonFlux or cannot hold alerts`,
                    `If it still exists, give NeonFlux View channel there. Otherwise choose a text, announcement or forum channel, ${again}`,
                    row.updatedAt,
                ),
            )
        else if (row.problem === "permission")
            entries.push(
                work(
                    "twitch",
                    `Twitch alerts for ${name} are off: NeonFlux cannot post in ${channel(row.channelId)}`,
                    `Give NeonFlux View channel, Send messages and Embed links in that channel, ${again}`,
                    row.updatedAt,
                ),
            )
        else if (hubError)
            entries.push(
                work(
                    "twitch",
                    `Twitch alerts for ${name} may miss streams: ${hubError}`,
                    source?.stopped
                        ? `Check the Twitch login or revocation reason, then remove and add a working streamer. !twitch status ${name} shows the problem`
                        : `NeonFlux asks Twitch again on its own, waiting longer after each failure. !twitch status ${name} shows the latest attempt`,
                ),
            )
    }
    return entries
}
// Boards NeonFlux stopped, with the fix, and removed posts whose delete has an unknown outcome
async function readBoardProblems(ctx: QueryCtx, serverId: string) {
    const entries: Work[] = []
    for (const row of await readBoards(ctx, serverId)) {
        const again = `then turn it back on with !board set ${row.name} channel ${channel(row.channelId)}`
        if (row.problem === "channel")
            entries.push(
                work(
                    "boards",
                    `Board ${row.name} is stopped: Its channel ${channel(row.channelId)} is gone or cannot hold posts`,
                    `Choose a text or announcement channel with !board set ${row.name} channel #channel`,
                    row.updatedAt,
                ),
            )
        else if (row.problem === "permission")
            entries.push(
                work(
                    "boards",
                    `Board ${row.name} is stopped: NeonFlux cannot post in ${channel(row.channelId)}`,
                    `Give NeonFlux View channel, Send messages and Embed links in that channel, ${again}`,
                    row.updatedAt,
                ),
            )
    }
    const stale = await ctx.db
        .query("boardEntries")
        .withIndex("by_server_due", (q) =>
            q
                .eq("serverId", serverId)
                .eq("state", "removing")
                .lte("nextCheckAt", Date.now() - 60000),
        )
        .take(10)
    for (const row of stale)
        entries.push(
            work(
                "boards",
                `A board post in ${channel(row.postChannelId ?? row.sourceChannelId)} may not have been removed: The delete's outcome is unknown`,
                "Delete the post by hand if it is still there. NeonFlux does not try again",
                row.nextCheckAt,
            ),
        )
    return entries
}
// Sticky messages that stopped, with the fix
async function readStickyProblems(ctx: QueryCtx, serverId: string) {
    return (await readStickies(ctx, serverId))
        .filter((row) => row.problem)
        .map((row) => {
            const again = `save it again, on the dashboard or with !sticky interval ${channel(row.channelId)} ${row.intervalSeconds}`
            return row.problem === "channel"
                ? work(
                      "sticky",
                      `The sticky message in ${channel(row.channelId)} stopped: The channel is gone or NeonFlux may not see it`,
                      `Remove it with !sticky remove ${row.channelId}. If the channel still exists, give NeonFlux View channel there, then ${again}`,
                      row.problemAt,
                  )
                : work(
                      "sticky",
                      `The sticky message in ${channel(row.channelId)} stopped: NeonFlux cannot post there`,
                      `Give NeonFlux View channel and Send messages in that channel, then ${again}`,
                      row.problemAt,
                  )
        })
}
// Counters NeonFlux turned off, with the fix
async function readCounterProblems(ctx: QueryCtx, serverId: string) {
    const entries: Work[] = []
    for (const row of await readCounters(ctx, serverId)) {
        const again = `then turn it back on with !counter set ${channel(row.channelId)} "${row.template}"`
        if (row.problem === "channel")
            entries.push(
                work(
                    "counters",
                    `A counter is off: Its channel ${channel(row.channelId)} is gone`,
                    `Remove it with !counter remove ${channel(row.channelId)} and add one for another channel`,
                    row.updatedAt,
                ),
            )
        else if (row.problem === "role")
            entries.push(
                work(
                    "counters",
                    `A counter is off: The role that ${channel(row.channelId)} counts was deleted`,
                    `Remove it with !counter remove ${channel(row.channelId)} or add it again with another role`,
                    row.updatedAt,
                ),
            )
        else if (row.problem === "permission")
            entries.push(
                work(
                    "counters",
                    `A counter is off: NeonFlux cannot rename ${channel(row.channelId)}`,
                    `Give NeonFlux View channel and Manage channels in that channel, ${again}`,
                    row.updatedAt,
                ),
            )
        else if (row.countProblem)
            entries.push(
                work(
                    "counters",
                    `A counter in ${channel(row.channelId)} cannot read its count, so the channel keeps its name`,
                    counterCountProblemText(row.countProblem),
                    row.updatedAt,
                ),
            )
    }
    return entries
}

// Giveaways with a problem. A card's post with an unknown outcome is already listed with the other posts
const GIVEAWAY_PROBLEMS = {
    channel: (no: number, where: string) =>
        [
            `Giveaway #${no} ended: Its channel ${where} is gone or cannot hold it`,
            "Start it again in another channel",
        ] as const,
    card: (no: number, where: string) =>
        [
            `Giveaway #${no} ended: Its card in ${where} was deleted`,
            `!giveaway show ${no} shows what was recorded`,
        ] as const,
    permission: (no: number, where: string) =>
        [
            `Giveaway #${no} cannot draw: NeonFlux cannot read its entries in ${where}`,
            "Give NeonFlux View channel and Read message history there. It tries again on its own",
        ] as const,
    role: (no: number, where: string) =>
        [
            `Giveaway #${no} in ${where} cannot draw: The role needed to win was deleted`,
            `!giveaway end ${no} draws without the role, and !giveaway cancel ${no} cancels it`,
        ] as const,
    "post-late": (no: number, where: string) =>
        [
            `Giveaway #${no} ended unposted: Its end passed before its card could go out in ${where}`,
            "Start it again once NeonFlux can post",
        ] as const,
    "post-failed": (no: number, where: string) =>
        [
            `Giveaway #${no} ended: Fluxer refused its card in ${where}`,
            "Fix NeonFlux's permissions there and start it again",
        ] as const,
    "result-failed": (no: number, where: string) =>
        [
            `The card of giveaway #${no} in ${where} could not be updated`,
            `!giveaway show ${no} names the outcome`,
        ] as const,
    "result-uncertain": (no: number, where: string) =>
        [
            `The update of giveaway #${no}'s card in ${where} is not confirmed`,
            `!giveaway show ${no} reads the card. NeonFlux never updates it twice`,
        ] as const,
    reaction: (no: number, where: string) =>
        [
            `NeonFlux could not add the entry emoji to giveaway #${no} in ${where}`,
            "Members can still add it, or give NeonFlux Add reactions there",
        ] as const,
}
async function readGiveawayProblems(ctx: QueryCtx, serverId: string) {
    const rows = await ctx.db
        .query("giveaways")
        .withIndex("by_problem", (q) => q.eq("serverId", serverId).gt("problemAt", 0))
        .filter((q) => q.and(q.neq(q.field("problem"), undefined), q.neq(q.field("problem"), "post-uncertain")))
        .order("desc")
        .take(RECOVERY_PER_SOURCE)
    const entries: Work[] = []
    for (const row of rows) {
        if (!row.problem || row.problem === "post-uncertain") continue
        const [what, fix] = GIVEAWAY_PROBLEMS[row.problem](row.giveawayNo, channel(row.channelId))
        entries.push(work("giveaways", what, fix, row.problemAt))
    }
    return entries
}

// Followed accounts NeonFlux turned off, with the fix, and accounts it cannot read, including a change in a service's answers
async function readFeeds(ctx: QueryCtx, serverId: string) {
    const entries: Work[] = []
    for (const row of await feedSubscriptions(ctx, serverId)) {
        const source = await feedSource(ctx, row.provider, row.accountId),
            service = feedProviderNames[row.provider],
            name = isGameStore(row.provider)
                ? row.accountId.slice(-2).toUpperCase()
                : (source?.handle ?? source?.name ?? row.accountId),
            posts = isGameStore(row.provider) ? `Free games of ${service} for ${name}` : `${service} posts of ${name}`
        const again = `then turn the posts back on with !feed add ${row.provider} ${name} #channel`
        if (row.problem === "channel")
            entries.push(
                work(
                    "feeds",
                    `${posts} are off: Their channel ${channel(row.channelId)} is gone, hidden from NeonFlux or cannot hold posts`,
                    `If it still exists, give NeonFlux View channel there. Otherwise choose a text or announcement channel, ${again}`,
                    row.updatedAt,
                ),
            )
        else if (row.problem === "permission")
            entries.push(
                work(
                    "feeds",
                    `${posts} are off: NeonFlux cannot post in ${channel(row.channelId)}`,
                    `Give NeonFlux View channel, Send messages and Embed links in that channel, ${again}`,
                    row.updatedAt,
                ),
            )
        else if (source?.lastError)
            entries.push(
                work(
                    "feeds",
                    `${posts} may be missed: ${source.lastError}`,
                    source.stopped
                        ? `Check the handle, then remove it and add the current one. !feed status ${name} shows the problem`
                        : `NeonFlux tries again on its own, waiting longer after each failure. !feed status ${name} shows the latest state`,
                ),
            )
    }
    return entries
}

// Channels a lockdown could not lock or restore, or whose write has an unknown outcome
async function readLockdownEntries(ctx: QueryCtx, serverId: string) {
    const lockdown = await readLockdown(ctx, serverId)
    if (!lockdown || lockdown.counts.uncertain + lockdown.counts.failed === 0) return []
    const entries: Work[] = []
    for (const state of ["uncertain", "failed"] as const)
        for (const row of await lockdownChannelsIn(ctx, serverId, state).take(RECOVERY_PER_SOURCE)) {
            const lock = row.phase === "lock",
                ended = lock ? "active" : "lifted"
            entries.push(
                work(
                    "lockdown",
                    state === "uncertain"
                        ? `NeonFlux could not confirm whether it ${lock ? "locked" : "restored"} ${channel(row.channelId)} in the lockdown`
                        : `The lockdown could not ${lock ? "lock" : "restore"} ${channel(row.channelId)}`,
                    state === "uncertain"
                        ? "!lockdown status reads the channel and settles it, and NeonFlux never repeats the change on its own"
                        : `Give NeonFlux Manage roles, then repeat !lockdown ${lock ? "on" : "off"} while the lockdown is ${ended}`,
                    lockdown.startedAt,
                ),
            )
        }
    return entries
}
// Jails whose edit has an unknown outcome, ends that could not run, and channels the jail role could not be denied. Any manager reads this
// inbox, so it names cases and not members
async function readJailEntries(ctx: QueryCtx, serverId: string, now: number) {
    const entries: Work[] = []
    const [jailUncertain, releaseUncertain, lateActive, settings] = await Promise.all([
        ctx.db
            .query("jailRecords")
            .withIndex("by_server_state", (q) => q.eq("serverId", serverId).eq("state", "jail-uncertain"))
            .take(RECOVERY_PER_SOURCE),
        ctx.db
            .query("jailRecords")
            .withIndex("by_server_state", (q) => q.eq("serverId", serverId).eq("state", "release-uncertain"))
            .take(RECOVERY_PER_SOURCE),
        ctx.db
            .query("jailRecords")
            .withIndex("by_server_state", (q) =>
                q
                    .eq("serverId", serverId)
                    .eq("state", "active")
                    .gt("releaseAt", 0)
                    .lt("releaseAt", now - JAIL_RELEASE_LATE_MS),
            )
            .take(RECOVERY_PER_SOURCE),
        readJailSettings(ctx, serverId),
    ])
    for (const row of [...jailUncertain, ...releaseUncertain]) {
        if (entries.length >= RECOVERY_PER_SOURCE) break
        entries.push(
            work(
                "jail",
                `NeonFlux could not confirm a ${row.state === "jail-uncertain" ? "jail" : "release"}`,
                `!mod recover ${row.state === "jail-uncertain" ? row.caseNo : (row.releaseCaseNo ?? row.caseNo)} reads the member and settles it, and NeonFlux never repeats the change on its own`,
                row.createdAt,
            ),
        )
    }
    for (const row of lateActive) {
        if (entries.length >= RECOVERY_PER_SOURCE) break
        entries.push(
            work(
                "jail",
                `The jail of case #${row.caseNo} ended, but NeonFlux could not release the member yet`,
                "Give NeonFlux Manage roles and move its role above the jail role. It tries again every 10 minutes",
                row.releaseAt!,
            ),
        )
    }
    const setup = settings?.setup
    for (const problem of setup?.problems.slice(0, RECOVERY_PER_SOURCE) ?? [])
        entries.push(
            work(
                "jail",
                problem.state === "uncertain"
                    ? `NeonFlux could not confirm the jail overwrite on ${channel(problem.channelId)}`
                    : `NeonFlux could not write the jail overwrite on ${channel(problem.channelId)}`,
                "Give NeonFlux Manage roles in that channel, then run !jail setup, which reads each channel first",
                setup!.updatedAt,
            ),
        )
    return entries
}
// How many members have their bot-only rights suspended, which only the server owner lifts. Any manager reads this inbox, so it names nobody
async function readRightsEntries(ctx: QueryCtx, serverId: string) {
    const rows = await ctx.db
        .query("rightsSuspensions")
        .withIndex("by_server_user", (q) => q.eq("serverId", serverId))
        .take(RIGHTS_SUSPENDED_COUNT_LIMIT)
    if (!rows.length) return []
    return [
        work(
            "rights",
            `${rows.length} ${rows.length === 1 ? "member's" : "members'"} bot-only rights are suspended, after a limit or anti-nuke`,
            "Staff see who with !mod rights status. Check what happened, then the server owner can run !mod rights clear @member",
            Math.max(...rows.map((row) => row.at)),
        ),
    ]
}
// Anti-nuke incidents whose native response has an unknown outcome or failed. A failed one means the account may still be acting
async function readAntiNukeEntries(ctx: QueryCtx, serverId: string, now: number) {
    const rows = [
        ...(await ctx.db
            .query("antiNukeIncidents")
            .withIndex("by_server_outcome", (q) => q.eq("serverId", serverId).eq("outcome", "uncertain"))
            .order("desc")
            .take(RECOVERY_PER_SOURCE)),
        ...(await ctx.db
            .query("antiNukeIncidents")
            .withIndex("by_server_outcome", (q) => q.eq("serverId", serverId).eq("outcome", "failed"))
            .order("desc")
            .take(RECOVERY_PER_SOURCE)),
    ].filter((row) => row.outcome === "uncertain" || row.createdAt > now - RECOVERY_SETTLED_MS)
    return rows.map((row) =>
        work(
            "antinuke",
            row.outcome === "uncertain"
                ? `Anti-nuke incident ${row.incidentNo}: NeonFlux could not confirm its response`
                : `Anti-nuke incident ${row.incidentNo}: NeonFlux could not stop the account`,
            `!antinuke incident ${row.incidentNo} reads the member and settles it. Check what they can still do`,
            row.createdAt,
        ),
    )
}

async function readCurrent(ctx: QueryCtx, serverId: string, now: number) {
    const entries: RecoveryEntry[] = (await readSetupSections(ctx, serverId))
        .filter((section) => section.state === "setup")
        .map((section) => ({ kind: "feature", feature: section.id }))
    const defcon = moderationConfig(await readModeration(ctx, serverId)).defcon
    if (defcon < 3)
        entries.push(
            work(
                "defcon",
                `DEFCON ${defcon} is active, so NeonFlux pauses automatic posts and other automation`,
                "!defcon status, then !defcon set 3 once the threat has passed",
            ),
        )
    // Metadata logs count their failed and unknown deliveries, security alerts among them, so the inbox reads one row
    const logs = await ctx.db
        .query("metadataLogSettings")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
    if (logs?.enabled) {
        const routed = new Set(
            [...logs.routes, ...logs.eventRoutes].flatMap((route) => (route.enabled && route.channelId) || []),
        )
        for (const blocked of logs.blockedChannels ?? [])
            if (blocked.reason === "permission" && routed.has(blocked.channelId))
                entries.push(
                    work(
                        "logs",
                        `Log posts for ${channel(blocked.channelId)} are waiting: NeonFlux cannot post there`,
                        "Give NeonFlux View channel, Send messages, Embed links and Read message history in that channel. It tries again within half an hour",
                        blocked.since,
                    ),
                )
    }
    if (logs && logs.failed + logs.uncertain > 0)
        entries.push(
            work(
                "logs",
                `Metadata logs: ${logs.failed} ${logs.failed === 1 ? "delivery" : "deliveries"} failed and ${logs.uncertain} ${logs.uncertain === 1 ? "has" : "have"} an unknown outcome. Security alerts are delivered the same way`,
                "!logs events list, then !logs delivery show <record> or !logs delivery reconcile <record>",
            ),
        )
    const helpDesk = await readHelpDesk(ctx, serverId)
    if (helpDesk?.warnedAt !== undefined && helpDesk.warnedAt > now - RECOVERY_SETTLED_MS)
        entries.push(
            work(
                "helpdesk",
                "The server neared Fluxer's limit of 1,000 active threads",
                "Close or archive old forum posts, or let NeonFlux apply each channel's auto-archive time with !helpdesk archive on",
                helpDesk.warnedAt,
            ),
        )
    const check = await ctx.db
        .query("dashboardSetupJobs")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
    if (check?.state === "done" && check.checkedAt !== undefined)
        entries.push(
            ...(check.problems as SetupProblem[]).map((problem) => ({
                kind: "setup" as const,
                at: check.checkedAt!,
                problem,
            })),
        )
    return entries
}

/** Every source's entries, current state first and then newest first. removalsBefore reads only the next page of stopped role removals */
export async function readRecoveryInbox(
    ctx: QueryCtx,
    serverId: string,
    removalsBefore?: number,
): Promise<RecoveryInbox> {
    const now = Date.now()
    const removals = await readRemovals(ctx, serverId, removalsBefore),
        next = removals.next !== undefined ? { nextRemovalsBefore: removals.next } : {}
    if (removalsBefore !== undefined) return { serverId, entries: removals.entries, truncated: false, ...next }
    // The first page of stopped role removals is always shown whole, so the next page starts right after what the inbox shows
    const groups = await Promise.all([
        readCurrent(ctx, serverId, now),
        readPublishing(ctx, serverId, now),
        readRoles(ctx, serverId),
        readTemporaryRoles(ctx, serverId, now),
        readTickets(ctx, serverId),
        readStoppedTickets(ctx, serverId),
        readCleanup(ctx, serverId, now),
        readGreetings(ctx, serverId, now),
        readBlockedDeliveries(ctx, serverId),
        readYoutube(ctx, serverId),
        readTwitch(ctx, serverId),
        readLockdownEntries(ctx, serverId),
        readAntiNukeEntries(ctx, serverId, now),
        readJailEntries(ctx, serverId, now),
        readRightsEntries(ctx, serverId),
        readFeeds(ctx, serverId),
        readCounterProblems(ctx, serverId),
        readGiveawayProblems(ctx, serverId),
        readBoardProblems(ctx, serverId),
        readStickyProblems(ctx, serverId),
    ])
    const entries = groups.flat()
    const at = (entry: RecoveryEntry) =>
        entry.kind === "feature" ? Number.MAX_SAFE_INTEGER : (entry.at ?? Number.MAX_SAFE_INTEGER)
    entries.sort((a, b) => at(b) - at(a))
    const room = RECOVERY_LIMIT - removals.entries.length,
        shown = [...entries.slice(0, room), ...removals.entries].sort((a, b) => at(b) - at(a))
    // Each group but the first lists only its newest entries
    const cut = groups
        .slice(1)
        .flatMap((group) =>
            group.length < RECOVERY_PER_SOURCE
                ? []
                : group.flatMap((entry) => (entry.kind === "work" ? [entry.source] : [])),
        )
    return {
        serverId,
        entries: shown,
        truncated: entries.length > room,
        ...next,
        ...(cut.length ? { cut: [...new Set(cut)] } : {}),
    }
}

/** What !recovery lists */
export const list = serviceQuery({
    args: { request: v.any() },
    handler: (ctx, { request }) => {
        const input = decode(RecoveryListRequest, request)
        return readRecoveryInbox(ctx, input.serverId, input.removalsBefore)
    },
})
export async function readRecoveryInboxForServer(
    ctx: QueryCtx,
    serverId: string,
    removalsBefore?: number,
): Promise<RecoveryInbox> {
    if (removalsBefore !== undefined && !Number.isFinite(removalsBefore)) fail(400, "Invalid removals cursor")
    return readRecoveryInbox(ctx, serverId, removalsBefore)
}

/** The dashboard's recovery inbox, for server managers */
export const inbox = query({
    args: { sessionToken: v.string(), serverId: v.string(), removalsBefore: v.optional(v.number()) },
    handler: async (ctx, { sessionToken, serverId, removalsBefore }): Promise<RecoveryInbox> => {
        await dashboardSession(ctx, sessionToken, serverId)
        return readRecoveryInboxForServer(ctx, serverId, removalsBefore)
    },
})
