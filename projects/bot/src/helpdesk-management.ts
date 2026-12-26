import { HELPDESK_ANSWER_LIMIT, HELPDESK_FORUM_LIMIT, type HelpDeskOperation } from "@neonflux/contracts/helpdesk"
import type { ModerationActor } from "@neonflux/contracts/shared"
import {
    permissionBits,
    ChannelType,
    format,
    isThreadChannel,
    Permissions,
    text,
    type BotEventContext,
    type Client,
} from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"
import { refusedReason } from "./backend-http.ts"
import type { BotConfig } from "./config.ts"
import { readServerManager, replyPrefix, withPrefix } from "./general-settings.ts"
import { answerHelp, helpDeskHelp, parseAnswerCommand, parseHelpDeskCommand } from "./helpdesk-command.ts"
import { HelpDeskStoreError, type HelpDeskStore } from "./helpdesk-store.ts"
import {
    ensureHelpDeskForumsTag,
    ensureHelpDeskTag,
    helpDeskThreadCap,
    type HelpDeskForum,
    type HelpDeskRuntime,
} from "./helpdesk-worker.ts"
import { nextPosition, noNextPage, pageKey, rememberPosition } from "./paging.ts"
import { fixSentence, hiddenChannel, nativeFix, permissionNames, sentenceList } from "./permission-fix.ts"
import { code, commandHelp, duration, notSetUp, onOff, replyCard, replyText, snippet, usage } from "./reply-style.ts"
import { sourceTimestamp } from "./responses.ts"
import {
    channelPermissionInput,
    readSafetyAuthority,
    SafetyPermissionError,
    type SafetyAuthority,
} from "./safety-permissions.ts"
import { readTicketAuthority, TicketPermissionError } from "./ticket-permissions.ts"
import { TicketStoreError, type TicketStore } from "./ticket-store.ts"
import { performTicketChain } from "./tickets.ts"

export { ensureHelpDeskForumsTag, ensureHelpDeskTag, type EnsureHelpDeskTagResult } from "./helpdesk-worker.ts"
export const helpDeskCommands = ["helpdesk", "answer", "solved", "escalate"]
/** The help desk's commands. !solved is a member command, and the others are staff commands */
export function handleHelpDeskInvocation(
    name: string,
    stores: { helpDesk?: HelpDeskStore | undefined; tickets?: TicketStore | undefined },
    runtime: HelpDeskRuntime | undefined,
    config: BotConfig,
    args: readonly string[],
    context: BotEventContext<"messageCreate">,
    source?: string,
) {
    return name === "helpdesk"
        ? handleHelpDeskCommand(stores.helpDesk, runtime, config, args, context, source)
        : name === "answer"
          ? handleAnswerCommand(stores.helpDesk, config, args, context)
          : name === "solved"
            ? handleSolvedCommand(runtime, config, context)
            : handleEscalateCommand(stores.tickets, runtime, config, args, context)
}

/** What the bot needs in a help desk forum: Greet posts, post answers and reminders, and tag and close posts */
const forumPermissions =
    Permissions.ViewChannel |
    Permissions.SendMessagesInThreads |
    Permissions.ReadMessageHistory |
    Permissions.ManageThreads
const staffPermissions = Permissions.Administrator | Permissions.ManageGuild | Permissions.ManageThreads
/** Saved answers on one page of !answer list */
const ANSWER_PAGE = 10
const missing = (required: bigint, bits: bigint) => permissionNames(required & ~bits)

