import { v } from "convex/values"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import {
    LfgManageRequest,
    LfgQueryRequest,
    LfgWorkRequest,
    lfgRoomAt,
    type LfgGroup,
    type LfgManageResult,
    type LfgQueryResult,
    type LfgSettings,
    type LfgSettingsPatch,
    type LfgWorkResult,
} from "@neonflux/contracts/lfg"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import { changeConfiguration } from "./configurationChange.ts"
import { configurationRevision } from "./configurationRevision.ts"
import { actor } from "./moderationDomain.ts"
import { composerMember } from "./publishingContext.ts"
import { participationProtection } from "./roleClaims.ts"
import { readRolesSettings, rolesAcknowledgment } from "./rolesStore.ts"
import { decode, fail, failedWith, source } from "./validation.ts"
import { readVoiceGenerators, recordVoiceRoom, voiceGenerator } from "./voice.ts"
import { LFG_DEFAULTS, LFG_LIMITS, LFG_WORK_PAGE, lfgOperation } from "./lfgDomain.ts"
import { ringWork } from "./workSignal.ts"

type Read = QueryCtx | MutationCtx
const settingsRow = (ctx: Read, serverId: string) =>
    ctx.db
        .query("lfgSettings")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
export async function readLfgSettings(ctx: Read, serverId: string): Promise<LfgSettings> {
    const row = await settingsRow(ctx, serverId)
    if (!row) return { ...LFG_DEFAULTS }
    const { enabled, channelId, generatorChannelId, expiryMinutes, maxSize, memberGroups, serverGroups } = row
    return { enabled, channelId, generatorChannelId, expiryMinutes, maxSize, memberGroups, serverGroups }
}
const groupRow = (ctx: Read, serverId: string, groupNo: number) =>
    ctx.db
        .query("lfgGroups")
        .withIndex("by_number", (q) => q.eq("serverId", serverId).eq("groupNo", groupNo))
        .unique()
const memberRows = (ctx: Read, serverId: string, groupNo: number) =>
    ctx.db
        .query("lfgMembers")
        .withIndex("by_group", (q) => q.eq("serverId", serverId).eq("groupNo", groupNo))
        .take(LFG_LIMITS.maxSize[1])
/** A server's groups, including those whose time ran out and that the worker closes next */
export const readOpenGroups = (ctx: Read, serverId: string) =>
    ctx.db
        .query("lfgGroups")
        .withIndex("by_server_expiry", (q) => q.eq("serverId", serverId))
        .take(LFG_LIMITS.serverGroups[1])
function publicGroup(row: Doc<"lfgGroups">, members: Doc<"lfgMembers">[]): LfgGroup {
    return {
        groupNo: row.groupNo,
        hostId: row.hostId,
        activity: row.activity,
        size: row.size,
        ...(row.note !== undefined ? { note: row.note } : {}),
        ...(row.startsAt !== undefined ? { startsAt: row.startsAt } : {}),
        channelId: row.channelId,
        messageId: row.messageId,
        memberIds: [row.hostId, ...[...members].sort((a, b) => a.joinedAt - b.joinedAt).map((member) => member.userId)],
        expiresAt: row.expiresAt,
        createdAt: row.createdAt,
    }
}
const readGroup = async (ctx: Read, row: Doc<"lfgGroups">) =>
    publicGroup(row, await memberRows(ctx, row.serverId, row.groupNo))
// A group that starts, is cancelled or expires leaves no rows behind
async function closeGroup(ctx: MutationCtx, row: Doc<"lfgGroups">) {
    const members = await memberRows(ctx, row.serverId, row.groupNo),
        group = publicGroup(row, members)
    for (const member of members) await ctx.db.delete(member._id)
    await ctx.db.delete(row._id)
    return group
}

