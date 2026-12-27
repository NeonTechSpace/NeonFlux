import { v } from "convex/values"
import { internalMutation, mutation, query } from "./_generated/server.js"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import { internal } from "./_generated/api.js"
import type { PublishingGrant } from "@neonflux/contracts/publishing-base"
import {
    ShowcaseCompleteRequest,
    ShowcaseFailRequest,
    ShowcaseListRequest,
    ShowcaseManageRequest,
    ShowcaseReadyRequest,
    ShowcaseSettingsRequest,
    ShowcaseStartRequest,
    type Showcase,
    type ShowcaseChange,
    type ShowcaseChannel,
    type ShowcaseCompleteResult,
    type ShowcaseContent,
    type ShowcaseFailResult,
    type ShowcaseListResult,
    type ShowcaseMemberOperation,
    type ShowcaseOperation,
    type ShowcaseReadyResult,
    type ShowcaseSettings,
    type ShowcaseStartResult,
    type ShowcaseState,
} from "@neonflux/contracts/showcases"
import type { DashboardMemberQueueResult, DashboardShowcaseMember } from "../dashboard-contracts.js"
import { serverPrefix } from "./generalSettings.ts"
import { jailHolds } from "./jailStore.ts"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import { memberSession } from "./dashboard.ts"
import { configurationRevision } from "./configurationRevision.ts"
import { changeConfiguration } from "./configurationChange.ts"
import { accessAllowed, applyMemberAccess, readAccess } from "./memberAccess.ts"
import {
    expiredMemberRequest,
    finishMemberRequest,
    memberContentContext,
    memberHeldBack,
    memberRequestJob,
    publicMemberJob,
    queueMemberRequest,
    readyMemberRequests,
    recentMemberRequests,
    unavailableMemberRequest,
    waitText,
} from "./memberContent.ts"
import { memberGrant } from "./rolePickerStore.ts"
import { actor } from "./moderationDomain.ts"
import { config, readSettings } from "./moderationStore.ts"
import { blockingContentRule } from "./protection.ts"
import { age, forumPostTitle, publicAttempt, reservePublishing } from "./publishing.ts"
import {
    renderShowcase,
    renderShowcasePost,
    SHOWCASE_FAMILY,
    SHOWCASE_FEATURE,
    SHOWCASE_MEMBER_VIEW,
    showcaseMemberOperation,
    showcaseOperation,
    showcaseText,
} from "./showcasesDomain.ts"
import { decode, fail, source } from "./validation.ts"

type Read = Pick<QueryCtx, "db">
/** How long the website trusts what the bot last saw of the showcase channel */
const CHANNEL_FRESH_MS = 300000
// Tags are the author's business until the bot applies them, so its answers leave them out and name what to apply on its own
const botJob = (row: Doc<"dashboardConfigurationJobs">) => {
    const job = publicMemberJob<ShowcaseMemberOperation>(row)
    if (job.operation.type !== "create" && job.operation.type !== "edit") return job
    const { tagIds: _, ...operation } = job.operation
    return { ...job, operation }
}
const defaultShowcaseSettings = (): ShowcaseSettings => ({
    enabled: false,
    channelId: null,
    maxPerMember: null,
    intervalMinutes: null,
})
const settingsRow = (ctx: Read, serverId: string) =>
    ctx.db
        .query("showcaseSettings")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
export async function readShowcaseSettings(ctx: Read, serverId: string): Promise<ShowcaseSettings> {
    const row = await settingsRow(ctx, serverId)
    return row
        ? {
              enabled: row.enabled,
              channelId: row.channelId,
              maxPerMember: row.maxPerMember,
              intervalMinutes: row.intervalMinutes,
          }
        : defaultShowcaseSettings()
}
const showcaseRow = (ctx: Read, serverId: string, showcaseNo: number) =>
    ctx.db
        .query("showcases")
        .withIndex("by_number", (q) => q.eq("serverId", serverId).eq("showcaseNo", showcaseNo))
        .unique()