function describe(error: unknown) {
    if (error instanceof HelpDeskStoreError) {
        if (error.status === 404) return "Nothing has that name. Check !helpdesk or !answer list"
        if (error.status === 429)
            return `That limit is reached: ${HELPDESK_FORUM_LIMIT} help desk forums or ${HELPDESK_ANSWER_LIMIT} saved answers. Remove one first`
        if (error.status === 409)
            return "That forum already uses the help desk, or the settings changed on the website while this command ran. Check !helpdesk"
        if (error.status === 403)
            return "Only the server owner or members with Manage community can change the help desk, and saved answers also accept Manage threads"
        if (error.status === 400) return "Check the help desk command values. Use !helpdesk help"
        return "The help desk is unavailable right now. Try again shortly"
    }
    if (error instanceof TicketStoreError) {
        const refused = refusedReason(error)
        if (refused) return refused
        if (error.status === 404) return "No ticket category has that name. Check !ticket categories"
        if (error.status === 429) return "The post's author already has three open tickets"
        if (error.status === 409) return "That ticket category is turned off"
        if (error.status === 403)
            return "Escalating needs tickets turned on and the server owner, an Administrator or a support role of that category"
        return "Tickets are unavailable right now. Try again shortly"
    }
    if (error instanceof TicketPermissionError && error.missing?.length)
        return fixSentence({ permissions: error.missing, channelId: error.channelId })
    if (error instanceof SafetyPermissionError || error instanceof TicketPermissionError)
        return "Current permissions could not be read. Try again shortly"
    return "The help desk command could not be completed"
}
const reply = (context: BotEventContext<"messageCreate">, config: BotConfig, content: string) =>
    replyText(context, withPrefix(content, replyPrefix(config.serverId, context.message.guildId)))

/** Help desk staff: The server owner, Administrator, Manage community or Manage threads, read in the command's channel */
function staff(client: Client, authority: SafetyAuthority) {
    return (
        authority.isOwner ||
        (client.permissions.calculate({
            guild: authority.guild,
            member: authority.actor,
            roles: authority.roles,
            ...channelPermissionInput(authority),
        }) &
            staffPermissions) !==
            0n
    )
}
const botBits = (client: Client, authority: SafetyAuthority) =>
    client.permissions.calculate({
        guild: authority.guild,
        member: authority.bot,
        roles: authority.roles,
        ...channelPermissionInput(authority),
    })
const settingsUnavailable = "Help desk settings are unavailable right now. Try again shortly"
/** The help post a command was sent in, when it is a thread of a help desk forum, or unknown while the settings cannot be read */
const helpPost = (runtime: HelpDeskRuntime, authority: SafetyAuthority) =>
    runtime.current.pipe(
        Effect.map((settings) => {
            const thread = authority.channel,
                forum = authority.parentChannel
            if (!settings) return "unknown" as const
            return thread && isThreadChannel(thread) && forum && settings.forumIds.includes(forum.id)
                ? { thread, forum, settings }
                : undefined
        }),
    )

