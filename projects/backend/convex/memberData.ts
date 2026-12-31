import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import type { Doc, TableNames } from "./_generated/dataModel.js"
import { internal } from "./_generated/api.js"
import { Schema } from "effect"
import {
    MEMBER_DATA_EXPORT_RECORDS,
    MemberDataCursor,
    MemberDataServerCursor,
    type MemberDataDeletePage,
    type MemberDataExportPage,
    type MemberDataList,
    type MemberDataServerPage,
} from "@neonflux/contracts/member-data"
import { recordAudit } from "./auditLog.ts"
import { eventCount, wakePromotion } from "./eventsStore.ts"
import { levelingCount, rankProfile } from "./levelingStore.ts"
import { milestoneCount, removeMilestoneEnrollment } from "./milestonesStore.ts"
import { forgetSuggestion } from "./suggestionsCleanup.ts"
import { terminalSuggestion } from "./suggestionsDomain.ts"
import { dirtySuggestion, suggestionCount } from "./suggestionsStore.ts"
import { removeShowcase } from "./showcases.ts"
import { queueBoardRemoval } from "./boardsStore.ts"
import { ringWork } from "./workSignal.ts"
import { removeMetadataAuthor, removeMetadataRecord } from "./metadataLogsStore.ts"
import { cancelMemberRequests } from "./memberContent.ts"
import { PROFILE_FAMILY } from "./profilesDomain.ts"
import { removeReminder } from "./remindersStore.ts"
import { releaseGiveawayPost } from "./giveawaysStore.ts"
import { forgetRoleOwner } from "./rolesStore.ts"
import { decode } from "./validation.ts"

// Member data rights. Every table that stores data about a member under their user ID is listed here with an index
// that starts with that ID, so a member can view, export and delete it across servers in bounded reads. A table either
// names the rule that keeps it or deletes a row, and a deletion may keep a row that is still in use and say why.
// docs/BACKEND.md lists the decision for each table

type Row = { _id: string; _creationTime: number; serverId: string } & Record<string, unknown>
// A deletion returns how many rows it removed, or why the row stays
type Removal = (ctx: MutationCtx, row: Row) => Promise<number | string>
type Entry = {
    table: TableNames
    field: string
    feature: string
    view: (row: Row) => Record<string, unknown>
    keep?: string
    /** Deletes a kept row all the same for someone who is not in the server any more */
    removeOnceGone?: Removal
    remove?: Removal
}
function entry<T extends TableNames>(
    table: T,
    field: string,
    feature: string,
    view: (row: Doc<T>) => Record<string, unknown>,
    rule:
        | { keep: string; removeOnceGone?: (ctx: MutationCtx, row: Doc<T>) => Promise<number | string> }
        | { remove: (ctx: MutationCtx, row: Doc<T>) => Promise<number | string> },
): Entry {
    return {
        table,
        field,
        feature,
        view: view as unknown as Entry["view"],
        ...("keep" in rule
            ? {
                  keep: rule.keep,
                  ...(rule.removeOnceGone ? { removeOnceGone: rule.removeOnceGone as unknown as Removal } : {}),
              }
            : { remove: rule.remove as unknown as Removal }),
    }
}
const deleteRow = {
    remove: async (ctx: MutationCtx, row: { _id: string }) => {
        await ctx.db.delete(row._id as never)
        return 1
    },
}

const CASES =
    "Moderation cases protect the server. They are kept for the period the server chose, or until erased, and the server owner can erase a case's text"