/** Checks DEFCON, quarantine, jail, and, with the member as Fluxer showed them, channel access, timeout and accepted rules */
async function lfgEligible(
    ctx: MutationCtx,
    serverId: string,
    userId: string,
    rawMember: LfgManageRequest["member"],
    now: number,
) {
    let member: ReturnType<typeof composerMember> | undefined
    if (rawMember !== undefined) {
        try {
            member = composerMember(rawMember, now)
        } catch {
            return false
        }
        if (member.userId !== userId || member.isBot || !member.canView || !member.canReadHistory) return false
    }
    try {
        await participationProtection(ctx, serverId, userId, member?.timeoutUntil ?? null)
    } catch (error) {
        if (failedWith(error, 403)) return false
        throw error
    }
    if (member) {
        const panel = await ctx.db
            .query("rolePanels")
            .withIndex("by_server_kind", (q) => q.eq("serverId", serverId).eq("kind", "verification"))
            .unique()
        if (panel && (panel.published || panel.mappings.length)) {
            const rolesSettings = await readRolesSettings(ctx, serverId),
                ack = await rolesAcknowledgment(ctx, serverId, member.userId, member.joinedAt, member.roleIds)
            if (
                !rolesSettings?.config.verificationEnabled ||
                !panel.enabled ||
                panel.withdrawing ||
                !panel.published ||
                !ack.accessConfirmed ||
                !ack.accessRolePresent
            )
                return false
        }
    }
    return true
}

// Chat and dashboard share these rules. A chosen generator must exist when it is saved, and the room creation checks it again
export async function applyLfgSettings(
    ctx: MutationCtx,
    serverId: string,
    patch: LfgSettingsPatch,
): Promise<LfgSettings> {
    if (patch.generatorChannelId && !(await voiceGenerator(ctx, serverId, patch.generatorChannelId)))
        fail(404, "That channel is not a voice generator")
    const row = await settingsRow(ctx, serverId),
        next = { ...(await readLfgSettings(ctx, serverId)), ...patch }
    if (row) await ctx.db.patch(row._id, next)
    else await ctx.db.insert("lfgSettings", { serverId, ...next, nextGroupNo: 1 })
    // Rooms that came due while the feature was off open now
    if (row && !row.enabled && next.enabled) await ringWork(ctx)
    return next
}

export const query = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<LfgQueryResult> => {
        const { serverId, operation: op } = decode(LfgQueryRequest, request)
        const now = Date.now(),
            settings = await readLfgSettings(ctx, serverId)
        if (op.type === "list") {
            const groups = await Promise.all(
                (await readOpenGroups(ctx, serverId))
                    .filter((row) => row.expiresAt > now)
                    .map((row) => readGroup(ctx, row)),
            )
            return { type: "groups", revision: await configurationRevision(ctx, serverId, "lfg"), settings, groups }
        }
        const row = await groupRow(ctx, serverId, op.groupNo)
        return {
            type: "start",
            group: row && row.expiresAt > now ? await readGroup(ctx, row) : null,
            generator: settings.generatorChannelId
                ? await voiceGenerator(ctx, serverId, settings.generatorChannelId)
                : null,
        }
    },
})