function handleHelpDeskCommand(
    store: HelpDeskStore | undefined,
    runtime: HelpDeskRuntime | undefined,
    config: BotConfig,
    args: readonly string[],
    context: BotEventContext<"messageCreate">,
    source?: string,
) {
    return Effect.gen(function* () {
        const { message, client } = context,
            serverId = config.serverId
        if (message.guildId !== serverId) return
        if (!store || !runtime) {
            yield* reply(context, config, notSetUp("Help desk"))
            return
        }
        const command = parseHelpDeskCommand(args, source)
        if ("error" in command) {
            yield* reply(context, config, command.error)
            return
        }
        if (command.type === "help") {
            yield* replyCard(
                context,
                serverId,
                commandHelp(replyPrefix(serverId, message.guildId), "helpdesk", helpDeskHelp),
            )
            return
        }
        const channelId =
            command.type === "forum" && command.add
                ? command.channelId
                : command.type === "guard"
                  ? (command.channelId ?? undefined)
                  : undefined
        const { authority, actor, manager } = yield* readServerManager(client, serverId, message.author.id, channelId)
        if (!manager) {
            yield* reply(
                context,
                config,
                "Only the server owner or members with Manage community can change the help desk",
            )
            return
        }
        if (command.type === "status") {
            const settings = yield* runtime.current
            if (!settings) {
                yield* reply(context, config, settingsUnavailable)
                return
            }
            const active = yield* client.threads.fetchActive(serverId, { timeoutMs: 10000 }).pipe(
                Effect.map((threads) => `${threads.length} of ${helpDeskThreadCap}`),
                Effect.catch(() => Effect.succeed("Could not be read")),
            )
            const prefix = replyPrefix(serverId, message.guildId)
            yield* replyCard(context, serverId, {
                title: "Help desk",
                fields: [
                    [
                        "Forums",
                        settings.forumIds.map((id) => format.channelMention(id)).join(", ") ||
                            `None. Add one with ${code(`${prefix}helpdesk forum add #forum`)}`,
                    ],
                    ["Greeting", settings.greeting ?? "Off"],
                    ["Solved tag", settings.solvedTag],
                    [
                        "Reply reminder",
                        settings.nudgeHours === null
                            ? "Off"
                            : `After ${duration(settings.nudgeHours * 3600)} without a reply`,
                    ],
                    [
                        "Thread warnings",
                        settings.guardChannelId ? `In ${format.channelMention(settings.guardChannelId)}` : "Off",
                    ],
                    ["Default auto-archive", onOff(settings.autoArchive)],
                    ["Active threads", active],
                ],
            })
            return
        }
        const bits = botBits(client, authority)
        if (command.type === "forum" && command.add) {
            if (authority.channel?.type !== ChannelType.Forum && authority.channel?.type !== ChannelType.Media) {
                yield* reply(context, config, "Choose a forum or media channel of this server")
                return
            }
            const lacking = missing(forumPermissions, bits)
            if (lacking.length) {
                yield* reply(context, config, fixSentence({ permissions: lacking, channelId: command.channelId }))
                return
            }
        }
        if (command.type === "guard" && command.channelId) {
            if (authority.channel?.type !== ChannelType.Text && authority.channel?.type !== ChannelType.Announcement) {
                yield* reply(context, config, "Choose a text or announcement channel for the warnings")
                return
            }
            const lacking = missing(Permissions.ViewChannel | Permissions.SendMessages, bits)
            if (lacking.length) {
                yield* reply(context, config, fixSentence({ permissions: lacking, channelId: command.channelId }))
                return
            }
        }
        if (
            command.type === "archive" &&
            command.enabled &&
            !permissionBits.has(authority.botServerPermissions, "ManageThreads")
        ) {
            yield* reply(context, config, fixSentence({ permissions: ["ManageThreads"] }))
            return
        }
        const operation: HelpDeskOperation =
            command.type === "forum"
                ? { type: command.add ? "forum-add" : "forum-remove", channelId: command.channelId }
                : command.type === "greeting"
                  ? { type: "settings", greeting: command.text }
                  : command.type === "tag"
                    ? { type: "settings", solvedTag: command.name }
                    : command.type === "nudge"
                      ? { type: "settings", nudgeHours: command.hours }
                      : command.type === "guard"
                        ? { type: "settings", guardChannelId: command.channelId }
                        : { type: "settings", autoArchive: command.enabled }
        const createdAt = yield* sourceTimestamp(message)
        const result = yield* store.manage({
            serverId,
            originServerId: serverId,
            messageId: message.id,
            createdAt,
            actor,
            authorized: "manager",
            operation,
        })
        if (result.type !== "settings")
            return yield* Effect.fail(new HelpDeskStoreError({ operation: "manage", status: null }))
        yield* runtime.saved(result.settings)
        const prefix = replyPrefix(serverId, message.guildId)
        let summary: string
        if (command.type === "forum" && command.add) {
            const ensured = yield* ensureHelpDeskTag(
                client,
                authority.channel as HelpDeskForum,
                result.settings.solvedTag,
                prefix,
            )
            summary =
                ensured.status === "exists"
                    ? `${format.channelMention(command.channelId)} now uses the help desk`
                    : ensured.status === "created"
                      ? `${format.channelMention(command.channelId)} now uses the help desk, and NeonFlux added the ${result.settings.solvedTag} tag there`
                      : `${format.channelMention(command.channelId)} now uses the help desk. ${ensured.note}`
        } else if (command.type === "tag") {
            const ensured = yield* ensureHelpDeskForumsTag(
                client,
                result.settings.forumIds,
                result.settings.solvedTag,
                prefix,
            )
            summary = [
                `Solved posts now get the ${result.settings.solvedTag} tag`,
                ...(ensured.created.length
                    ? [`NeonFlux added it in ${sentenceList(ensured.created.map(format.channelMention))}`]
                    : []),
                ...ensured.notes,
            ].join(". ")
        } else {
            summary =
                command.type === "forum"
                    ? `${format.channelMention(command.channelId)} no longer uses the help desk`
                    : command.type === "greeting"
                      ? command.text === null
                          ? "The help desk greeting is off"
                          : `New help posts now get this greeting: ${command.text}`
                      : command.type === "nudge"
                        ? command.hours === null
                            ? "Reply reminders are off"
                            : `Authors now get one reminder after ${duration(command.hours * 3600)} without a reply`
                        : command.type === "guard"
                          ? command.channelId === null
                              ? "Thread warnings are off"
                              : `Thread warnings now post in ${format.channelMention(command.channelId)}`
                          : `Help threads ${command.enabled ? "now get" : "no longer get"} their channel's default auto-archive time`
        }
        // One line names the change. It can quote the greeting or tag, so it is sent as it is
        yield* replyText(context, summary)
    }).pipe(
        Effect.catch((error) => {
            const command = parseHelpDeskCommand(args),
                named = "channelId" in command ? command.channelId : null
            return reply(
                context,
                config,
                named && error instanceof SafetyPermissionError && error.operation === "channel" && error.notFound
                    ? hiddenChannel(named)
                    : describe(error),
            )
        }),
        Effect.asVoid,
    )
}