const IN_PROGRESS = "Still being sent. Delete again once it finishes"
export const MEMBER_DATA: readonly Entry[] = [
    entry("afkStatuses", "userId", "AFK status", (row) => ({ reason: row.reason, since: row.since }), deleteRow),
    entry(
        "responseCooldowns",
        "userId",
        "Custom command cooldowns",
        (row) => ({ nextEligibleAt: row.nextEligibleAt }),
        deleteRow,
    ),
    entry(
        "levelingProfiles",
        "userId",
        "Leveling XP",
        (row) => ({
            xp: row.xp,
            scoreEpoch: row.scoreEpoch,
            joinedAt: row.joinedAt,
            lastAwardAt: row.lastAwardAt,
            voiceAt: row.voiceAt,
            voiceXp: row.voiceXp,
            correctedAt: row.correctedAt,
            resetAt: row.resetAt,
        }),
        {
            remove: async (ctx, row) => {
                // The profile leaves its level's rank count and the server's profile and reward counts
                await rankProfile(ctx, row, 0, row.scoreEpoch)
                await levelingCount(ctx, row.serverId, "profiles", -1)
                if (row.rewardDueAt !== undefined) await levelingCount(ctx, row.serverId, "dirty", -1)
                await ctx.db.delete(row._id)
                return 1
            },
        },
    ),
    entry(
        "levelingAwardReceipts",
        "userId",
        "Messages counted for XP",
        (row) => ({ messageId: row.messageId, createdAt: row.createdAt }),
        deleteRow,
    ),
    entry(
        "levelingAudits",
        "userId",
        "Leveling corrections",
        (row) => ({
            auditNo: row.auditNo,
            type: row.type,
            beforeXp: row.beforeXp,
            afterXp: row.afterXp,
            reason: row.reason,
            createdAt: row.createdAt,
        }),
        deleteRow,
    ),
    entry(
        "greetingMembers",
        "userId",
        "Greeting membership record",
        (row) => ({ userName: row.userName, joinedAt: row.joinedAt, present: row.present, observedAt: row.observedAt }),
        deleteRow,
    ),
    entry(
        "greetingDeliveries",
        "userId",
        "Greetings",
        (row) => ({
            deliveryNo: row.deliveryNo,
            route: row.route,
            state: row.state,
            createdAt: row.createdAt,
            finishedAt: row.finishedAt,
        }),
        { remove: async (ctx, row) => (row.active ? IN_PROGRESS : deleteRow.remove(ctx, row)) },
    ),
    entry(
        "roleAcknowledgments",
        "userId",
        "Rules acknowledgment",
        (row) => ({
            panelName: row.panelName,
            rulesRevision: row.rulesRevision,
            acknowledgedAt: row.acknowledgedAt,
            advancedVerified: row.advancedVerified,
        }),
        deleteRow,
    ),
    entry(
        "rolePickerSnapshots",
        "userId",
        "Role picker role check",
        (row) => ({ roleIds: row.roleIds, observedAt: row.observedAt }),
        deleteRow,
    ),
    entry(
        "milestoneEnrollments",
        "userId",
        "Birthday and anniversary enrollment",
        (row) => ({
            kind: row.kind,
            monthDay: row.monthDay,
            joinedAt: row.joinedAt,
            channelId: row.channelId,
            consentedAt: row.consentedAt,
            ...(row.kind === "birthday" ? { showOnProfile: row.showOnProfile ?? false } : {}),
        }),
        {
            remove: async (ctx, row) => {
                await removeMilestoneEnrollment(ctx, row)
                return 1
            },
        },
    ),
    entry(
        "milestoneMembers",
        "userId",
        "Birthday and anniversary command history",
        (row) => ({ acceptedCreatedAt: row.acceptedCreatedAt }),
        deleteRow,
    ),
    entry(
        "milestoneDeliveries",
        "userId",
        "Birthday and anniversary posts",
        (row) => ({
            kind: row.kind,
            state: row.state,
            dueAt: row.dueAt,
            celebrationYear: row.celebrationYear,
            completedYears: row.completedYears,
        }),
        {
            keep: "Each post is tied to a message NeonFlux sent in the server. Its record is removed 30 days after posting",
        },
    ),
    entry(
        "milestoneReceipts",
        "actorId",
        "Birthday and anniversary commands",
        (row) => ({ messageId: row.messageId, channelId: row.channelId, createdAt: row.createdAt }),
        {
            remove: async (ctx, row) => {
                // A receipt still counted toward the day's commands leaves that count
                if (row.receiptExpiresAt !== undefined)
                    await milestoneCount(
                        ctx,
                        row.serverId,
                        row.category === "staff" ? "staffReceipts" : "memberReceipts",
                        -1,
                    )
                await ctx.db.delete(row._id)
                return 1
            },
        },
    ),
    entry(
        "milestoneConsumed",
        "userId",
        "Celebrated years",
        (row) => ({ kind: row.kind, year: row.year, createdAt: row.createdAt }),
        { keep: "Prevents a second celebration in the same year. Kept for 400 days" },
    ),
    entry(
        "ticketIntakes",
        "requesterId",
        "Ticket drafts",
        (row) => ({
            intakeNo: row.intakeNo,
            state: row.state,
            category: row.category.name,
            answers: row.answers,
            createdAt: row.createdAt,
        }),
        deleteRow,
    ),
    entry(
        "tickets",
        "requesterId",
        "Tickets",
        (row) => ({
            ticketNo: row.ticketNo,
            state: row.state,
            category: row.category.name,
            answers: row.erased ? [] : row.answers,
            createdAt: row.createdAt,
            closedAt: row.closedAt,
        }),
        {
            keep: "A ticket is a support record shared with staff. Private content of a closed ticket expires after the server's ticket retention, 30 days by default, and staff can erase it sooner",
        },
    ),
    entry(
        "eventRsvps",
        "userId",
        "Event RSVPs",
        (row) => ({
            eventNo: row.eventNo,
            occurrenceNo: row.occurrenceNo,
            choice: row.choice,
            allocation: row.allocation,
            createdAt: row.createdAt,
        }),
        {
            remove: async (ctx, row) => {
                // A seat or waitlist place is released like a departed member's, so the next member on the waitlist can move up
                const occurrence = await ctx.db
                    .query("eventOccurrences")
                    .withIndex("by_number", (q) =>
                        q.eq("serverId", row.serverId).eq("eventNo", row.eventNo).eq("occurrenceNo", row.occurrenceNo),
                    )
                    .unique()
                if (occurrence) {
                    const rsvps = Math.max(0, occurrence.rsvps - 1)
                    if (row.allocation !== "none")
                        await wakePromotion(ctx, occurrence, {
                            going: occurrence.going - (row.allocation === "seat" ? 1 : 0),
                            waitlisted: occurrence.waitlisted - (row.allocation === "waitlist" ? 1 : 0),
                            rsvps,
                        })
                    else await ctx.db.patch(occurrence._id, { rsvps })
                }
                await ctx.db.delete(row._id)
                await eventCount(ctx, row.serverId, "rsvps", -1)
                return 1
            },
        },
    ),
    entry(
        "suggestionVotes",
        "userId",
        "Suggestion votes",
        (row) => ({
            suggestionNo: row.suggestionNo,
            choice: row.choice,
            acceptedCreatedAt: row.acceptedCreatedAt,
            ...(row.via ? { via: row.via } : {}),
        }),
        {
            remove: async (ctx, row) => {
                const suggestion = await ctx.db
                    .query("suggestions")
                    .withIndex("by_number", (q) => q.eq("serverId", row.serverId).eq("suggestionNo", row.suggestionNo))
                    .unique()
                if (suggestion && !suggestion.forgetting) {
                    await ctx.db.patch(suggestion._id, {
                        up: suggestion.up - (row.choice === "up" ? 1 : 0),
                        down: suggestion.down - (row.choice === "down" ? 1 : 0),
                        voters: suggestion.voters - 1,
                    })
                    await dirtySuggestion(ctx, suggestion)
                }
                await ctx.db.delete(row._id)
                await suggestionCount(ctx, row.serverId, "voters", -1)
                return 1
            },
        },
    ),
    entry(
        "suggestions",
        "authorId",
        "Suggestions",
        (row) => ({ suggestionNo: row.suggestionNo, state: row.state, text: row.text, createdAt: row.createdAt }),
        {
            remove: async (ctx, row) => {
                // A suggestion already being forgotten is on its way out
                if (row.forgetting) return 0
                if (!terminalSuggestion(row.state))
                    return "Open suggestions stay while staff review them. Withdraw one with !suggest withdraw, then delete again"
                if (
                    await ctx.db
                        .query("publishingAttempts")
                        .withIndex("by_suggestion_unresolved", (q) =>
                            q
                                .eq("serverId", row.serverId)
                                .eq("consumer.suggestionNo", row.suggestionNo)
                                .eq("unresolved", true),
                        )
                        .first()
                )
                    return IN_PROGRESS
                // Forgetting hides the suggestion at once. Retention finishes what one batch leaves, such as many votes
                await ctx.db.patch(row._id, { cleanupAt: Date.now() })
                return Math.max(1, (await forgetSuggestion(ctx, row)).removed)
            },
        },
    ),
    entry(
        "moderationCases",
        "targetId",
        "Moderation cases",
        (row) => ({
            caseNo: row.caseNo,
            action: row.action,
            reason: row.erased ? undefined : row.reason,
            createdAt: row.createdAt,
        }),
        { keep: CASES },
    ),
    // The roles a jailed member gets back. The row ends with the unjail, and the jail's own case keeps the history
    entry(
        "jailRecords",
        "userId",
        "Jail",
        (row) => ({
            caseNo: row.caseNo,
            state: row.state,
            roleIds: row.roleIds,
            createdAt: row.createdAt,
            releaseAt: row.releaseAt,
        }),
        { keep: CASES },
    ),
    // Staff changes to the reason of a case about the member. Erasing the case deletes them
    entry(
        "moderationCorrections",
        "targetId",
        "Case corrections",
        (row) => ({
            caseNo: row.caseNo,
            type: row.type,
            previousReason: row.previousReason,
            reason: row.reason,
            createdAt: row.createdAt,
        }),
        { keep: CASES },
    ),
    entry(
        "moderationAppeals",
        "userId",
        "Appeals",
        (row) => ({
            appealNo: row.appealNo,
            caseNo: row.caseNo,
            status: row.status,
            text: row.erased ? undefined : row.text,
            createdAt: row.createdAt,
            decidedAt: row.decidedAt,
        }),
        { keep: CASES },
    ),
    entry(
        "voiceRooms",
        "ownerId",
        "Temporary voice room",
        (row) => ({ channelId: row.channelId, createdAt: row.createdAt, name: row.view?.name }),
        { keep: "Kept while your room exists, and removed when its channel is deleted" },
    ),
    entry(
        "lfgGroups",
        "hostId",
        "Groups you host",
        (row) => ({
            groupNo: row.groupNo,
            activity: row.activity,
            size: row.size,
            note: row.note,
            startsAt: row.startsAt,
            expiresAt: row.expiresAt,
            createdAt: row.createdAt,
        }),
        {
            keep: "Kept while the group is open and deleted when it starts, is cancelled or expires. Cancel it with !lfg cancel",
        },
    ),
    // Leaving needs no other change. The group's card shows the new member list at its next update
    entry(
        "lfgMembers",
        "userId",
        "Groups you joined",
        (row) => ({ groupNo: row.groupNo, joinedAt: row.joinedAt }),
        deleteRow,
    ),
    entry(
        "roleOwnership",
        "userId",
        "Roles NeonFlux gave you",
        (row) => ({ roleId: row.roleId, status: row.status, owned: row.owned, updatedAt: row.updatedAt }),
        {
            keep: "NeonFlux removes only roles it can prove it gave, so this stays while you are in the server. It is deleted 30 days after you leave, or right away when you ask after leaving",
            removeOnceGone: async (ctx, row) => ((await forgetRoleOwner(ctx, row, Date.now())) ? 1 : IN_PROGRESS),
        },
    ),
    entry(
        "autoroleWaits",
        "userId",
        "Waiting for roles on joining",
        (row) => ({ joinedAt: row.joinedAt, createdAt: row.createdAt }),
        deleteRow,
    ),
    entry(
        "verificationWaits",
        "userId",
        "Time left to verify",
        (row) => ({ joinedAt: row.joinedAt, kickAt: row.kickAt }),
        {
            keep: "NeonFlux needs it to know until when you can verify in this server. It is deleted once that time is up",
            removeOnceGone: async (ctx, row) => {
                await ctx.db.delete(row._id)
                return 1
            },
        },
    ),
    entry(
        "onboardingCompletions",
        "userId",
        "Newcomer checklist completion",
        (row) => ({ joinedAt: row.joinedAt, completedAt: row.completedAt }),
        deleteRow,
    ),
    entry(
        "showcases",
        "authorId",
        "Showcases",
        (row) => ({
            showcaseNo: row.showcaseNo,
            title: row.title,
            text: row.text,
            links: row.links,
            channelId: row.channelId,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
        }),
        {
            remove: async (ctx, row) => {
                // The message stays in the channel, as with other messages NeonFlux sent. Deleting a showcase on the website removes its message too
                const attempt = await ctx.db.get(row.attemptId)
                if (attempt?.outcome === "pending" || attempt?.unresolved) return IN_PROGRESS
                await removeShowcase(ctx, row)
                // The post's settled publishing attempts hold the showcase's text, so they go now instead of at the
                // end of publishing retention
                const attempts = await ctx.db
                    .query("publishingAttempts")
                    .withIndex("by_server_post", (q) => q.eq("serverId", row.serverId).eq("postNo", row.postNo))
                    .take(256)
                for (const settled of attempts)
                    if (settled.outcome !== "pending" && !settled.unresolved) await ctx.db.delete(settled._id)
                return 1
            },
        },
    ),
    entry(
        "boardEntries",
        "authorId",
        "Board posts of your messages",
        (row) => ({
            sourceChannelId: row.sourceChannelId,
            sourceMessageId: row.sourceMessageId,
            postChannelId: row.postChannelId,
            postMessageId: row.postMessageId,
            count: row.count,
            createdAt: row.createdAt,
            postedAt: row.postedAt,
        }),
        {
            remove: async (ctx, row) => {
                // The post is queued for removal, and the record keeps only where it is until then. An unknown outcome is settled by staff first
                if (!(await queueBoardRemoval(ctx, row, Date.now()))) return IN_PROGRESS
                await ringWork(ctx)
                return 1
            },
        },
    ),
    entry(
        "metadataLogRecords",
        "authorId",
        "Message and member logs",
        (row) => ({
            recordNo: row.recordNo,
            type: row.event.type,
            channelId: row.event.channelId,
            observedAt: row.event.observedAt,
            text: row.event.details?.text,
            before: row.event.details?.before,
            attachments: row.event.details?.attachments?.map((attachment) => attachment.name),
            // A member update's changed nickname, roles or timeout, and an audit entry's action and reason
            changes: row.event.details?.changes,
            auditAction: row.event.auditAction,
            reason: row.event.details?.reason,
        }),
        {
            remove: async (ctx, row) => {
                // The log post already in the staff channel stays, as with other messages NeonFlux sent
                if (row.delivery?.state === "reserved") return IN_PROGRESS
                await removeMetadataRecord(ctx, row)
                return 1
            },
        },
    ),
    // A bulk deletion record names each author with a count, so a deletion removes only this member from it
    entry(
        "metadataLogAuthors",
        "userId",
        "Bulk deletion logs",
        (row) => ({ recordNo: row.recordNo, type: "message-bulk-delete", messages: row.count }),
        { remove: async (ctx, row) => ((await removeMetadataAuthor(ctx, row)) ? 1 : IN_PROGRESS) },
    ),
    entry(
        "profiles",
        "userId",
        "Profile",
        (row) => ({ bio: row.bio, links: row.links, color: row.color, updatedAt: row.updatedAt }),
        deleteRow,
    ),
    entry(
        "reportEntries",
        "reporterId",
        "Reports you sent",
        (row) => ({ reportNo: row.reportNo, reason: row.reason, createdAt: row.createdAt }),
        // The card already in the staff channel stays, as with other messages NeonFlux sent
        deleteRow,
    ),
    // Who sent a report stays out, since the author could turn on them
    entry(
        "messageReports",
        "authorId",
        "Your messages that were reported",
        (row) => ({ reportNo: row.reportNo, text: row.content, count: row.count, createdAt: row.createdAt }),
        {
            keep: "A report protects the members who sent it. It is deleted 30 days after its last report",
        },
    ),
    entry("reportBlocks", "userId", "Blocked from reporting messages", (row) => ({ createdAt: row.createdAt }), {
        keep: "Stops reports that staff found false. It stays until staff lift it",
    }),
    entry(
        "reminders",
        "userId",
        "Reminders",
        (row) => ({
            reminderNo: row.reminderNo,
            text: row.text,
            channelId: row.channelId,
            dueAt: row.dueAt,
            state: row.state,
            createdAt: row.createdAt,
        }),
        {
            remove: async (ctx, row) => {
                await removeReminder(ctx, row)
                return 1
            },
        },
    ),
    entry(
        "giveawayWinners",
        "userId",
        "Giveaways you won",
        (row) => ({ giveawayNo: row.giveawayNo, drawNo: row.drawNo, dm: row.dm, createdAt: row.createdAt }),
        // Only the member's ID leaves the giveaway, which keeps its other winners. The card already in the channel stays, as with other messages NeonFlux sent
        deleteRow,
    ),
    entry(
        "giveaways",
        "hostId",
        "Giveaways you host",
        (row) => ({
            giveawayNo: row.giveawayNo,
            prize: row.prize,
            state: row.state,
            endsAt: row.endsAt,
            createdAt: row.createdAt,
        }),
        {
            remove: async (ctx, row) => {
                if (row.phase !== "done")
                    return "A running giveaway keeps its host until it ends. Delete again after that"
                // The card's tracked post names the host, so it goes too, unless its outcome is still unknown
                if (row.postNo !== undefined && !(await releaseGiveawayPost(ctx, row.serverId, row.postNo)))
                    return IN_PROGRESS
                await ctx.db.patch(row._id, { hostId: undefined, postNo: undefined, attemptId: undefined })
                return 1
            },
        },
    ),
    entry(
        "temporaryRoleGrants",
        "userId",
        "Temporary roles",
        (row) => ({ roleId: row.roleId, endsAt: row.endsAt, createdAt: row.createdAt }),
        {
            keep: "Kept until the role's time ends, so NeonFlux can remove the role or give it back if you rejoin, then deleted",
        },
    ),
]

