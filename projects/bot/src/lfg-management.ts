import { visibleText } from "@neonflux/contracts/common"
import {
    LFG_ROOM_LEAD_MINUTES,
    lfgRoomAt,
    type LfgGroup,
    type LfgManageResult,
    type LfgOperation,
    type LfgSettings,
    type LfgSettingsPatch,
} from "@neonflux/contracts/lfg"
import type { ChannelMemberContext, ModerationActor } from "@neonflux/contracts/shared"
import {
    ChannelType,
    format,
    permissionBits,
    Permissions,
    type BotEventContext,
    type Client,
    type PermissionOverwrite,
} from "@neontechspace/fluxerly/effect"
import { Clock, Effect } from "effect"
import type { BotConfig } from "./config.ts"
import { readServerManager, replyPrefix, withPrefix } from "./general-settings.ts"
import { lfgHelp, type LfgCommand } from "./lfg-command.ts"
import { LfgStoreError, type LfgStore } from "./lfg-store.ts"
import {
    forgetLfgCard,
    lfgCard,
    lfgCardIndex,
    rememberLfgCard,
    rememberLfgChannel,
    seedLfgReaction,
    syncLfgCards,
    inGroup,
    updateLfgCard,
    lfgJoinEmoji,
} from "./lfg-worker.ts"
import { belowPost } from "./sticky-worker.ts"
import {
    at,
    code,
    commandHelp,
    duration,
    notSetUp,
    onOff,
    postCard,
    replyCard,
    replyText,
    usage,
    type Card,
} from "./reply-style.ts"
import { nextPosition, noNextPage, pageKey, rememberPosition } from "./paging.ts"
import { memberFacts } from "./member-evidence.ts"
import { fixSentence, nativeFix, pauseFix } from "./permission-fix.ts"
import { sourceTimestamp } from "./responses.ts"
import {
    channelPermissionInput,
    readAuthenticatedBotId,
    readSafetyAuthority,
    SafetyPermissionError,
} from "./safety-permissions.ts"
import { createRoomChannel, groupRoomGraceMs, voiceRoomLimit, type VoiceRuntime } from "./voice-worker.ts"
import { warnFailure } from "./contained.ts"

const access = ["ViewChannel", "Connect"] as const
const posting = Permissions.ViewChannel | Permissions.SendMessages
const managerRule = "the server owner or members with Manage community"
/** Open groups on one page of !lfg list */
const GROUP_PAGE = 10

type LfgRefused = Extract<LfgManageResult, { type: "refused" }>
export function lfgRefusalText(result: LfgRefused) {
    const limit = result.limit ?? 0
    switch (result.reason) {
        case "off":
            return "Looking for group is off here or has no group channel yet. A manager sets it up with !lfg config"
        case "size":
            return `Groups here have at most ${limit} members, counting the host`
        case "member-limit":
            return `You already host ${limit === 1 ? "an open group" : `${limit} open groups`}. Cancel one with !lfg cancel <group> or wait until it closes`
        case "server-limit":
            return `This server already has ${limit} open groups, its limit. Join one from !lfg list`
        case "missing":
            return "That group is not open. Check !lfg list"
        case "joined":
            return "You are already in that group"
        case "full":
            return "That group is full"
        case "host":
            return "You host that group. Cancel it with !lfg cancel <group> instead"
        case "not-joined":
            return "You are not in that group"
        case "permission":
            return `Only the host or ${managerRule} can do that before the group is full and its start time is close`
        case "generator":
            return "No voice generator is chosen for group rooms. A manager chooses one with !lfg config generator #generator"
        case "room-limit":
            return `This server has reached its limit of ${voiceRoomLimit} temporary voice rooms. Try again when one is gone`
        case "ineligible":
            return "You cannot post or join groups right now. Accept the server rules first, or ask staff if you already did"
    }
}
// A refusal the backend reported means nothing was written. No status, 429 and 5xx leave the outcome unknown
const refusedStart = (error: LfgStoreError) =>
    error.status !== null && error.status >= 400 && error.status < 500 && error.status !== 429