const postRow = (ctx: Read, serverId: string, postNo: number) =>
    ctx.db
        .query("publishingPosts")
        .withIndex("by_server_post", (q) => q.eq("serverId", serverId).eq("postNo", postNo))
        .unique()

// A showcase's status follows its latest publishing attempt, so a staff reconcile or resolve shows here at once
export async function publicShowcase(ctx: Read, row: Doc<"showcases">): Promise<Showcase> {
    const attempt = await ctx.db.get(row.attemptId),
        post = await postRow(ctx, row.serverId, row.postNo)
    return {
        showcaseNo: row.showcaseNo,
        authorId: row.authorId,
        title: row.title,
        text: row.text,
        links: row.links,
        channelId: post?.channelId ?? row.channelId,
        postNo: row.postNo,
        ...(post?.messageId ? { messageId: post.messageId } : {}),
        status:
            attempt?.outcome === "pending"
                ? "posting"
                : attempt?.unresolved
                  ? "unconfirmed"
                  : post?.messageId
                    ? "posted"
                    : "failed",
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    }
}
async function showcaseState(ctx: Read, serverId: string): Promise<ShowcaseState> {
    return {
        revision: await configurationRevision(ctx as QueryCtx, serverId, "showcase"),
        settings: await readShowcaseSettings(ctx, serverId),
        access: await readAccess(ctx, serverId, SHOWCASE_FEATURE),
    }
}
// Chat commands and dashboard saves share these rules
export async function applyShowcaseConfiguration(
    ctx: MutationCtx,
    serverId: string,
    op: ShowcaseOperation,
): Promise<ShowcaseState> {
    if (op.type !== "settings") await applyMemberAccess(ctx, serverId, SHOWCASE_FEATURE, op)
    else {
        const row = await settingsRow(ctx, serverId),
            { type, ...patch } = op
        if (row) await ctx.db.patch(row._id, patch)
        else
            await ctx.db.insert("showcaseSettings", {
                serverId,
                ...defaultShowcaseSettings(),
                ...patch,
                nextShowcaseNo: 1,
            })
    }
    return showcaseState(ctx, serverId)
}
/** A tracked post of a showcase changes only through its author's requests */
export async function protectedShowcasePost(ctx: Read, serverId: string, postNo: number) {
    if (
        await ctx.db
            .query("showcases")
            .withIndex("by_post", (q) => q.eq("serverId", serverId).eq("postNo", postNo))
            .first()
    )
        fail(409, "Published post retained by a showcase")
}
/** A deleted showcase forgets its tracked post, so its text leaves publishing records once their retention ends */
export async function removeShowcase(ctx: MutationCtx, row: Doc<"showcases">) {
    const post = await postRow(ctx, row.serverId, row.postNo)
    await ctx.db.delete(row._id)
    if (post) await ctx.db.delete(post._id)
}

export const manage = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<ShowcaseState> => {
        const input = decode(ShowcaseManageRequest, request)
        const identity = source(input, Date.now()),
            who = actor(input.actor),
            op = showcaseOperation(input.operation)
        if (!who.nativePermissionAuthorized) fail(403, "Manage community permission required")
        return changeConfiguration(
            ctx,
            identity.serverId,
            "showcase",
            {
                kind: "chat",
                createdAt: identity.createdAt,
                actor: { userId: who.userId, source: "command" },
                operation: op,
            },
            () => applyShowcaseConfiguration(ctx, identity.serverId, op),
        )
    },
})
export const settings = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<ShowcaseState> => {
        return showcaseState(ctx, decode(ShowcaseSettingsRequest, request).serverId)
    },
})
/** Ten showcases of the server or of one member, newest first, for !showcase list */
export const list = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<ShowcaseListResult> => {
        const { serverId, authorId, beforeNo = Number.MAX_SAFE_INTEGER } = decode(ShowcaseListRequest, request)
        const rows =
            authorId === undefined
                ? await ctx.db
                      .query("showcases")
                      .withIndex("by_number", (q) => q.eq("serverId", serverId).lt("showcaseNo", beforeNo))
                      .order("desc")
                      .take(11)
                : await ctx.db
                      .query("showcases")
                      .withIndex("by_author_number", (q) =>
                          q.eq("serverId", serverId).eq("authorId", authorId).lt("showcaseNo", beforeNo),
                      )
                      .order("desc")
                      .take(11)
        return {
            showcases: await Promise.all(rows.slice(0, 10).map((row) => publicShowcase(ctx, row))),
            more: rows.length > 10,
        }
    },
})