// Tables with a member, staff or actor ID that member data rights leave out, and why. A test fails for a table with a
// top-level member or actor ID field that is in neither list
const SECURITY = "A security record. It keeps its own expiry, and showing it could defeat its purpose"
const ROLE_LEDGER = "Part of the role ledger kept with Roles NeonFlux gave you"
const STAFF = "Names the staff member who runs a server task, not data about them as a member"
const WATCHLIST =
    "A security record staff keep until they remove it, which expires after 365 days. Showing it could defeat its purpose"
const STAFF_SETTING =
    "A server setting staff chose that names members or who last changed it, such as who may use a feature or the roles reserved for a member. It stays until staff change it"
const RECEIPT =
    "A short-lived command receipt that stops a redelivered command from running twice. It expires after a day"
const DASHBOARD_JOB =
    "A short-lived website request record kept for a day. Pending profile saves are also removed on deletion"
const TICKET_PART = "Part of a ticket, kept with it"
const CLEANUP =
    "A message cleanup setting or task staff run. It names message authors only to skip their messages or to track a deletion. Settled tasks expire after 30 days, and a setting stays until staff change it"
export const MEMBER_DATA_EXEMPT: Partial<Record<TableNames, string>> = {
    automodWindows: SECURITY,
    securityWatchlist: WATCHLIST,
    securityRecoveries: SECURITY,
    verificationLinks: SECURITY,
    roleAttempts: ROLE_LEDGER,
    roleReferences: ROLE_LEDGER,
    roleDepartures:
        "Only when you left a server, kept 30 days so NeonFlux knows when to delete the roles it gave you there",
    ticketEntries: TICKET_PART,
    ticketTranscriptPages: TICKET_PART,
    ticketAttempts: TICKET_PART,
    ticketTranscripts: TICKET_PART,
    memberAccessLists: STAFF_SETTING,
    roleSettings: STAFF_SETTING,
    generalSettings: STAFF_SETTING,
    dashboardMcpTokens: STAFF,
    dashboardMcpReadJobs: DASHBOARD_JOB,
    dashboardCatalogJobs: STAFF,
    dashboardMemberJobs:
        "The last member someone looked for on the website and the names found, kept for a few minutes",
    dashboardVerifyJobs:
        "The members someone listed on the verification page and whom they marked as verified there, kept for a few minutes",
    serverStaff: STAFF_SETTING,
    analyticsSettings: STAFF_SETTING,
    stickyMessages: STAFF_SETTING,
    sidebarLinks: STAFF_SETTING,
    helpDeskSettings: STAFF_SETTING,
    helpDeskAnswers: STAFF_SETTING,
    youtubeSubscriptions: STAFF_SETTING,
    twitchSubscriptions: STAFF_SETTING,
    milestoneRoutes: STAFF_SETTING,
    schedules: STAFF_SETTING,
    counters: STAFF_SETTING,
    boards: STAFF_SETTING,
    feedSubscriptions: STAFF_SETTING,
    levelingSettings: "Server leveling settings and internal reward sweep cursors cleared once a sweep finishes",
    auditLogEntries: "Server audit log entries kept for 180 days so staff can review settings changes and data actions",
    dashboardSessions:
        "A website sign-in, not server data. It ends at sign-out, after 30 days without use and at most 90 days after sign-in",
    dashboardSessionSecrets:
        "Encrypted Fluxer OAuth token, verification throttle and the state of a running visual check for a website sign-in, removed with its dashboard session",
    dashboardPrivateAccessJobs:
        "A website check of the member's own access to private cases. It is deleted within three minutes",
    editingPresence:
        "Ephemeral active dashboard editor presence rows expire within 60 seconds and are cleared on navigation or sign-out",
    dashboardConfigurationJobs: DASHBOARD_JOB,
    dashboardMessageJobs: DASHBOARD_JOB,
    dashboardRoleJobs: DASHBOARD_JOB,
    dashboardMetadataJobs: DASHBOARD_JOB,
    metadataLogReceipts: RECEIPT,
    metadataLogCoreFences: STAFF,
    cleanupReceipts: RECEIPT,
    suggestionReceipts: RECEIPT,
    scheduleReceipts: RECEIPT,
    eventReceipts: RECEIPT,
    levelingManagementReceipts: RECEIPT,
    ticketReceipts: RECEIPT,
    publishingAttempts:
        "Server message delivery history kept for 180 days. Settled showcase attempts are removed with their showcase",
    backupPlans: STAFF,
    backupPreviewJobs: STAFF,
    cleanupPolicies: CLEANUP,
    cleanupSweeps: STAFF,
    cleanupTargets: CLEANUP,
    dashboardStructureJobs: STAFF,
    // Its invite list names each invite's creator as Fluxer shows it to staff, expires after 24 hours, and the next refresh replaces it
    alertSettings:
        "Server security settings and the cached invite list staff last read from Fluxer, which expires after 24 hours",
    alertActions: SECURITY,
    // Names the staff member who started or lifted it. A server keeps only its latest lockdown
    lockdowns: STAFF,
    lockdownChannels:
        "Holds channel overwrites and no member, except when a member overwrite of NeonFlux itself is stored",
    lockdownSettings: STAFF,
    // Names the account the incident stopped. A server keeps its newest 200 incidents
    antiNukeIncidents: SECURITY,
    antiNukeSettings: STAFF_SETTING,
    jailSettings: STAFF_SETTING,
    rightsSettings: STAFF_SETTING,
    // Each counts what a staff member did through NeonFlux to limit it, and a usage row ends within a day
    rightsUsage: SECURITY,
    rightsSuspensions: SECURITY,
    memberDataDeletions:
        "Records only that you deleted your data in a server and when, so restoring a backup made before cannot bring it back. Kept while NeonFlux keeps the server's data, since a backup can be restored at any time",
}