function describe(error: unknown) {
    const pause = pauseFix(error)
    if (pause) return pause
    if (error instanceof LfgStoreError) {
        if (error.status === 403) return `Only ${managerRule} can change looking for group settings`
        if (error.status === 404) return "That channel is not a voice generator. Check !voice generator list"
        if (error.status === 409)
            return "Looking for group settings changed on the website while this command ran. Try again"
        if (error.status === 400) return "Check the command values. Use !lfg help"
        return "Looking for group is unavailable right now. Try again shortly"
    }
    if (error instanceof SafetyPermissionError) return "Current permissions could not be read. Try again shortly"
    return (
        nativeFix(error) ?? "Fluxer refused the change. NeonFlux needs Manage channels and Manage roles for group rooms"
    )
}
const settingsCard = (settings: LfgSettings, prefix: string, open: number): Card => ({
    title: "Looking for group",
    fields: [
        ["Status", onOff(settings.enabled)],
        [
            "Group channel",
            settings.channelId
                ? format.channelMention(settings.channelId)
                : `Not set. Run ${code(`${prefix}lfg config channel #channel`)}`,
        ],
        [
            "Voice generator",
            settings.generatorChannelId
                ? format.channelMention(settings.generatorChannelId)
                : `Not set. Run ${code(`${prefix}lfg config generator #generator`)}`,
        ],
        ["Group size", `Up to ${settings.maxSize} members`],
        ["Open for", duration(settings.expiryMinutes * 60)],
        ["Groups each member hosts", `Up to ${settings.memberGroups}`],
        ["Open groups", `Up to ${settings.serverGroups} at once, ${open} open now`],
    ],
})
/** The one setting a config command changed, with its new value. Commands use ! because replies print them with the server's prefix */
function settingsChange(patch: LfgSettingsPatch, s: LfgSettings) {
    if (patch.enabled !== undefined)
        return !s.enabled
            ? "Looking for group is off"
            : s.channelId
              ? `Looking for group is on in ${format.channelMention(s.channelId)}${s.generatorChannelId ? "" : ". Full groups get no room until a voice generator is chosen with `!lfg config generator #generator`"}`
              : "Looking for group is on. Members can post groups once a manager sets a group channel with `!lfg config channel #channel`"
    if (patch.channelId !== undefined)
        return s.channelId
            ? `Groups are now posted in ${format.channelMention(s.channelId)}`
            : "Looking for group has no group channel now, so members cannot post groups"
    if (patch.generatorChannelId !== undefined)
        return s.generatorChannelId
            ? `Group rooms now open from ${format.channelMention(s.generatorChannelId)}`
            : "No voice generator is chosen for group rooms now, so groups cannot start"
    if (patch.expiryMinutes !== undefined) return `Groups now stay open for ${duration(s.expiryMinutes * 60)}`
    if (patch.maxSize !== undefined) return `Groups now have up to ${s.maxSize} members, counting the host`
    if (patch.memberGroups !== undefined)
        return `Each member can now host up to ${s.memberGroups} open group${s.memberGroups === 1 ? "" : "s"}`
    return `The server can now have up to ${s.serverGroups} open groups`
}