export const manage = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<LfgManageResult> => {
        const input = decode(LfgManageRequest, request)
        const identity = source(input, Date.now()),
            serverId = identity.serverId,
            who = actor(input.actor),
            op = lfgOperation(input.operation),
            now = Date.now()
        // The server owner, Administrators and members with Manage community, which the bot reads fresh
        const manager = input.managerAuthorized && who.nativePermissionAuthorized
        if (op.type === "settings") {
            if (!manager) fail(403, "Manage community permission required")
            const settings = await changeConfiguration(
                ctx,
                serverId,
                "lfg",
                {
                    kind: "chat",
                    createdAt: identity.createdAt,
                    actor: { userId: who.userId, source: "command" },
                    operation: op,
                },
                () => applyLfgSettings(ctx, serverId, op.patch),
            )
            return { type: "settings", revision: await configurationRevision(ctx, serverId, "lfg"), settings }
        }
        const settings = await readLfgSettings(ctx, serverId)
        if (op.type === "create") {
            if (!settings.enabled || !settings.channelId) return { type: "refused", reason: "off" }
            if (!(await lfgEligible(ctx, serverId, who.userId, input.member, now)))
                return { type: "refused", reason: "ineligible" }
            if (op.size > settings.maxSize) return { type: "refused", reason: "size", limit: settings.maxSize }
            const hosted = await ctx.db
                .query("lfgGroups")
                .withIndex("by_member_data", (q) => q.eq("hostId", who.userId).eq("serverId", serverId))
                .take(LFG_LIMITS.memberGroups[1])
            if (hosted.length >= settings.memberGroups)
                return { type: "refused", reason: "member-limit", limit: settings.memberGroups }
            if ((await readOpenGroups(ctx, serverId)).length >= settings.serverGroups)
                return { type: "refused", reason: "server-limit", limit: settings.serverGroups }
            // Saving a setting created the row, and the feature is on only after one
            const row = (await settingsRow(ctx, serverId))!,
                startsAt = op.startsInMinutes === undefined ? undefined : now + op.startsInMinutes * 60000
            const id = await ctx.db.insert("lfgGroups", {
                serverId,
                groupNo: row.nextGroupNo,
                hostId: who.userId,
                activity: op.activity,
                size: op.size,
                ...(op.note !== undefined ? { note: op.note } : {}),
                ...(startsAt !== undefined ? { startsAt } : {}),
                channelId: settings.channelId,
                messageId: null,
                expiresAt: (startsAt ?? now) + settings.expiryMinutes * 60000,
                createdAt: now,
            })
            await ctx.db.patch(row._id, { nextGroupNo: row.nextGroupNo + 1 })
            return { type: "group", group: publicGroup((await ctx.db.get(id))!, []) }
        }
        const row = await groupRow(ctx, serverId, op.groupNo)
        if (!row || row.expiresAt <= now) return { type: "refused", reason: "missing" }
        const members = await memberRows(ctx, serverId, row.groupNo),
            joined = members.find((member) => member.userId === who.userId)
        const current = async () => ({
            type: "group" as const,
            group: await readGroup(ctx, (await ctx.db.get(row._id))!),
        })
        if (op.type === "card") {
            await ctx.db.patch(row._id, { messageId: op.messageId })
            return current()
        }
        if (op.type === "cancel")
            return row.hostId === who.userId || manager
                ? { type: "closed", group: await closeGroup(ctx, row) }
                : { type: "refused", reason: "permission" }
        if (op.type === "leave") {
            if (row.hostId === who.userId) return { type: "refused", reason: "host" }
            if (!joined) return { type: "refused", reason: "not-joined" }
            await ctx.db.delete(joined._id)
            await ctx.db.patch(row._id, { roomDueAt: undefined })
            return current()
        }
        // Joining and starting pause while the feature is off. Leaving, cancelling and expiry continue
        if (!settings.enabled) return { type: "refused", reason: "off" }
        if (op.type === "join") {
            if (!(await lfgEligible(ctx, serverId, who.userId, input.member, now)))
                return { type: "refused", reason: "ineligible" }
            if (row.hostId === who.userId || joined) return { type: "refused", reason: "joined" }
            if (members.length + 1 >= row.size) return { type: "refused", reason: "full" }
            await ctx.db.insert("lfgMembers", { serverId, groupNo: row.groupNo, userId: who.userId, joinedAt: now })
            // A full group with a start time waits for it, and the bot opens its room shortly before
            const roomAt = lfgRoomAt(row)
            if (members.length + 2 >= row.size && roomAt !== undefined && roomAt > now)
                await ctx.db.patch(row._id, { roomDueAt: roomAt })
            return current()
        }
        // A full group starts for any member once its room is due. Otherwise the host or a manager starts it early
        if (row.hostId !== who.userId && !manager && (members.length + 1 < row.size || (lfgRoomAt(row) ?? now) > now))
            return { type: "refused", reason: "permission" }
        if (!settings.generatorChannelId) return { type: "refused", reason: "generator" }
        const room = await recordVoiceRoom(ctx, serverId, op.channelId, row.hostId, settings.generatorChannelId)
        if (room.type === "refused" && room.reason !== "owner") return { type: "refused", reason: room.reason }
        return {
            type: "started",
            group: await closeGroup(ctx, row),
            room: room.room!,
            created: room.type === "created",
        }
    },
})