/** Whether the member deleted their data in the server at or after a time, such as when a backup read the database */
export async function memberDataDeletedSince(
    ctx: QueryCtx | MutationCtx,
    serverId: string,
    userId: string,
    since: number,
) {
    const row = await ctx.db
        .query("memberDataDeletions")
        .withIndex("by_member", (q) => q.eq("serverId", serverId).eq("userId", userId))
        .unique()
    return row !== null && row.deletedAt >= since
}

type Range = { eq(field: string, value: unknown): Range; gt(field: string, value: unknown): Range }
const memberRows = (ctx: QueryCtx | MutationCtx, item: Entry, range: (q: Range) => Range) =>
    (
        ctx.db.query(item.table) as unknown as {
            withIndex(index: "by_member_data", range: (q: Range) => Range): { take(count: number): Promise<Row[]> }
        }
    ).withIndex("by_member_data", range)
const serverRows = (
    ctx: QueryCtx | MutationCtx,
    item: Entry,
    userId: string,
    serverId: string,
    after: number,
    count: number,
) =>
    memberRows(ctx, item, (q) => q.eq(item.field, userId).eq("serverId", serverId).gt("_creationTime", after)).take(
        count,
    )

// A cursor names one of the tables above, or is null at the start
const cursorIn = Schema.NullOr(MemberDataCursor.check(Schema.makeFilter((cursor) => cursor.table < MEMBER_DATA.length)))
const serverCursorIn = Schema.NullOr(
    MemberDataServerCursor.check(Schema.makeFilter((cursor) => cursor.table < MEMBER_DATA.length)),
)
export const memberDataCursor = (value: MemberDataCursor | null): MemberDataCursor | null =>
    decode(cursorIn, value, "Invalid member data cursor")