// The room the group may see: NeonFlux and every member get access like !voice allow, and a new room is hidden from
// everyone else, including roles and members its category lets in.
// A new room's overwrites are the ones it was created with. The host's existing room is read first, so only the access
// bits change
function shareRoom(
    client: Client,
    serverId: string,
    roomId: string,
    created: readonly PermissionOverwrite[] | undefined,
    userIds: readonly string[],
    hide: boolean,
) {
    return Effect.gen(function* () {
        const overwrites =
            created ?? (yield* client.channels.fetch(roomId, { timeoutMs: 5000 })).permissionOverwrites ?? []
        const current = (id: string, type: "role" | "member") =>
            overwrites.find((entry) => entry.id === id && entry.type === type) ?? { id, type, allow: 0n, deny: 0n }
        const botId = hide ? yield* readAuthenticatedBotId(client) : undefined,
            members = botId ? [botId, ...userIds] : userIds
        const admit = (id: string) =>
            client.channels.setPermissionOverwrite(roomId, {
                id,
                type: "member",
                ...permissionBits.patchOverwrite(current(id, "member"), { allow: access }),
            })
        // NeonFlux first, so it can still finish once the room is hidden. The group waits for all of them, so they go side by side
        if (botId) yield* admit(botId)
        yield* Effect.forEach(userIds, admit, { concurrency: 5, discard: true })
        if (!hide) return
        const everyone = current(serverId, "role")
        yield* client.channels.setPermissionOverwrite(roomId, {
            id: serverId,
            type: "role",
            ...permissionBits.patchOverwrite(everyone, { deny: ["ViewChannel"] }),
        })
        const admitted = Permissions.ViewChannel | Permissions.Connect
        for (const entry of overwrites)
            if (
                entry.id !== serverId &&
                !(entry.type === "member" && members.includes(entry.id)) &&
                (entry.allow & admitted) !== 0n
            )
                yield* client.channels.setPermissionOverwrite(roomId, {
                    id: entry.id,
                    type: entry.type,
                    allow: entry.allow & ~admitted,
                    deny: entry.deny,
                })
    })
}

export type LfgSource = {
    readonly serverId: string
    readonly originServerId: string
    readonly messageId: string
    readonly createdAt: number
}
export const lfgMemberActor = (serverId: string, userId: string): ModerationActor => ({
    originServerId: serverId,
    userId,
    roleIds: [],
    isOwner: false,
    isAdministrator: false,
    nativePermissionAuthorized: false,
})

/** The member as Fluxer shows them for a group channel, or undefined when they cannot read it, so cannot see its groups either */
export function readLfgMember(client: Client, serverId: string, userId: string, channelId: string) {
    return Effect.gen(function* () {
        const authority = yield* readSafetyAuthority(client, serverId, userId, { channelId, cached: true }),
            bits = yield* Effect.try({
                try: () =>
                    client.permissions.calculate({
                        guild: authority.guild,
                        member: authority.actor,
                        roles: authority.roles,
                        ...channelPermissionInput(authority),
                    }),
                catch: () => new SafetyPermissionError({ stage: "channel" }),
            }),
            canView = permissionBits.has(bits, "ViewChannel"),
            canReadHistory = permissionBits.has(bits, "ReadMessageHistory"),
            facts = memberFacts(authority.actor, serverId, userId)
        const member: ChannelMemberContext | undefined =
            facts && canView && canReadHistory ? { ...facts, canView, canReadHistory } : undefined
        return { authority, member }
    })
}

/**
 * Starts a full group or an early start by its host or a manager: creates the room, records it, limits visibility,
 * mentions the group once, updates the card and forgets the card from the open index. Shared by !lfg join, !lfg start
 * and a ✅ card reaction that fills the group
 */
