import { format, MessageType, permissionBits, type BotEventContext, type Message } from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"
import type { BotConfig } from "./config.ts"
import { replyPrefix, withPrefix } from "./general-settings.ts"
import { moderationActor } from "./moderation.ts"
import { ModerationStoreError, moderationErrorMessage, type ModerationStore } from "./moderation-store.ts"
import { nextPosition, noNextPage, pageKey, rememberPosition } from "./paging.ts"
import { labelList } from "./permission-fix.ts"
import { code, commandHelp, notSetUp, replyCard, replyText } from "./reply-style.ts"
import { reportHelp, reportUsage, type ReportCommand, type ReportTarget } from "./report-command.ts"
import { ReportStoreError, type ReportStore } from "./report-store.ts"
import { membersView, namedStaffRoles, reportChannelProblem, type ReportRuntime } from "./reports.ts"
import { sourceTimestamp } from "./responses.ts"
import { channelPermissionInput, readSafetyAuthority, SafetyPermissionError } from "./safety-permissions.ts"

const needed = ["ViewChannel", "SendMessages", "EmbedLinks", "ReadMessageHistory", "AddReactions"] as const
function describe(error: unknown) {
    if (error instanceof ModerationStoreError) return moderationErrorMessage(error)
    if (error instanceof ReportStoreError) {
        if (error.code === "REFUSED" && error.reason) return error.reason
        if (error.status === 403) return "Only moderation staff can manage reports. See !mod staff"
        return "Reports are unavailable right now. Try again shortly"
    }
    if (error instanceof SafetyPermissionError)
        return error.notFound
            ? "That channel was not found in this server"
            : "Current permissions could not be read. Try again shortly"
    return "The report command could not be completed"
}
const counted = (count: number) => (count === 100 ? "100 or more" : String(count))
/** The message a report command replies to, which may be anywhere Fluxer lets a reply point */
const repliedTo = (message: Message, serverId: string): ReportTarget | undefined =>
    message.type === MessageType.Reply && message.messageReference?.id
        ? {
              serverId,
              channelId: message.messageReference.channelId,
              messageId: message.messageReference.id,
          }
        : undefined

/**
 * Every !report. A report is answered by DM, and the staff forms in the channel like other staff commands. While the server takes no
 * reports nothing is hidden, and the command says so
 */