const LIST_LIMIT = 50
/** What is stored about a member, per server and feature, or in one server. Each table reads at most 51 rows */
export async function memberDataList(
    ctx: QueryCtx,
    userId: string,
    serverId?: string,
    left = false,
): Promise<MemberDataList> {
    const servers = new Map<string, MemberDataList["servers"][number]["features"]>()
    let complete = true
    for (const item of MEMBER_DATA) {
        const found = await (serverId === undefined
            ? memberRows(ctx, item, (q) => q.eq(item.field, userId)).take(LIST_LIMIT + 1)
            : serverRows(ctx, item, userId, serverId, 0, LIST_LIMIT + 1))
        if (found.length > LIST_LIMIT) complete = false
        const counts = new Map<string, number>()
        for (const row of found.slice(0, LIST_LIMIT)) counts.set(row.serverId, (counts.get(row.serverId) ?? 0) + 1)
        for (const [serverId, count] of counts)
            servers.set(serverId, [
                ...(servers.get(serverId) ?? []),
                { feature: item.feature, count, kept: left && item.removeOnceGone ? null : (item.keep ?? null) },
            ])
    }
    return {
        servers: [...servers]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([serverId, features]) => ({ serverId, features })),
        complete,
    }
}

export const memberDataServerCursor = (value: MemberDataServerCursor | null): MemberDataServerCursor | null =>
    decode(serverCursorIn, value, "Invalid member data cursor")