export function startLfgGroup(
    store: LfgStore,
    rooms: VoiceRuntime,
    client: Client,
    source: LfgSource,
    userId: string,
    groupNo: number,
    options: { readonly allowEarly?: boolean } = {},
) {
    return Effect.gen(function* () {
        const serverId = source.serverId
        const member = lfgMemberActor(serverId, userId)
        const manage = (operation: LfgOperation, actor = member, managerAuthorized = false) =>
            store.manage({ ...source, actor, managerAuthorized, operation })
        const deleteChannel = (channelId: string) =>
            client.channels
                .delete(channelId, { auditReason: "Group room could not be recorded" })
                .pipe(Effect.catch(() => Effect.void))
        const refused = (result: LfgRefused) => ({
            ok: false as const,
            reason: result.reason,
            text: lfgRefusalText(result),
        })
        const preview = yield* store.query({ serverId, operation: { type: "start", groupNo } })
        if (preview.type !== "start" || !preview.group) return refused({ type: "refused", reason: "missing" })
        const group = preview.group,
            now = yield* Clock.currentTimeMillis
        let actor = member,
            managerAuthorized = false
        if (group.hostId !== userId && (group.memberIds.length < group.size || (lfgRoomAt(group) ?? now) > now)) {
            if (!options.allowEarly) return refused({ type: "refused", reason: "permission" })
            const read = yield* readServerManager(client, serverId, userId)
            if (!read.manager) return refused({ type: "refused", reason: "permission" })
            actor = read.actor
            managerAuthorized = true
        }
        if (!preview.generator) return refused({ type: "refused", reason: "generator" })
        const created = yield* createRoomChannel(
            client,
            serverId,
            preview.generator,
            visibleText(group.activity) || "Group room",
            group.size,
        )
        // An unrecorded room would never be cleaned up, so the new channel is removed when the backend refuses the start. A lost
        // answer, such as a timeout, may hide a start that recorded the room and closed the group, so it is settled by a read instead
        const result = yield* manage({ type: "start", groupNo, channelId: created.id }, actor, managerAuthorized).pipe(
            Effect.tapError((error) => (refusedStart(error) ? deleteChannel(created.id) : Effect.void)),
            Effect.catchIf(
                (error) => !refusedStart(error),
                () => Effect.succeed({ type: "unknown" as const }),
            ),
        )
        if (result.type === "unknown") {
            // The start is never sent again. A room NeonFlux could not check follows the voice room rules like a recorded one
            const recorded = yield* rooms.recordedRoom(created.id).pipe(Effect.catch(() => Effect.succeed(undefined)))
            if (recorded === null) {
                yield* deleteChannel(created.id)
                return {
                    ok: false as const,
                    reason: undefined,
                    text: `Group #${groupNo} may not have started, and its room was removed. Check !lfg list and start the group again if it is still open`,
                }
            }
            if (recorded) forgetLfgCard(client, serverId, group.messageId)
            yield* rooms.adopt(
                recorded ?? {
                    channelId: created.id,
                    ownerId: group.hostId,
                    generatorChannelId: preview.generator.channelId,
                    createdAt: yield* Clock.currentTimeMillis,
                },
                groupRoomGraceMs,
            )
            return {
                ok: true as const,
                text: recorded
                    ? `Group #${groupNo} started in ${format.channelMention(created.id)}, but NeonFlux could not finish inviting the group or locking access. Share the room directly`
                    : `NeonFlux could not confirm whether group #${groupNo} started, but its room ${format.channelMention(created.id)} is there. Check !lfg list before starting the group again`,
            }
        }
        if (result.type !== "started") {
            yield* deleteChannel(created.id)
            if (result.type === "refused" && result.reason === "missing")
                forgetLfgCard(client, serverId, group.messageId)
            return refused(result.type === "refused" ? result : { type: "refused", reason: "missing" })
        }
        forgetLfgCard(client, serverId, result.group.messageId)
        const roomId = result.room.channelId,
            memberIds = result.group.memberIds
        // A room that opens before the group's start time waits that much longer for its first member
        const early = Math.min(
            LFG_ROOM_LEAD_MINUTES * 60000,
            Math.max(0, (result.group.startsAt ?? now) - (yield* Clock.currentTimeMillis)),
        )
        const share = shareRoom(
            client,
            serverId,
            roomId,
            result.created ? (created.permissionOverwrites ?? []) : undefined,
            memberIds,
            result.created,
        ).pipe(
            Effect.as(undefined),
            Effect.catch((error) =>
                Effect.succeed(
                    nativeFix(error, roomId) ?? fixSentence({ permissions: ["ManageRoles"], channelId: roomId }),
                ),
            ),
        )
        // The room's card is posted beside the access of the group, which waits for its room
        const [problem] = yield* Effect.all(
            [share, result.created ? rooms.adopt(result.room, groupRoomGraceMs + early) : deleteChannel(created.id)],
            { concurrency: 2 },
        )
        yield* client.messages
            .send(
                result.group.channelId,
                {
                    content: `${memberIds.map(format.userMention).join(" ")} Your group for ${result.group.activity} is ready in ${format.channelMention(roomId)}`,
                    allowedMentions: { users: memberIds, roles: [], everyone: false, repliedUser: false },
                },
                { timeoutMs: 5000 },
            )
            .pipe(
                Effect.asVoid,
                Effect.catch((error) => warnFailure("A group could not be called to its room", error)),
            )
        yield* inGroup(
            client,
            serverId,
            groupNo,
            updateLfgCard(client, serverId, result.group, { state: "started", roomId }),
        )
        return {
            ok: true as const,
            text: `Group #${groupNo} started in ${format.channelMention(roomId)}${result.created ? "" : ", the host's room"}${problem ? `. Only the group should see it, but NeonFlux could not limit it: ${problem}` : ""}`,
        }
    })
}