/** A room that could not open is tried again after this long, until the group closes */
const ROOM_RETRY_MS = 300000
// Full groups whose room is due. Each is due again a while later, so a bot that stops before it opened the room tries once more
async function dueRooms(ctx: MutationCtx, serverId: string, now: number) {
    if (!(await readLfgSettings(ctx, serverId)).enabled) return []
    const rows = await ctx.db
        .query("lfgGroups")
        .withIndex("by_room_due", (q) => q.eq("serverId", serverId).gte("roomDueAt", 0).lte("roomDueAt", now))
        .take(LFG_WORK_PAGE)
    const rooms: LfgGroup[] = []
    for (const row of rows) {
        const group = await readGroup(ctx, row)
        // A member whose data was erased left a place free, so the group is open again
        const full = group.memberIds.length >= group.size
        await ctx.db.patch(row._id, { roomDueAt: full ? now + ROOM_RETRY_MS : undefined })
        if (full && row.expiresAt > now) rooms.push(group)
    }
    return rooms
}
// A member who left the server gives their place back, and a group whose host left closes
async function leaveGroups(ctx: MutationCtx, serverId: string, userId: string): Promise<LfgWorkResult> {
    const groups: LfgGroup[] = [],
        left: LfgGroup[] = []
    const hosted = await ctx.db
        .query("lfgGroups")
        .withIndex("by_member_data", (q) => q.eq("hostId", userId).eq("serverId", serverId))
        .take(LFG_LIMITS.memberGroups[1])
    for (const row of hosted) groups.push(await closeGroup(ctx, row))
    const joined = await ctx.db
        .query("lfgMembers")
        .withIndex("by_member_data", (q) => q.eq("userId", userId).eq("serverId", serverId))
        .take(LFG_LIMITS.serverGroups[1])
    for (const member of joined) {
        await ctx.db.delete(member._id)
        const row = await groupRow(ctx, serverId, member.groupNo)
        if (!row) continue
        await ctx.db.patch(row._id, { roomDueAt: undefined })
        left.push(await readGroup(ctx, row))
    }
    return { groups, left }
}
// Closes groups whose time ran out, ten at a time, so the bot can mark their cards, and names full groups whose room is due
export const work = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<LfgWorkResult> => {
        const { serverId, rooms, left } = decode(LfgWorkRequest, request)
        if (left !== undefined) return leaveGroups(ctx, serverId, left)
        const rows = await ctx.db
            .query("lfgGroups")
            .withIndex("by_server_expiry", (q) => q.eq("serverId", serverId).lte("expiresAt", Date.now()))
            .take(LFG_WORK_PAGE)
        const groups: LfgGroup[] = []
        for (const row of rows) groups.push(await closeGroup(ctx, row))
        return { groups, ...(rooms ? { rooms: await dueRooms(ctx, serverId, Date.now()) } : {}) }
    },
})

/** The dashboard view: Settings, the generators a manager can choose and the number of open groups */
export async function lfgView(ctx: Read, serverId: string) {
    return {
        settings: await readLfgSettings(ctx, serverId),
        generators: (await readVoiceGenerators(ctx, serverId)).map((row) => row.channelId),
        open: (await readOpenGroups(ctx, serverId)).length,
    }
}