export function handleReportCommand(
    store: ReportStore | undefined,
    runtime: ReportRuntime | undefined,
    moderation: ModerationStore | undefined,
    config: BotConfig,
    command: ReportCommand | { error: string },
    context: BotEventContext<"messageCreate">,
) {
    const { message, client } = context,
        { serverId } = config,
        prefix = replyPrefix(serverId, message.guildId)
    const reply = (content: string) => replyText(context, withPrefix(content, prefix))
    return Effect.gen(function* () {
        if (!store || !runtime || !moderation) {
            yield* reply(notSetUp("Member reports"))
            return
        }
        const inServer = message.guildId === serverId
        if (!inServer) {
            if ("error" in command || command.type !== "report" || !command.target) {
                yield* reply(
                    "To report a message, send its link here with a reason. Copy the link from the message's menu",
                )
                return
            }
            yield* reply(
                yield* runtime.fromPrivate(message, command.target, command.reason, yield* sourceTimestamp(message)),
            )
            return
        }
        if ("error" in command) {
            yield* reply(command.error)
            return
        }
        if (command.type === "report") {
            // Unknown while the backend cannot answer. The command is hidden then too, since it may name someone
            const channelId = yield* runtime.channel.pipe(Effect.catch(() => Effect.succeed(undefined)))
            if (channelId === null) {
                yield* reply("This server takes no reports through NeonFlux")
                return
            }
            const target = command.target?.serverId === serverId ? command.target : repliedTo(message, serverId)
            yield* runtime.fromServer(message, target, command.reason, yield* sourceTimestamp(message))
            return
        }
        if (command.type === "help") {
            yield* replyCard(context, serverId, commandHelp(prefix, "report", `${reportHelp}\n${reportUsage}`))
            return
        }
        const authority = yield* readSafetyAuthority(
                client,
                serverId,
                message.author.id,
                command.type === "channel" && command.channelId ? { channelId: command.channelId } : {},
            ),
            actor = moderationActor(authority)
        if (command.type === "channel" || command.type === "limit") {
            if (!authority.isOwner && !authority.isAdmin) {
                yield* reply("Only the server owner or an administrator can change report settings")
                return
            }
            const channel = command.type === "channel" && command.channelId ? authority.channel : undefined
            if (channel) {
                const mention = format.channelMention(channel.id)
                const problem = reportChannelProblem(
                    channel,
                    serverId,
                    authority.roles,
                    mention,
                    yield* namedStaffRoles(moderation, serverId, authority),
                )
                if (problem) {
                    yield* reply(problem)
                    return
                }
                const missing = permissionBits.missing(
                    client.permissions.calculate({
                        guild: authority.guild,
                        member: authority.bot,
                        roles: authority.roles,
                        ...channelPermissionInput(authority),
                    }),
                    needed,
                )
                if (missing.length) {
                    yield* reply(`NeonFlux needs ${labelList(missing.map(permissionBits.label))} in ${mention}`)
                    return
                }
            }
            const result = yield* moderation.manage({
                serverId,
                actor,
                messageId: message.id,
                createdAt: yield* sourceTimestamp(message),
                operation: {
                    type: "settings",
                    patch:
                        command.type === "channel"
                            ? { reportChannelId: command.channelId }
                            : { reportHourlyLimit: command.limit },
                },
            })
            if (result.duplicate || result.type !== "settings") return
            if (command.type === "limit") {
                yield* reply(
                    `Members can now send ${command.limit} ${command.limit === 1 ? "report" : "reports"} per hour`,
                )
                return
            }
            yield* runtime.saved(command.channelId)
            if (command.channelId)
                yield* replyCard(context, serverId, {
                    title: "Reports are on",
                    fields: [
                        ["Reports go to", format.channelMention(command.channelId)],
                        [
                            "How members report",
                            `They reply to a message with ${code(`${prefix}report`)} and a reason, or send its link in a DM`,
                        ],
                        ...(result.settings.manualModerationEnabled
                            ? []
                            : [
                                  [
                                      "Still needed",
                                      `${code(`${prefix}mod module on`)}, so staff can delete messages and time members out from a report`,
                                  ] as const,
                              ]),
                    ],
                })
            else yield* reply("Reports are off")
            return
        }
        if (command.type === "status") {
            const result = yield* store.query({ serverId, operation: { type: "status", actor } })
            if (result.type !== "status") return
            // A channel chosen before the check knew member roles keeps working, and this is where staff learn of it
            const exposed = result.channelId
                ? membersView(
                      yield* client.channels.getOrFetch(result.channelId, { timeoutMs: 5000 }),
                      serverId,
                      authority.roles,
                      yield* namedStaffRoles(moderation, serverId, authority),
                  )
                : false
            yield* replyCard(context, serverId, {
                title: "Member reports",
                fields: [
                    [
                        "Staff channel",
                        result.channelId ? format.channelMention(result.channelId) : "None, so reports are off",
                    ],
                    ...(exposed
                        ? [
                              [
                                  "Problem",
                                  "Members who are not staff can read this channel, and a report names who sent it. Open it to staff roles only, or choose another one",
                              ] as const,
                          ]
                        : []),
                    ["Limit", `${result.hourlyLimit} per member and hour`],
                    ["Open", counted(result.open)],
                    ...(result.waiting
                        ? [
                              [
                                  "Not shown to staff yet",
                                  `${counted(result.waiting)}, because everyone can read the channel or NeonFlux cannot post there. They follow once that is fixed`,
                              ] as const,
                          ]
                        : []),
                    ["Blocked members", String(result.blocked)],
                ],
            })
            return
        }
        if (command.type === "blocks") {
            const key = pageKey(serverId, message, "report blocks"),
                after = command.next ? nextPosition<string>(key) : undefined
            if (command.next && after === undefined) {
                yield* reply(noNextPage(`${prefix}report blocks`))
                return
            }
            const result = yield* store.query({
                serverId,
                operation: { type: "blocks", actor, ...(after === undefined ? {} : { afterUserId: after }) },
            })
            if (result.type !== "blocks") return
            rememberPosition(key, result.nextAfterUserId)
            yield* replyCard(context, serverId, {
                title: "Blocked from reporting",
                description: result.userIds.map((id) => format.userMention(id)).join("\n") || "Nobody",
                fields: result.nextAfterUserId ? [["Next", code(`${prefix}report blocks next`)]] : [],
            })
            return
        }
        const result = yield* store.manage({
            serverId,
            operation: { type: command.type, userId: command.userId, actor },
        })
        if (result.type !== "block") return
        const member = format.userMention(result.userId)
        yield* reply(
            result.blocked
                ? `${member} ${result.changed ? "can no longer" : "already cannot"} report messages`
                : `${member} ${result.changed ? "can report messages again" : "was not blocked from reporting"}`,
        )
        return
    }).pipe(Effect.catch((error) => reply(describe(error))))
}