/**
 * What follows the join that filled a group, and a full group whose start time came close: Its room opens, or the group waits until shortly
 * before its start time. A room that cannot open says why on the card, since a reaction gets no reply
 */
export function openFullLfgGroup(
    store: LfgStore,
    rooms: VoiceRuntime,
    client: Client,
    source: LfgSource,
    userId: string,
    group: LfgGroup,
) {
    return Effect.gen(function* () {
        const roomAt = lfgRoomAt(group)
        if (roomAt !== undefined && roomAt > (yield* Clock.currentTimeMillis))
            return `Group #${group.groupNo} is full. Its room opens ${at(roomAt)}`
        const started = yield* startLfgGroup(store, rooms, client, source, userId, group.groupNo).pipe(
            Effect.catch((error) =>
                warnFailure("A full group could not start", error).pipe(
                    Effect.as({ ok: false as const, reason: undefined, text: describe(error) }),
                ),
            ),
        )
        if (!started.ok && started.reason !== "missing")
            yield* updateLfgCard(client, source.serverId, group, {
                state: "open",
                problem: withPrefix(started.text, replyPrefix(source.serverId, source.serverId)),
            })
        return started.text
    })
}

/** Opens the room of a full group whose start time came close, on behalf of its host */
export const openDueLfgGroup = (
    store: LfgStore,
    rooms: VoiceRuntime,
    serverId: string,
    client: Client,
    group: LfgGroup,
) =>
    Clock.currentTimeMillis.pipe(
        Effect.flatMap((createdAt) =>
            openFullLfgGroup(
                store,
                rooms,
                client,
                { serverId, originServerId: serverId, messageId: group.messageId ?? group.channelId, createdAt },
                group.hostId,
                group,
            ),
        ),
        Effect.asVoid,
    )