// Website member requests. Each one rechecks the session, the installation and that showcases are on
export const request = mutation({
    args: { sessionToken: v.string(), serverId: v.string(), requestId: v.string(), operation: v.any() },
    handler: async (ctx, input): Promise<DashboardMemberQueueResult> => {
        const session = await memberSession(ctx, input.sessionToken, input.serverId, "showcase"),
            operation = showcaseMemberOperation(input.operation)
        if (operation.type === "edit" || operation.type === "delete") {
            const row = await showcaseRow(ctx, input.serverId, operation.showcaseNo)
            if (!row || row.authorId !== session.userId) fail(404, "Showcase not found")
        }
        // The expiry runs after the post's dispatch window and its native deadline closed, so a post in flight settles first
        return queueMemberRequest(
            ctx,
            session,
            { serverId: input.serverId, requestId: input.requestId, family: SHOWCASE_FAMILY, operation },
            internal.showcases.expireRequest,
            10000,
        )
    },
})
/** Asks the bot for the tags of the showcase channel when someone opens the page, unless it looked a moment ago */
export const look = mutation({
    args: { sessionToken: v.string(), serverId: v.string(), requestId: v.string() },
    handler: async (ctx, { sessionToken, serverId, requestId }): Promise<null> => {
        const session = await memberSession(ctx, sessionToken, serverId, "showcase"),
            row = await settingsRow(ctx, serverId)
        if (row?.channelId && (row.channel?.id !== row.channelId || row.channel.seenAt < Date.now() - CHANNEL_FRESH_MS))
            await queueMemberRequest(
                ctx,
                session,
                { serverId, requestId, family: SHOWCASE_FAMILY, operation: { type: "look" } },
                internal.showcases.expireRequest,
            )
        return null
    },
})
// A member with no per-member cap can have any number of showcases, so the view pages them
export const member = query({
    args: { sessionToken: v.string(), serverId: v.string(), cursor: v.optional(v.union(v.string(), v.null())) },
    handler: async (ctx, { sessionToken, serverId, cursor }): Promise<DashboardShowcaseMember> => {
        const session = await memberSession(ctx, sessionToken, serverId, "showcase")
        const rows = await ctx.db
            .query("showcases")
            .withIndex("by_author", (q) => q.eq("serverId", serverId).eq("authorId", session.userId))
            .order("desc")
            .paginate({ numItems: SHOWCASE_MEMBER_VIEW, cursor: cursor ?? null })
        const settings = await readShowcaseSettings(ctx, serverId),
            looked = (await settingsRow(ctx, serverId))?.channel,
            // What the bot saw of an earlier channel says nothing about this one
            seen = looked?.id === settings.channelId ? looked : undefined
        return {
            serverId,
            settings,
            ...(seen
                ? { channel: { id: seen.id, forum: seen.forum, tagRequired: seen.tagRequired, tags: seen.tags } }
                : {}),
            showcases: await Promise.all(
                rows.page.map(async (row) => {
                    const shown = await publicShowcase(ctx, row),
                        // A post of its own in the channel whose tags the website knows
                        tagged = seen?.forum && row.channelId === seen.id && shown.channelId !== row.channelId
                    return tagged ? { ...shown, tagIds: row.tagIds ?? [] } : shown
                }),
            ),
            nextCursor: rows.isDone ? null : rows.continueCursor,
            requests: await Promise.all(
                (await recentMemberRequests(ctx, serverId, SHOWCASE_FAMILY, session.userId))
                    .filter((row) => (row.operation as ShowcaseMemberOperation).type !== "look")
                    .map(async (row) => {
                        const job = publicMemberJob<ShowcaseChange>(row)
                        if (job.state !== "failed" || !row.attemptId) return job
                        // A late confirmation or staff resolution can settle the post after the queue closed.
                        const attempt = await ctx.db.get(row.attemptId)
                        if (attempt?.unresolved) return { ...job, unconfirmed: true as const }
                        if (attempt?.outcome === "sent" || attempt?.resolution?.matched === "intended") {
                            const { error: _error, ...confirmed } = job
                            return { ...confirmed, state: "applied" as const }
                        }
                        return job
                    }),
            ),
        }
    },
})