function handleAnswerCommand(
    store: HelpDeskStore | undefined,
    config: BotConfig,
    args: readonly string[],
    context: BotEventContext<"messageCreate">,
) {
    return Effect.gen(function* () {
        const { message, client } = context,
            serverId = config.serverId
        if (message.guildId !== serverId) return
        if (!store) {
            yield* reply(context, config, notSetUp("Help desk"))
            return
        }
        const command = parseAnswerCommand(args)
        if ("error" in command) {
            yield* reply(context, config, command.error)
            return
        }
        if (command.type === "help") {
            yield* replyCard(
                context,
                serverId,
                commandHelp(replyPrefix(serverId, message.guildId), "answer", answerHelp),
            )
            return
        }
        const authority = yield* readSafetyAuthority(client, serverId, message.author.id, {
            channelId: message.channelId,
        })
        if (!staff(client, authority)) {
            yield* reply(
                context,
                config,
                "Only help desk staff can use saved answers: The server owner, Administrator, Manage community or Manage threads",
            )
            return
        }
        if (command.type === "list") {
            const key = pageKey(serverId, message, "answer", "list"),
                next = command.next ? nextPosition<number>(key) : 1
            if (next === undefined) {
                yield* reply(context, config, noNextPage("!answer list"))
                return
            }
            // Answers removed since the last page can shorten the list, so next shows its last page at most
            const { answers } = yield* store.answers({ serverId }),
                pages = Math.max(1, Math.ceil(answers.length / ANSWER_PAGE)),
                page = Math.min(next, pages)
            rememberPosition(key, page < pages ? page + 1 : undefined)
            const prefix = replyPrefix(serverId, message.guildId)
            yield* replyCard(
                context,
                serverId,
                answers.length
                    ? {
                          title: "Saved answers",
                          description: answers
                              .slice((page - 1) * ANSWER_PAGE, page * ANSWER_PAGE)
                              .map((answer) => `**${answer.name}** ${snippet(answer.title, 80)}`)
                              .join("\n"),
                          note: `Post one with ${code(`${prefix}answer <name>`)}`,
                          ...(page < pages ? { fields: [["Next", code(`${prefix}answer list next`)] as const] } : {}),
                          footer: `${usage(answers.length, HELPDESK_ANSWER_LIMIT)} answer${answers.length === 1 ? "" : "s"} saved`,
                      }
                    : {
                          title: "Saved answers",
                          description: `No saved answers yet. Add one with ${code(`${prefix}answer set <name> "title" "text"`)}`,
                      },
            )
            return
        }
        if (command.type === "post") {
            const answer = (yield* store.answers({ serverId, name: command.name })).answers[0]
            if (!answer) {
                yield* reply(context, config, `No saved answer is named ${command.name}. Check !answer list`)
                return
            }
            yield* Effect.forEach(
                text.split(`**${answer.title}**\n${answer.content}`, { maxLength: 2000 }),
                (content) => client.messages.send(message.channelId, { content }, { timeoutMs: 5000 }),
                { discard: true },
            ).pipe(
                Effect.catch((error) =>
                    reply(
                        context,
                        config,
                        nativeFix(error, message.channelId) ?? "The answer could not be posted here",
                    ),
                ),
            )
            return
        }
        const createdAt = yield* sourceTimestamp(message)
        const actor: ModerationActor = {
            originServerId: serverId,
            userId: message.author.id,
            roleIds: authority.roleIds,
            isOwner: authority.isOwner,
            isAdministrator: authority.isAdmin,
            nativePermissionAuthorized: true,
        }
        yield* store.manage({
            serverId,
            originServerId: serverId,
            messageId: message.id,
            createdAt,
            actor,
            authorized: "staff",
            operation:
                command.type === "set"
                    ? { type: "answer-set", name: command.name, title: command.title, content: command.content }
                    : { type: "answer-remove", name: command.name },
        })
        yield* reply(
            context,
            config,
            command.type === "set"
                ? `Answer ${command.name} saved. Post it with ${code(`!answer ${command.name}`)}`
                : `Answer ${command.name} removed`,
        )
    }).pipe(
        Effect.catch((error) => reply(context, config, describe(error))),
        Effect.asVoid,
    )
}