export function handleLfgCommand(
    store: LfgStore | undefined,
    rooms: VoiceRuntime | undefined,
    config: BotConfig,
    command: LfgCommand | { error: string },
    context: BotEventContext<"messageCreate">,
) {
    const prefix = replyPrefix(config.serverId, context.message.guildId)
    const reply = (content: string) => replyText(context, withPrefix(content, prefix)),
        card = (value: Card) => replyCard(context, config.serverId, value)
    return Effect.gen(function* () {
        const { message, client } = context,
            serverId = config.serverId,
            userId = message.author.id
        if (message.guildId !== serverId) return
        if (!store || !rooms) {
            yield* reply(notSetUp("Looking for group"))
            return
        }
        if ("error" in command) {
            yield* reply(command.error)
            return
        }
        if (command.type === "help") {
            yield* card(commandHelp(prefix, "lfg", lfgHelp))
            return
        }
        const source: LfgSource = {
            serverId,
            originServerId: serverId,
            messageId: message.id,
            createdAt: yield* sourceTimestamp(message),
        }
        const member = lfgMemberActor(serverId, userId)
        const manage = (operation: LfgOperation, actor = member, managerAuthorized = false) =>
            store.manage({ ...source, actor, managerAuthorized, operation })
        // Posting and joining need the same access as ✅ on a card: Read access to the group channel and accepted server rules
        const asReader = (channelId: string | null | undefined, operation: LfgOperation) =>
            Effect.gen(function* () {
                if (!channelId) return yield* manage(operation)
                const { member: read } = yield* readLfgMember(client, serverId, userId, channelId)
                if (!read) return { type: "refused" as const, reason: "ineligible" as const }
                return yield* store.manage({
                    ...source,
                    actor: member,
                    managerAuthorized: false,
                    member: read,
                    operation,
                })
            })
        // Cancelling or starting another member's group needs a manager, read fresh only when the backend asks for it
        const asManager = (operation: LfgOperation) =>
            manage(operation).pipe(
                Effect.flatMap((result) =>
                    result.type !== "refused" || result.reason !== "permission"
                        ? Effect.succeed(result)
                        : readServerManager(client, serverId, userId).pipe(
                              Effect.flatMap((read) =>
                                  read.manager ? manage(operation, read.actor, true) : Effect.succeed(result),
                              ),
                          ),
                ),
            )

        if (command.type === "config" && !(yield* readServerManager(client, serverId, userId)).manager) {
            yield* reply(`Only ${managerRule} can see looking for group settings`)
            return
        }
        if (command.type === "list" || command.type === "config") {
            const key = pageKey(serverId, message, "lfg", "list"),
                next = command.type === "list" && command.next ? nextPosition<number>(key) : 1
            if (next === undefined) {
                yield* reply(noNextPage("!lfg list"))
                return
            }
            const found = yield* store.query({ serverId, operation: { type: "list" } })
            if (found.type !== "groups") return
            syncLfgCards(client, serverId, found.settings, found.groups, yield* Clock.currentTimeMillis)
            if (command.type === "config") {
                yield* card(settingsCard(found.settings, prefix, found.groups.length))
                return
            }
            // Groups that closed since the last page can shorten the list, so next shows its last page at most
            const groups = found.groups,
                pages = Math.max(1, Math.ceil(groups.length / GROUP_PAGE)),
                page = Math.min(next, pages)
            rememberPosition(key, page < pages ? page + 1 : undefined)
            yield* card({
                title: "Open groups",
                ...(groups.length
                    ? {
                          description: groups
                              .slice((page - 1) * GROUP_PAGE, page * GROUP_PAGE)
                              .map(
                                  (group) =>
                                      `**#${group.groupNo}** ${group.activity}, ${group.memberIds.length} of ${group.size}, hosted by ${format.userMention(group.hostId)}, ${group.startsAt === undefined ? "" : `starts ${at(group.startsAt)}, `}open until ${at(group.expiresAt)}`,
                              )
                              .join("\n"),
                          note: `Join one with ${code(`${prefix}lfg join <group>`)}`,
                          ...(page < pages ? { fields: [["Next", code(`${prefix}lfg list next`)] as const] } : {}),
                          footer: `${usage(groups.length, found.settings.serverGroups)} group${groups.length === 1 ? "" : "s"} open`,
                      }
                    : { description: `No open groups yet. Post one with ${code(`${prefix}lfg "activity" <size>`)}` }),
            })
            return
        }
        if (command.type === "config-set") {
            const channelId = command.patch.channelId ?? undefined
            const { authority, actor, manager } = yield* readServerManager(client, serverId, userId, channelId)
            if (!manager) {
                yield* reply(`Only ${managerRule} can change looking for group settings`)
                return
            }
            if (channelId) {
                const channel = authority.channel
                if (channel?.type !== ChannelType.Text && channel?.type !== ChannelType.Announcement) {
                    yield* reply("Choose a text or announcement channel of this server")
                    return
                }
                const bits = client.permissions.calculate({
                    guild: authority.guild,
                    member: authority.bot,
                    roles: authority.roles,
                    ...channelPermissionInput(authority),
                })
                if ((bits & posting) !== posting) {
                    yield* reply(fixSentence({ permissions: ["ViewChannel", "SendMessages"], channelId }))
                    return
                }
            }
            const saved = yield* manage({ type: "settings", patch: command.patch }, actor, true)
            if (saved.type === "settings") {
                rememberLfgChannel(client, serverId, saved.settings.channelId)
                yield* reply(settingsChange(command.patch, saved.settings))
            }
            return
        }
        if (command.type === "create") {
            const { type: _type, ...fields } = command
            // The channel is read only when this process has not seen it yet
            const index = lfgCardIndex(client, serverId)
            if (index.channel() === undefined) {
                const listed = yield* store.query({ serverId, operation: { type: "list" } })
                if (listed.type === "groups")
                    syncLfgCards(client, serverId, listed.settings, listed.groups, yield* Clock.currentTimeMillis)
            }
            const result = yield* asReader(index.channel(), { type: "create", ...fields })
            if (result.type === "refused") {
                yield* reply(lfgRefusalText(result))
                return
            }
            if (result.type !== "group") return
            const group = result.group
            const sent = yield* postCard(
                client,
                serverId,
                group.channelId,
                lfgCard(group, { state: "open" }, prefix),
            ).pipe(
                Effect.tap(() => belowPost(serverId, group.channelId)),
                Effect.map((value) => ({ id: value.id })),
                Effect.catch((error) => Effect.succeed({ error })),
            )
            // A group nobody can see is not left open
            if ("error" in sent) {
                yield* manage({ type: "cancel", groupNo: group.groupNo })
                yield* reply(
                    `Could not post the group in ${format.channelMention(group.channelId)}. ${nativeFix(sent.error, group.channelId) ?? fixSentence({ permissions: ["ViewChannel", "SendMessages"], channelId: group.channelId })}`,
                )
                return
            }
            yield* manage({ type: "card", groupNo: group.groupNo, messageId: sent.id })
            rememberLfgCard(client, serverId, sent.id, { groupNo: group.groupNo, channelId: group.channelId })
            yield* seedLfgReaction(client, { id: sent.id, channelId: group.channelId })
            yield* reply(
                `Group #${group.groupNo} posted in ${format.channelMention(group.channelId)}. Others join with \`!lfg join ${group.groupNo}\``,
            )
            return
        }
        const groupNo = command.groupNo
        if (command.type === "join" || command.type === "leave") {
            const channelId =
                command.type === "join"
                    ? yield* store
                          .query({ serverId, operation: { type: "start", groupNo } })
                          .pipe(Effect.map((found) => (found.type === "start" ? found.group?.channelId : undefined)))
                    : undefined
            const result = yield* inGroup(
                client,
                serverId,
                groupNo,
                asReader(channelId, { type: command.type, groupNo }).pipe(
                    Effect.tap((changed) =>
                        changed.type === "group"
                            ? updateLfgCard(client, serverId, changed.group, { state: "open" })
                            : Effect.void,
                    ),
                ),
            )
            if (result.type === "refused") {
                yield* reply(lfgRefusalText(result))
                return
            }
            if (result.type !== "group") return
            const group = result.group
            if (command.type === "leave") {
                // The reaction would go on saying the member is in. Without Manage messages it stays
                if (group.messageId)
                    yield* client.messages
                        .removeUserReaction({ id: group.messageId, channelId: group.channelId }, lfgJoinEmoji, userId, {
                            timeoutMs: 5000,
                        })
                        .pipe(Effect.catch(() => Effect.void))
                yield* reply(`You left group #${groupNo}`)
                return
            }
            if (group.memberIds.length < group.size) {
                yield* reply(`You joined group #${groupNo}, ${group.memberIds.length} of ${group.size} members`)
                return
            }
            yield* reply(yield* openFullLfgGroup(store, rooms, client, source, userId, group))
            return
        }
        if (command.type === "cancel") {
            const result = yield* asManager({ type: "cancel", groupNo })
            if (result.type === "refused") {
                yield* reply(lfgRefusalText(result))
                return
            }
            if (result.type !== "closed") return
            forgetLfgCard(client, serverId, result.group.messageId)
            yield* inGroup(
                client,
                serverId,
                groupNo,
                updateLfgCard(client, serverId, result.group, { state: "cancelled" }),
            )
            yield* reply(`Group #${groupNo} cancelled`)
            return
        }
        yield* reply((yield* startLfgGroup(store, rooms, client, source, userId, groupNo, { allowEarly: true })).text)
    }).pipe(
        Effect.catch((error) => reply(describe(error))),
        Effect.asVoid,
    )
}