const unconfirmed = (postNo: number, prefix: string) =>
    `Fluxer did not confirm the last post of this showcase, and it is never sent again automatically. Ask staff to check it with ${prefix}publish reconcile ${postNo}`
// Settles a send or edit from its publishing attempt. A pending attempt waits for its outcome or the expiry
async function settleShowcase(ctx: MutationCtx, job: Doc<"dashboardConfigurationJobs">, fix?: string) {
    let attempt = (await ctx.db.get(job.attemptId!))!
    if (attempt.outcome === "pending") {
        await age(ctx, attempt, Date.now())
        attempt = (await ctx.db.get(attempt._id))!
    }
    if (attempt.outcome === "pending") return
    const op = job.operation as Extract<ShowcaseMemberOperation, ShowcaseContent>,
        provenance = attempt.provenance as { showcaseNo: number }
    const row = await showcaseRow(ctx, job.serverId, provenance.showcaseNo)
    // An edit that may have reached Fluxer keeps the new content, which is most likely what the message shows
    if (row && op.type === "edit" && attempt.outcome !== "failed")
        await ctx.db.patch(row._id, {
            title: op.title,
            text: op.text,
            links: op.links,
            ...(op.tagIds ? { tagIds: op.tagIds } : {}),
            updatedAt: Date.now(),
        })
    if (row && op.type === "create" && attempt.outcome === "failed") await removeShowcase(ctx, row)
    await finishMemberRequest(
        ctx,
        job,
        attempt.outcome === "sent"
            ? undefined
            : attempt.outcome === "uncertain"
              ? unconfirmed(attempt.postNo, await serverPrefix(ctx, job.serverId))
              : `The showcase could not be ${op.type === "create" ? "posted" : "updated"}. ${fix ?? "Ask a server manager to check that NeonFlux can send messages and embed links in the showcase channel"}`,
    )
}
export const expireRequest = internalMutation({
    args: { id: v.id("dashboardConfigurationJobs") },
    handler: async (ctx, { id }) => {
        const job = await ctx.db.get(id)
        if (job?.family !== SHOWCASE_FAMILY || job.state !== "queued") return
        if (job.attemptId) await settleShowcase(ctx, job)
        else await finishMemberRequest(ctx, job, expiredMemberRequest)
    },
})

// Bot routes. The bot reads the member fresh, then the backend decides with the current settings, access lists, limits and automod rules
export const ready = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<ShowcaseReadyResult> => {
        const { serverId, looks } = decode(ShowcaseReadyRequest, request)
        const jobs = (await readyMemberRequests(ctx, serverId, SHOWCASE_FAMILY)).map(botJob),
            channelId = looks && jobs.length ? (await readShowcaseSettings(ctx, serverId)).channelId : null
        return {
            jobs: jobs.filter((job) => looks || job.operation.type !== "look"),
            ...(channelId ? { channelId } : {}),
        }
    },
})
const grantOf = (attempt: Doc<"publishingAttempts">) => {
    const { outcome, createdAt, finishedAt, noDispatch, dispatchedAt, observation, resolution, ...grant } =
        publicAttempt(attempt)
    return grant as PublishingGrant
}
async function rememberChannel(ctx: MutationCtx, serverId: string, channel: ShowcaseChannel) {
    const row = await settingsRow(ctx, serverId)
    if (row?.channelId === channel.id)
        await ctx.db.patch(row._id, {
            channel: { ...channel, tags: channel.tags.map((tag) => ({ ...tag })), seenAt: Date.now() },
        })
}
const offeredTags = (tagIds: readonly string[] | undefined, channel: ShowcaseChannel | undefined) =>
    channel && tagIds?.filter((id) => channel.tags.some((tag) => tag.id === id))