/** !solved in a help post: The author or help desk staff tag it with the solved tag and close it */
function handleSolvedCommand(
    runtime: HelpDeskRuntime | undefined,
    config: BotConfig,
    context: BotEventContext<"messageCreate">,
) {
    return Effect.gen(function* () {
        const { message, client } = context,
            serverId = config.serverId
        if (message.guildId !== serverId || !runtime) return
        const authority = yield* readSafetyAuthority(client, serverId, message.author.id, {
            channelId: message.channelId,
        })
        const post = yield* helpPost(runtime, authority)
        if (!post || post === "unknown") {
            yield* reply(context, config, post ? settingsUnavailable : "Use !solved in a post of a help desk forum")
            return
        }
        const { thread, forum, settings } = post
        if (message.author.id !== thread.ownerId && !staff(client, authority)) {
            yield* reply(context, config, "Only the post's author or help desk staff can mark it solved")
            return
        }
        const tags = "availableTags" in forum ? (forum.availableTags ?? []) : []
        const tag =
            tags.find((tag) => tag.name === settings.solvedTag) ??
            tags.find((tag) => tag.name.toLowerCase() === settings.solvedTag.toLowerCase())
        if (!tag) {
            yield* reply(
                context,
                config,
                `${format.channelMention(forum.id)} has no tag named ${settings.solvedTag}. Add it in the forum's settings, or choose another with !helpdesk tag "name"`,
            )
            return
        }
        const lacking = missing(forumPermissions, botBits(client, authority))
        if (lacking.length) {
            yield* reply(context, config, fixSentence({ permissions: lacking, channelId: forum.id }))
            return
        }
        // A post carries at most five tags, so a full post keeps its first four beside the solved tag
        const applied = "appliedTagIds" in thread ? (thread.appliedTagIds ?? []) : []
        const appliedTagIds = applied.includes(tag.id) ? applied : [...applied.slice(0, 4), tag.id]
        // Any message unarchives a post, so the reply comes before the post is closed
        yield* reply(context, config, "Marked as solved and closed. Send a message here to reopen it")
        yield* client.threads
            .edit(thread.id, { appliedTagIds, archived: true }, { timeoutMs: 5000 })
            .pipe(
                Effect.catch((error) =>
                    reply(
                        context,
                        config,
                        nativeFix(error, forum.id) ??
                            "The post could not be closed. Check NeonFlux's Manage threads permission in this forum",
                    ),
                ),
            )
    }).pipe(
        Effect.catch((error) => reply(context, config, describe(error))),
        Effect.asVoid,
    )
}