const SERVER_READS = 200
/** The servers that hold a member's data. Each read finds the next server of one table, and a call makes at most 200 reads. cursor continues */
export async function memberDataServers(
    ctx: QueryCtx,
    userId: string,
    cursor: MemberDataServerCursor | null,
    scopedServerId?: string,
): Promise<MemberDataServerPage> {
    if (scopedServerId !== undefined) {
        for (let table = cursor?.table ?? 0; table < MEMBER_DATA.length; table++) {
            if (table === cursor?.table && cursor.after !== null && scopedServerId <= cursor.after) continue
            const [row] = await serverRows(ctx, MEMBER_DATA[table]!, userId, scopedServerId, 0, 1)
            if (row) return { serverIds: [scopedServerId], cursor: null }
        }
        return { serverIds: [], cursor: null }
    }
    const serverIds = new Set<string>()
    let reads = 0
    const page = (next: MemberDataServerCursor | null) => ({
        serverIds: [...serverIds].sort((a, b) => a.localeCompare(b)),
        cursor: next,
    })
    for (
        let table = cursor?.table ?? 0, after = cursor?.after ?? null;
        table < MEMBER_DATA.length;
        table++, after = null
    ) {
        const item = MEMBER_DATA[table]!
        for (;;) {
            if (reads >= SERVER_READS) return page({ table, after })
            reads++
            const from = after
            const [row] = await memberRows(ctx, item, (q) =>
                from === null ? q.eq(item.field, userId) : q.eq(item.field, userId).gt("serverId", from),
            ).take(1)
            if (!row) break
            serverIds.add(row.serverId)
            after = row.serverId
        }
    }
    return page(null)
}