/** What the bot sets on the post: The tags of a new one, and those of an edited one when its author changed them */
function tagsToApply(
    op: ShowcaseMemberOperation,
    row: Doc<"showcases"> | null,
    channel: ShowcaseChannel | undefined,
    targetChannelId: string,
): Pick<ShowcaseStartResult, "tagIds"> {
    if ((op.type !== "create" && op.type !== "edit") || !channel?.forum || (row && row.channelId !== channel.id))
        return {}
    // An edited showcase in the channel itself is a message, which carries no tags
    if (row && targetChannelId === row.channelId) return {}
    const tagIds = offeredTags(op.tagIds, channel)
    return tagIds && (row ? [...tagIds].sort().join() !== [...(row.tagIds ?? [])].sort().join() : tagIds.length)
        ? { tagIds }
        : {}
}
export const start = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<ShowcaseStartResult> => {
        const input = decode(ShowcaseStartRequest, request),
            serverId = input.serverId,
            now = Date.now()
        const job = await memberRequestJob(ctx, serverId, SHOWCASE_FAMILY, input.jobId, input.actorId),
            member = memberContentContext(input.member)
        const done = async (): Promise<ShowcaseStartResult> => ({ job: botJob((await ctx.db.get(job._id))!) })
        const finish = async (error?: string) => {
            await finishMemberRequest(ctx, job, error)
            return done()
        }
        if (job.state !== "queued") return done()
        if (member.userId !== job.actorId || member.isBot) fail(403, "Member request grant mismatch")
        if (input.channel) await rememberChannel(ctx, serverId, input.channel)
        if ((job.operation as ShowcaseMemberOperation).type === "look") return finish()
        // A reserved post continues with its grant until the bot claims it, which happens once, and otherwise waits for its outcome
        if (job.attemptId) {
            const attempt = (await ctx.db.get(job.attemptId))!
            if (
                attempt.outcome === "pending" &&
                attempt.dispatchedAt === undefined &&
                now < attempt.dispatchExpiresAt
            ) {
                const pendingOp = job.operation as ShowcaseMemberOperation
                const pendingRow =
                    pendingOp.type === "edit" ? await showcaseRow(ctx, serverId, pendingOp.showcaseNo) : null
                const title =
                    pendingOp.type === "edit" &&
                    pendingRow &&
                    attempt.channelId !== pendingRow.channelId &&
                    forumPostTitle(pendingOp.title) !== forumPostTitle(pendingRow.title)
                        ? forumPostTitle(pendingOp.title)
                        : undefined
                return {
                    ...(await done()),
                    grant: grantOf(attempt),
                    ...(title ? { forumPostTitle: title } : {}),
                    ...tagsToApply(pendingOp, pendingRow, input.channel, attempt.channelId),
                }
            }
            await settleShowcase(ctx, job)
            return done()
        }
        if (!(await memberGrant(ctx, job, now)))
            return finish("Your sign-in expired before the bot could act. Sign in again and retry")
        const op = job.operation as ShowcaseChange,
            settings = await readShowcaseSettings(ctx, serverId)
        const row = op.type === "create" ? null : await showcaseRow(ctx, serverId, op.showcaseNo)
        if (op.type !== "create") {
            if (!row || row.authorId !== member.userId) return finish("That showcase was not found")
            const attempt = (await ctx.db.get(row.attemptId))!
            if (attempt.outcome === "pending")
                return finish("This showcase is still being posted. Try again in a minute")
            if (attempt.unresolved) return finish(unconfirmed(row.postNo, await serverPrefix(ctx, serverId)))
        }
        // Members can always delete their own showcase and its message or forum post. A showcase whose send staff recorded as failed has no message
        const post = row ? await postRow(ctx, serverId, row.postNo) : null
        const messageId = post?.messageId
        if (op.type === "delete") {
            if (messageId) {
                const forumPost = post!.channelId !== row!.channelId
                return {
                    ...(await done()),
                    remove: {
                        channelId: post!.channelId,
                        messageId,
                        ...(forumPost ? { forumPost: true as const } : {}),
                    },
                }
            }
            await removeShowcase(ctx, row!)
            return finish()
        }
        if (row && !messageId) return finish("This showcase has no message to change. Delete it and post it again")
        if (!settings.enabled) return finish("Showcases are turned off in this server")
        if (config(await readSettings(ctx, serverId)).defcon !== 3)
            return finish("The server is in lockdown, so showcases are paused")
        if (!accessAllowed(await readAccess(ctx, serverId, SHOWCASE_FEATURE), member))
            return finish("You cannot post showcases in this server")
        if (member.timeoutUntil !== null && Date.parse(member.timeoutUntil) > now)
            return finish("You cannot post showcases while you are timed out")
        if (await jailHolds(ctx, serverId, member.userId))
            return finish("You cannot post or change showcases while you are jailed")
        const held = await memberHeldBack(ctx, serverId, member)
        if (held) return finish(held)
        const parentChannelId = row?.channelId ?? settings.channelId
        if (!parentChannelId) return finish("No showcase channel is set yet. Ask a server manager to choose one")
        const content = { title: op.title, text: op.text, links: op.links },
            // The tags that are still offered. Without the bot's read of this very channel, an edit leaves them as they are
            offered = input.channel?.id === parentChannelId ? input.channel : undefined,
            tagIds = offeredTags(op.tagIds, offered)
        if (offered?.forum && offered.tagRequired && op.tagIds && !tagIds?.length)
            return finish("Choose at least one tag for this channel")
        const rule = await blockingContentRule(ctx, serverId, showcaseText(content), member.roleIds, parentChannelId)
        if (rule)
            return finish(
                `The server's automod rule ${rule} blocked this showcase. Change the text or links and try again`,
            )
        // A showcase posted in a forum or media channel lives in its post thread, which publishingPosts records as channelId
        const targetChannelId = row ? (post?.channelId ?? row.channelId) : parentChannelId
        const reservation = {
            serverId,
            actorId: member.botId,
            botId: member.botId,
            channelId: targetChannelId,
            sourceId: `showcase_${job._id}`,
            source: { type: "showcase" as const, jobId: job._id, createdAt: job.createdAt },
            content: (row ? post!.channelId !== row.channelId : offered?.forum)
                ? renderShowcasePost(content, member.userName)
                : renderShowcase(content, member.userName),
            expiresAt: job.expiresAt,
        }
        let attemptId: string
        let renameTitle: string | undefined
        if (row) {
            if (post!.botId !== member.botId)
                return finish("This showcase was posted by another NeonFlux bot account, so it cannot be changed now")
            attemptId = (
                await reservePublishing(ctx, {
                    ...reservation,
                    provenance: { type: "showcase", showcaseNo: row.showcaseNo },
                    existing: post!,
                })
            ).grant.attemptId
            await ctx.db.patch(row._id, { attemptId: ctx.db.normalizeId("publishingAttempts", attemptId)! })
            if (post!.channelId !== row.channelId && forumPostTitle(content.title) !== forumPostTitle(row.title))
                renameTitle = forumPostTitle(content.title)
        } else {
            const own = await ctx.db
                .query("showcases")
                .withIndex("by_author", (q) => q.eq("serverId", serverId).eq("authorId", member.userId))
                .order("desc")
                .take(settings.maxPerMember ?? 1)
            if (settings.maxPerMember !== null && own.length >= settings.maxPerMember)
                return finish(
                    `You have ${settings.maxPerMember} showcases, the most this server allows. Delete one first`,
                )
            const wait =
                own[0] && settings.intervalMinutes !== null
                    ? own[0].createdAt + settings.intervalMinutes * 60000 - now
                    : 0
            if (wait > 0)
                return finish(
                    `Members wait ${waitText(settings.intervalMinutes!)} between showcases here. Try again in ${waitText(Math.ceil(wait / 60000))}`,
                )
            const counter = (await settingsRow(ctx, serverId))!,
                showcaseNo = counter.nextShowcaseNo
            await ctx.db.patch(counter._id, { nextShowcaseNo: showcaseNo + 1 })
            const reserved = await reservePublishing(ctx, {
                ...reservation,
                provenance: { type: "showcase", showcaseNo },
                forumPostName: content.title,
            })
            attemptId = reserved.grant.attemptId
            await ctx.db.insert("showcases", {
                serverId,
                showcaseNo,
                authorId: member.userId,
                ...content,
                ...(tagIds?.length ? { tagIds } : {}),
                channelId: parentChannelId,
                postNo: reserved.post.postNo,
                attemptId: ctx.db.normalizeId("publishingAttempts", attemptId)!,
                createdAt: now,
                updatedAt: now,
            })
        }
        const attempt = ctx.db.normalizeId("publishingAttempts", attemptId)!
        await ctx.db.patch(job._id, { attemptId: attempt })
        return {
            ...(await done()),
            grant: grantOf((await ctx.db.get(attempt))!),
            ...(renameTitle ? { forumPostTitle: renameTitle } : {}),
            ...tagsToApply(op, row, input.channel, targetChannelId),
        }
    },
})
export const complete = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<ShowcaseCompleteResult> => {
        const { serverId, jobId, removed, fix } = decode(ShowcaseCompleteRequest, request)
        const job = await memberRequestJob(ctx, serverId, SHOWCASE_FAMILY, jobId)
        const op = job.operation as ShowcaseMemberOperation
        if (op.type !== "delete") {
            if (job.state === "queued" && job.attemptId) await settleShowcase(ctx, job, fix)
        }
        // A deleted message removes its showcase even when the request expired meanwhile
        else if (removed === true) {
            const row = await showcaseRow(ctx, serverId, op.showcaseNo)
            if (row?.authorId === job.actorId) await removeShowcase(ctx, row)
            if (job.state === "queued") await finishMemberRequest(ctx, job)
        } else if (job.state === "queued")
            await finishMemberRequest(
                ctx,
                job,
                `The showcase message could not be deleted. ${fix ?? "Try again shortly"}`,
            )
        return { job: botJob((await ctx.db.get(job._id))!) }
    },
})
export const failRequest = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<ShowcaseFailResult> => {
        const input = decode(ShowcaseFailRequest, request),
            job = await memberRequestJob(ctx, input.serverId, SHOWCASE_FAMILY, input.jobId)
        // A request with a reserved post settles from its attempt instead, so a post in flight is never reported as failed
        if (job.state === "queued" && !job.attemptId) await finishMemberRequest(ctx, job, unavailableMemberRequest)
        return null
    },
})

/** Dispatch rechecks that the request is still open, its sign-in grant holds and showcases are on before the bot sends or edits */
export async function showcasePublishingFence(ctx: MutationCtx, attempt: Doc<"publishingAttempts">) {
    const id =
            attempt.source?.type === "showcase"
                ? ctx.db.normalizeId("dashboardConfigurationJobs", attempt.source.jobId)
                : null,
        job = id ? await ctx.db.get(id) : null
    if (
        !job ||
        job.family !== SHOWCASE_FAMILY ||
        job.serverId !== attempt.serverId ||
        job.state !== "queued" ||
        job.attemptId !== attempt._id ||
        !(await memberGrant(ctx, job))
    )
        fail(403, "Showcase request expired")
    if (!(await readShowcaseSettings(ctx, attempt.serverId)).enabled) fail(403, "Showcases are off")
}