/** !escalate <category> in a help post: Staff open a ticket for the post's author through the ticket path, linking back to the post */
function handleEscalateCommand(
    tickets: TicketStore | undefined,
    runtime: HelpDeskRuntime | undefined,
    config: BotConfig,
    args: readonly string[],
    context: BotEventContext<"messageCreate">,
) {
    return Effect.gen(function* () {
        const { message, client } = context,
            serverId = config.serverId
        if (message.guildId !== serverId || !runtime) return
        if (!tickets) {
            yield* reply(context, config, notSetUp("Tickets"))
            return
        }
        if (args.length !== 1) {
            yield* reply(context, config, "Use !escalate <ticket-category> in a help post")
            return
        }
        const authority = yield* readSafetyAuthority(client, serverId, message.author.id, {
            channelId: message.channelId,
        })
        const post = yield* helpPost(runtime, authority)
        if (post === "unknown") {
            yield* reply(context, config, settingsUnavailable)
            return
        }
        if (!post) {
            yield* reply(context, config, "Use !escalate in a post of a help desk forum")
            return
        }
        const requester = yield* client.members
            .fetch({ guildId: serverId, userId: post.thread.ownerId }, { timeoutMs: 5000 })
            .pipe(Effect.catch(() => Effect.succeed(undefined)))
        if (!requester || requester.isBot) {
            yield* reply(context, config, "The post's author is no longer a member of this server")
            return
        }
        const facts = yield* readTicketAuthority(client, serverId, message.author.id, {
            botPermission: Permissions.ManageChannels | Permissions.ManageRoles,
        })
        const createdAt = yield* sourceTimestamp(message)
        const result = yield* tickets.manage({
            serverId,
            context: facts.context,
            messageId: message.id,
            createdAt,
            operation: {
                type: "escalate",
                categoryName: args[0]!.toLowerCase(),
                requesterId: requester.userId,
                requesterJoinedAt: requester.joinedAt,
                postId: post.thread.id,
            },
        })
        if (result.duplicate || result.type !== "ticket" || !result.grant) return
        // The first step creates the channel, and the second posts the introduction that links back to this post
        const created = (yield* performTicketChain(tickets, serverId, client, result.grant))[0]
        const channelId = created?.outcome === "succeeded" ? created.channelId : undefined
        if (!channelId) {
            yield* reply(
                context,
                config,
                `Ticket #${result.ticket.ticketNo} could not be created. Check \`!ticket show ${result.ticket.ticketNo}\``,
            )
            return
        }
        // The reply notifies only the post's author, so they find their ticket
        yield* context.reply({
            content: `This post continues in ticket #${result.ticket.ticketNo}, ${format.channelMention(channelId)}. ${format.userMention(requester.userId)} can reply there`,
            allowedMentions: { users: [requester.userId], roles: [], everyone: false, repliedUser: false },
        })
    }).pipe(
        Effect.catch((error) => reply(context, config, describe(error))),
        Effect.asVoid,
    )
}