const EXPORT_RECORDS = MEMBER_DATA_EXPORT_RECORDS
/** One page of a member's stored data in one server, in table order. cursor continues the next page */
export async function memberDataExport(
    ctx: QueryCtx,
    userId: string,
    serverId: string,
    cursor: MemberDataCursor | null,
): Promise<MemberDataExportPage> {
    const records: MemberDataExportPage["records"] = []
    for (let table = cursor?.table ?? 0, after = cursor?.after ?? 0; table < MEMBER_DATA.length; table++, after = 0) {
        const item = MEMBER_DATA[table]!,
            room = EXPORT_RECORDS - records.length
        if (!room) return { records, cursor: { table, after } }
        const found = await serverRows(ctx, item, userId, serverId, after, room + 1),
            page = found.slice(0, room)
        for (const row of page) records.push({ feature: item.feature, data: item.view(row) })
        if (found.length > room) return { records, cursor: { table, after: page.at(-1)!._creationTime } }
    }
    return { records, cursor: null }
}

const DELETE_ROWS = 100,
    DELETE_READS = 200
/** Deletes up to 100 rows of a member's data in one server and records the deletion in that server's audit log. cursor continues */
export async function memberDataDelete(
    ctx: MutationCtx,
    member: { userId: string; name?: string | undefined },
    serverId: string,
    cursor: MemberDataCursor | null,
    left = false,
): Promise<MemberDataDeletePage> {
    const deleted = new Map<string, number>(),
        kept = new Map<string, { count: number; reason: string }>()
    let removed = 0,
        reads = 0,
        next: MemberDataCursor | null = null
    // A profile save still waiting for the bot would bring the profile back, so it goes too, even when no profile is stored yet
    const cancelled = await cancelMemberRequests(ctx, serverId, PROFILE_FAMILY, member.userId)
    // A restore of a backup made before now skips this member's data, so each page notes the time of the deletion
    const now = Date.now(),
        deletion = await ctx.db
            .query("memberDataDeletions")
            .withIndex("by_member", (q) => q.eq("serverId", serverId).eq("userId", member.userId))
            .unique()
    if (deletion) {
        if (deletion.deletedAt !== now) await ctx.db.patch(deletion._id, { deletedAt: now })
    } else await ctx.db.insert("memberDataDeletions", { serverId, userId: member.userId, deletedAt: now })
    // The restore checks a server still stores hold the archive's XP, so the member leaves those too
    if (
        cursor === null &&
        (await ctx.db
            .query("backupPlans")
            .withIndex("by_server", (q) => q.eq("serverId", serverId))
            .first())
    )
        await ctx.scheduler.runAfter(0, internal.backup.forgetMember, {
            serverId,
            userId: member.userId,
            cursor: null,
        })
    if (cancelled) deleted.set("Profile saves waiting for the bot", cancelled)
    scan: for (
        let table = cursor?.table ?? 0, after = cursor?.after ?? 0;
        table < MEMBER_DATA.length;
        table++, after = 0
    ) {
        const item = MEMBER_DATA[table]!
        for (;;) {
            if (removed >= DELETE_ROWS || reads >= DELETE_READS) {
                next = { table, after }
                break scan
            }
            const want = Math.min(50, DELETE_READS - reads),
                found = await serverRows(ctx, item, member.userId, serverId, after, want)
            reads += found.length
            for (const row of found) {
                after = row._creationTime
                const remove = left && item.removeOnceGone ? item.removeOnceGone : item.remove,
                    result = remove ? await remove(ctx, row) : item.keep!
                if (typeof result === "string")
                    kept.set(item.feature, { count: (kept.get(item.feature)?.count ?? 0) + 1, reason: result })
                else if (result > 0) {
                    removed += result
                    deleted.set(item.feature, (deleted.get(item.feature) ?? 0) + 1)
                }
                if (removed >= DELETE_ROWS) {
                    next = { table, after }
                    break scan
                }
            }
            if (found.length < want) break
        }
    }
    const total = [...deleted.values()].reduce((sum, count) => sum + count, 0)
    if (total)
        await recordAudit(
            ctx,
            serverId,
            { userId: member.userId, name: member.name, source: "chat" },
            {
                kind: "member-data-deleted",
                feature: "member-data",
                setting: "delete own data",
                summary: `Deleted ${total} ${total === 1 ? "record" : "records"}: ${[...deleted].map(([feature, count]) => `${feature} ${count}`).join(", ")}`,
            },
        )
    return {
        deleted: [...deleted].map(([feature, count]) => ({ feature, count })),
        kept: [...kept].map(([feature, value]) => ({ feature, ...value })),
        cursor: next,
    }
}
