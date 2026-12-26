import type { ModerationActionInput } from "@neonflux/contracts/moderation"
import {
    REPORT_CASES_COUNTED,
    REPORT_QUOTE_LENGTH,
    REPORT_REASON_LENGTH,
    REPORT_TIMEOUT_SECONDS,
    REPORT_WAITING_PAGE,
    type Report,
    type ReportRefusal,
} from "@neonflux/contracts/reports"
import {
    calculatePermissionsForRoles,
    ChannelType,
    format,
    ignoreNotFound,
    links,
    MessageType,
    notFoundToUndefined,
    permissionBits,
    Permissions,
    reactions,
    snowflakes,
    text,
    type Client,
    type GuildChannel,
    type GuildRole,
    type Message,
    type MessageReaction,
} from "@neontechspace/fluxerly/effect"
import { Clock, Context, Data, Effect, Scope, Semaphore } from "effect"
import { actionPermission } from "./action-executor.ts"
import type { BotConfig } from "./config.ts"
import { contained, forkContained, passingNote, warnFailure } from "./contained.ts"
import { replyPrefix, serverReplyStyle, withPrefix } from "./general-settings.ts"
import { privateChannel } from "./lockdown-permissions.ts"
import { readNativeMember } from "./member-evidence.ts"
import { messageRevisionsOf } from "./message-revisions.ts"
import { actionContext, moderationActor, moderationFix, performActionGrant } from "./moderation.ts"
import { ModerationStoreError, moderationErrorMessage, type ModerationStore } from "./moderation-store.ts"
import { ago, code, duration, NO_MENTIONS, renderCard, type Card } from "./reply-style.ts"
import { REPORT_AUDIT_REASON, reportUsage, type ReportTarget } from "./report-command.ts"
import { ReportStoreError, type ReportStore } from "./report-store.ts"
import { channelPermissionInput, readSafetyAuthority, type SafetyAuthority } from "./safety-permissions.ts"
import { serverLabel, serverText } from "./server-scope.ts"

/** The reactions of a report card, in the order the bot adds them */
export const REPORT_EMOJI = { delete: "🗑️", timeout: "⏳", handled: "✅" } as const
type CardAction = keyof typeof REPORT_EMOJI
const cardActions = Object.keys(REPORT_EMOJI) as CardAction[]
/** How long a note in a channel stays before NeonFlux deletes it */
export const reportNoteMs = 10000
/** Members with one of these run the server, so a report about them does not go to the staff channel they can read */
const staffPermissions =
    Permissions.Administrator |
    Permissions.ManageGuild |
    Permissions.ManageMessages |
    Permissions.ModerateMembers |
    Permissions.KickMembers |
    Permissions.BanMembers

/** A report that stops with a sentence for the member who sent it, or an action with one for staff */
class ReportHandlingError extends Data.TaggedError("ReportHandlingError")<{ readonly said: string }> {}
const stop = (said: string) => Effect.fail(new ReportHandlingError({ said }))

const refusals: Record<ReportRefusal, (limit: number, nextAt?: number) => string> = {
    off: () => "This server takes no reports through NeonFlux",
    blocked: () => "Staff turned reports off for you. Ask them if you think that is a mistake",
    limit: (limit, nextAt) =>
        `You can send ${limit} ${limit === 1 ? "report" : "reports"} per hour. ${nextAt ? `The next one works ${ago(nextAt)}` : "Try again later"}`,
    repeated: () => "You already reported that message, and staff have it",
    self: () => "That is your own message. You can delete it yourself",
    staff: () =>
        "That message is by a member of staff, who could read your report. Tell the server owner or another member of staff directly",
    unavailable: () => "You can't send reports right now",
}
/** Whether everyone on the server can read a channel, which is no place to show who sent a report */
export const everyoneViews = (channel: GuildChannel, serverId: string, roles: readonly GuildRole[]) =>
    permissionBits.has(
        calculatePermissionsForRoles({ guild: { id: serverId }, roles, roleIds: [], channel }),
        "ViewChannel",
    )

const quoted = (content: string) =>
    format
        .escapeMarkdown(content)
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n")
/**
 * Whether members who are not staff can read a channel, as a lockdown decides it. Many servers hide channels from everyone and open them to a
 * member role, so a look at the everyone role alone misses that. The roles of !mod staff count as staff, also without permissions of their own
 */
export const membersView = (
    channel: GuildChannel,
    serverId: string,
    roles: readonly GuildRole[],
    staffRoleIds: readonly string[],
) => !privateChannel(channel, serverId, roles, staffRoleIds)
/** Every role !mod staff names, which one more read of the settings tells. A failed read leaves only the roles with staff permissions */
export const namedStaffRoles = (moderation: ModerationStore, serverId: string, authority: SafetyAuthority) =>
    moderation.query({ serverId, actor: moderationActor(authority), operation: { type: "settings" } }).pipe(
        Effect.map((result) =>
            result.type === "settings" ? [...new Set(Object.values(result.settings.staffRoleIds).flat())] : [],
        ),
        Effect.orElseSucceed((): string[] => []),
    )
/** Why a channel cannot take reports, as a sentence for whoever chose it, or undefined when it can. name is how they know the channel */
export const reportChannelProblem = (
    channel: GuildChannel,
    serverId: string,
    roles: readonly GuildRole[],
    name: string,
    staffRoleIds: readonly string[] = [],
) =>
    channel.type !== ChannelType.Text
        ? "Choose a text channel of this server"
        : everyoneViews(channel, serverId, roles)
          ? `Everyone can read ${name}, and a report names who sent it. Choose a channel only staff can read`
          : membersView(channel, serverId, roles, staffRoleIds)
            ? `Members who are not staff can read ${name}, and a report names who sent it. Choose a channel only staff can read, or name the role that may read it with !mod staff moderation @role`
            : undefined

/** The staff card, for a channel that only staff can read, since it names who reported */
export function reportCard(report: Report, serverId: string): Card {
    const done = [
        ...(report.deleteCaseNo ? [`Message deleted, case #${report.deleteCaseNo}`] : []),
        ...(report.timeoutCaseNo
            ? [`Author timed out for ${duration(REPORT_TIMEOUT_SECONDS)}, case #${report.timeoutCaseNo}`]
            : []),
        ...(report.handledBy ? [`Handled by ${format.userMention(report.handledBy)}`] : []),
    ]
    const more = report.count - report.reporters.length,
        author = format.userMention(report.authorId)
    return {
        title: `Report #${report.reportNo}${report.handledBy ? ", handled" : ""}`,
        description: report.content ? quoted(report.content) : "The message has no text",
        fields: [
            [
                "Message",
                `${links.message(
                    { id: report.messageId, channelId: report.channelId },
                    { id: report.channelId, guildId: serverId },
                )}${report.attachments ? `, ${report.attachments} ${report.attachments === 1 ? "file" : "files"}` : ""}`,
            ],
            [
                "Author",
                report.author === "webhook" ? "A webhook" : report.author === "bot" ? `${author}, a bot` : author,
            ],
            [
                report.count === 1 ? "Reported by" : `Reported by ${report.count} members`,
                [
                    ...report.reporters.map(
                        (entry) =>
                            `${format.userMention(entry.reporterId)} ${ago(entry.createdAt)}${entry.reason ? `: ${format.escapeMarkdown(entry.reason)}` : ""}`,
                    ),
                    ...(more > 0 ? [`and ${more} more`] : []),
                ].join("\n") || "Members who deleted their data",
            ],
            ...(report.author === "webhook"
                ? []
                : [
                      [
                          "Earlier cases",
                          report.cases
                              ? `${report.cases}${report.cases === REPORT_CASES_COUNTED ? " or more" : ""}, see ${code(`${replyPrefix(serverId, serverId)}cases ${report.authorId}`)}`
                              : "None",
                      ] as const,
                  ]),
            ...(done.length ? [["Done", done.join("\n")] as const] : []),
        ],
        footer: `${REPORT_EMOJI.delete} deletes the message, ${REPORT_EMOJI.timeout} times the author out for ${duration(REPORT_TIMEOUT_SECONDS)}, ${REPORT_EMOJI.handled} marks this handled`,
    }
}

/** How much of the message and of each reason a card shows, tried in this order until the card is one message */
const CARD_LENGTHS = [
    [REPORT_QUOTE_LENGTH, REPORT_REASON_LENGTH],
    [600, 120],
    [300, 60],
    [100, 30],
] as const
/** A report's card as the one message it is edited and reacted to as. Text replies hold less than embeds, so a long card gets shorter quotes */
export function reportCardBody(report: Report, serverId: string, style = serverReplyStyle(serverId)) {
    let shown: ReturnType<typeof renderCard> = []
    for (const [quote, reason] of CARD_LENGTHS) {
        const shorter = {
            ...report,
            content: text.truncate(report.content, { maxLength: quote }),
            reporters: report.reporters.map((entry) => ({
                ...entry,
                reason: text.truncate(entry.reason, { maxLength: reason }),
            })),
        }
        shown = renderCard(reportCard(shorter, serverId), style)
        if (shown.length === 1) break
    }
    return shown[0]!
}

export type ReportRuntime = ReturnType<typeof createReportRuntime>
/** Each running server's reports, so a change of the staff channel on the dashboard reaches them */
export const reportRuntimes = new Map<string, ReportRuntime>()

/**
 * Member reports of one server: Taking a report, its staff card and the card's reactions. The staff channel is read once, at the first
 * report or the first reaction with one of the card's emoji, and then kept. Reports and reactions of a server run one at a time, so two
 * reports of one message make one card and two staff members never act twice
 */
export function createReportRuntime(store: ReportStore, moderation: ModerationStore | undefined, config: BotConfig) {
    const { serverId } = config,
        lock = Semaphore.makeUnsafe(1)
    // held says that a report waits for its card, which the first read of the channel tells and every failed post sets
    let held = false,
        channelId: string | null | undefined,
        client: Client | undefined,
        scope: Scope.Scope | undefined,
        services: Context.Context<never> | undefined

    const readChannel = Effect.gen(function* () {
        if (channelId !== undefined) return channelId
        const result = yield* store.query({ serverId, operation: { type: "channel" } })
        if (result.type !== "channel") return null
        held = result.waiting
        return (channelId = result.channelId)
    })
    /** A short note in a channel, which NeonFlux deletes again */
    const note = (native: Client, target: string, content: string) =>
        passingNote(native, target, { content, allowedMentions: NO_MENTIONS }, reportNoteMs, scope, services)
    /**
     * Answers a member by DM. Closed DMs leave a note in the channel, which says only that something waits for them, since everyone there
     * can read it
     */
    const tell = (native: Client, userId: string, content: string, fallbackId: string | undefined, sent: boolean) =>
        Effect.gen(function* () {
            const label = config.scope?.mode === "multi" ? yield* serverLabel(native, serverId) : undefined
            yield* native.directMessages.send(
                userId,
                { content: label ? serverText(content, label) : content, allowedMentions: NO_MENTIONS },
                { timeoutMs: 5000 },
            )
        }).pipe(
            Effect.catch((error) =>
                fallbackId === undefined
                    ? Effect.fail(error)
                    : note(
                          native,
                          fallbackId,
                          `${format.userMention(userId)} ${sent ? "Done, thank you" : "That did not work"}. Allow DMs from this server to read more`,
                      ),
            ),
            (work) => contained(work, "A member could not be told about their report"),
        )
    /** Takes a member's command out of the channel before anyone reads it, and keeps its deletion out of message logs. Answers whether it is gone */
    const hide = (native: Client, message: Pick<Message, "id" | "channelId">) =>
        Effect.suspend(() => {
            messageRevisionsOf(native).conceal(message.id)
            return native.messages
                .delete(
                    { id: message.id, channelId: message.channelId },
                    { timeoutMs: 5000, auditReason: REPORT_AUDIT_REASON },
                )
                .pipe(
                    ignoreNotFound(),
                    Effect.as(true),
                    Effect.catch((error) =>
                        warnFailure("A report command could not be deleted", error).pipe(Effect.as(false)),
                    ),
                )
        })

    /** The staff channel's ID while only staff can read it, from the SDK's cache. Undefined while everyone can, or reports are off */
    const privateStaffChannel = (native: Client) =>
        Effect.gen(function* () {
            const staffId = yield* readChannel
            if (staffId === null) return undefined
            const channel = yield* native.channels.getOrFetch(staffId, { timeoutMs: 5000 }),
                roles = yield* native.roles.getAllOrFetch(serverId)
            return everyoneViews(channel, serverId, roles) ? undefined : staffId
        })
    /** Keeps a report for a later card. A card it had does not name the newest reporter, so a new one replaces it then */
    const wait = (report: Report) =>
        Effect.suspend(() => {
            held = true
            return report.cardId
                ? store.manage({ serverId, operation: { type: "card", reportNo: report.reportNo, card: null } })
                : Effect.void
        })
    /**
     * Posts a report's card, or brings the one it has up to date, and answers whether staff can see the report now. A card staff deleted, or
     * one in an earlier staff channel, is posted again. news marks a reporter the card does not name yet. While everyone can read the
     * channel no name goes there, and the report waits until the channel is private or another one is chosen
     */
    const show = (native: Client, report: Report, news: boolean) =>
        Effect.gen(function* () {
            const staffId = yield* privateStaffChannel(native)
            const content = { ...reportCardBody(report, serverId), allowedMentions: NO_MENTIONS }
            if (report.cardId && (news ? report.cardChannelId === staffId : report.cardChannelId === channelId)) {
                const edited = yield* native.messages
                    .edit({ id: report.cardId, channelId: report.cardChannelId }, content, { timeoutMs: 5000 })
                    .pipe(notFoundToUndefined("message"))
                if (edited) return true
            }
            if (staffId === undefined) {
                yield* wait(report)
                return false
            }
            const card = yield* native.messages.send(staffId, content, { timeoutMs: 5000 })
            yield* store.manage({
                serverId,
                operation: {
                    type: "card",
                    reportNo: report.reportNo,
                    card: { channelId: staffId, messageId: card.id },
                },
            })
            for (const action of cardActions)
                yield* contained(
                    native.messages.addReaction(card, REPORT_EMOJI[action], { timeoutMs: 5000 }),
                    "A report card's reaction could not be added",
                )
            return true
        })
    /** Posts the cards of waiting reports once staff alone can read the channel again. Costs nothing while none waits */
    const deliver = (native: Client) =>
        Effect.gen(function* () {
            const posted = new Set<number>()
            while (held && (yield* privateStaffChannel(native)) !== undefined) {
                const result = yield* store.query({ serverId, operation: { type: "waiting" } })
                const reports = result.type === "waiting" ? result.reports : []
                held = reports.length === REPORT_WAITING_PAGE
                for (const report of reports) {
                    // A card whose record was refused must not be posted over and over
                    if (posted.has(report.reportNo)) return
                    posted.add(report.reportNo)
                    yield* show(native, report, true)
                }
            }
        }).pipe(
            Effect.tapError(() =>
                Effect.sync(() => {
                    held = true
                }),
            ),
            (work) => contained(work, "Reports that wait for a staff card could not be posted"),
        )
    const retry = Effect.suspend(() =>
        client
            ? forkContained(
                  lock.withPermit(deliver(client)),
                  "Reports that wait for a staff card could not be posted",
                  scope,
                  services,
              )
            : Effect.void,
    )

    const submit = (
        native: Client,
        reporterId: string,
        target: ReportTarget,
        reason: string,
        source: { messageId: string; createdAt: number },
    ) =>
        Effect.gen(function* () {
            const unseen = "NeonFlux found no such message in a channel you can read. Check the link"
            // The reporter must be able to read what they report, so a link tells nobody about a channel they cannot see
            const authority = yield* readSafetyAuthority(native, serverId, reporterId, {
                channelId: target.channelId,
                cached: true,
            }).pipe(
                Effect.catchIf(
                    (error) => error.notFound === true || error.stage === "channel",
                    () => stop(unseen),
                ),
            )
            const bits = native.permissions.calculate({
                guild: authority.guild,
                member: authority.actor,
                roles: authority.roles,
                ...channelPermissionInput(authority),
            })
            if (!permissionBits.has(bits, "ViewChannel") || !permissionBits.has(bits, "ReadMessageHistory"))
                return yield* stop(unseen)
            const message = yield* native.messages
                .fetch({ id: target.messageId, channelId: target.channelId }, { timeoutMs: 5000 })
                .pipe(notFoundToUndefined("message"))
            if (!message) return yield* stop("That message is already gone")
            if (
                message.author.isSystem ||
                message.author.id === authority.botId ||
                (message.type !== MessageType.Default && message.type !== MessageType.Reply)
            )
                return yield* stop("That message can't be reported. Only messages of members, bots and webhooks can")
            const author = message.webhookId ? "webhook" : message.author.isBot ? "bot" : "member"
            const writer =
                author === "member"
                    ? (yield* readNativeMember(native, serverId, message.author.id, { cached: true })).member
                    : undefined
            const authorProtected =
                writer !== undefined &&
                (authority.guild.ownerId === writer.userId ||
                    (native.permissions.calculate({
                        guild: authority.guild,
                        member: writer,
                        roles: authority.roles,
                    }) &
                        staffPermissions) !==
                        0n)
            const result = yield* store.submit({
                originServerId: serverId,
                serverId,
                ...source,
                reporter: {
                    userId: reporterId,
                    timeoutUntil: authority.actorTimedOut ? (authority.actor.communicationDisabledUntil ?? null) : null,
                },
                reason,
                message: {
                    messageId: target.messageId,
                    channelId: target.channelId,
                    authorId: message.author.id,
                    author,
                    authorRoleIds: [...(writer?.roleIds ?? [])],
                    authorProtected,
                    content: text.truncate(message.content, { maxLength: REPORT_QUOTE_LENGTH }),
                    attachments: message.attachments.length,
                },
            })
            if (result.type === "refused") {
                if (result.reason === "off") channelId = null
                return yield* stop(refusals[result.reason](result.limit ?? 1, result.nextAt))
            }
            const shown = yield* show(native, result.report, true).pipe(
                Effect.catch((error) =>
                    warnFailure("A report's staff card could not be posted, so the report waits", error).pipe(
                        Effect.andThen(contained(wait(result.report), "A waiting report could not be marked")),
                        Effect.as(false),
                    ),
                ),
            )
            if (!shown)
                return yield* stop(
                    "Your report is saved, but NeonFlux could not reach staff with it yet. Tell a member of staff directly",
                )
            yield* deliver(native)
            return "Thank you. Staff have your report, and nobody else can see it"
        }).pipe(
            (work) => lock.withPermit(work),
            Effect.map((said) => ({ said, sent: true })),
            Effect.catch((error) =>
                error instanceof ReportHandlingError
                    ? Effect.succeed({ said: error.said, sent: false })
                    : warnFailure("A report could not be taken", error).pipe(
                          Effect.as({ said: "Your report could not be sent just now. Try again shortly", sent: false }),
                      ),
            ),
        )

    /** Runs one card reaction and answers what to tell staff, or undefined when the card says it all */
    const act = (
        native: Client,
        moderationStore: ModerationStore,
        action: CardAction,
        report: Report,
        userId: string,
    ) =>
        Effect.gen(function* () {
            const type = action === "handled" ? undefined : action
            if (type === "delete" && report.deleteCaseNo)
                return yield* stop(`That message was already deleted, see case #${report.deleteCaseNo}`)
            if (type === "timeout" && report.timeoutCaseNo)
                return yield* stop(`The author was already timed out, see case #${report.timeoutCaseNo}`)
            if (type === "timeout" && report.author === "webhook")
                return yield* stop(
                    "A webhook can't be timed out. Delete the message, or the webhook in the channel's settings",
                )
            const permission = type ? actionPermission(type)! : Permissions.ManageMessages
            const authority = yield* readSafetyAuthority(native, serverId, userId, {
                permission,
                ...(type === "timeout"
                    ? { targetId: report.authorId }
                    : { channelId: type ? report.channelId : report.cardChannelId }),
            }).pipe(
                Effect.catchIf(
                    (error) => error.notFound === true,
                    (error) =>
                        stop(
                            error.operation === "target"
                                ? "The author left the server, so there is nobody to time out"
                                : "The channel of that message is gone",
                        ),
                ),
            )
            const readAt = yield* Clock.currentTimeMillis,
                actor = moderationActor(authority)
            if (!type) {
                const result = yield* store.manage({
                    serverId,
                    operation: { type: "handled", reportNo: report.reportNo, actor },
                })
                return result.type === "report" ? result.report : null
            }
            if (type === "delete") {
                const message = yield* native.messages
                    .fetch({ id: report.messageId, channelId: report.channelId }, { timeoutMs: 5000 })
                    .pipe(notFoundToUndefined("message"))
                if (!message)
                    return yield* stop(`That message is already gone. Use ${REPORT_EMOJI.handled} to close the report`)
            }
            return yield* perform(native, moderationStore, type, report, userId, authority, readAt)
        })
    const perform = (
        native: Client,
        moderationStore: ModerationStore,
        type: "delete" | "timeout",
        report: Report,
        userId: string,
        authority: SafetyAuthority,
        readAt: number,
    ) =>
        Effect.gen(function* () {
            const actor = moderationActor(authority),
                // The author reads this reason in their notice, so it names neither the reporter nor what they wrote
                reason = `Reported message, report #${report.reportNo}`,
                message = { channelId: report.channelId, messageId: report.messageId }
            const action: ModerationActionInput =
                type === "delete"
                    ? {
                          type,
                          channelId: report.channelId,
                          messageIds: [report.messageId],
                          reason,
                          // The author's cases list the deletion. A webhook is nobody's account
                          ...(report.author === "webhook" ? {} : { targetId: report.authorId }),
                      }
                    : { type, targetId: report.authorId, durationSeconds: REPORT_TIMEOUT_SECONDS, reason, message }
            // A reaction has no message of its own, so its case is bound to an ID made from its moment, its card and its action
            const sourceId = (
                BigInt(snowflakes.boundary(new Date(readAt))) |
                (BigInt(report.cardId ?? report.messageId) & 0x3ffffen) |
                (type === "delete" ? 0n : 1n)
            ).toString()
            const result = yield* moderationStore
                .manage({
                    serverId,
                    actor,
                    messageId: sourceId,
                    createdAt: readAt,
                    operation: { type: "action", action, context: actionContext(authority, type) },
                })
                .pipe(
                    Effect.catch((error) =>
                        stop(
                            moderationFix(error.code, authority, type, native) ??
                                withPrefix(moderationErrorMessage(error), replyPrefix(serverId, serverId)),
                        ),
                    ),
                )
            if (result.duplicate) return yield* stop("That was already done")
            if (result.type === "right-refused")
                return yield* stop("Your bot-only right reached its limit, so nothing was done")
            if (result.type !== "case" || !result.grant) return yield* stop("NeonFlux could not confirm that action")
            const { outcome } = yield* performActionGrant(
                moderationStore,
                serverId,
                userId,
                native,
                result.grant,
                config,
                authority,
                readAt,
            )
            const { caseNo } = result.case
            if (outcome !== "succeeded")
                return yield* stop(
                    outcome === "failed"
                        ? `Case #${caseNo} failed, so nothing was done. Check NeonFlux's permissions and try again`
                        : `Case #${caseNo} is not confirmed yet. Run ${code(`${replyPrefix(serverId, serverId)}mod recover ${caseNo}`)} to check it`,
                )
            const recorded = yield* store.manage({
                serverId,
                operation: { type: "acted", reportNo: report.reportNo, caseNo, actor },
            })
            return recorded.type === "report" ? recorded.report : null
        })

    const runtime = {
        serverId,
        start: (native: Client) =>
            Effect.gen(function* () {
                client = native
                scope = yield* Effect.scope
                services = yield* Effect.context<never>()
                reportRuntimes.set(serverId, runtime)
                yield* Effect.addFinalizer(() =>
                    Effect.sync(() => {
                        if (reportRuntimes.get(serverId) === runtime) reportRuntimes.delete(serverId)
                    }),
                )
            }),
        /** The staff channel or null while reports are off. A failed read leaves it unknown and is tried again */
        channel: readChannel,
        hide: (message: Pick<Message, "id" | "channelId">) => (client ? hide(client, message) : Effect.succeed(false)),
        /** A report command in the server, which is deleted first and answered by DM */
        fromServer: (message: Message, target: ReportTarget | undefined, reason: string, createdAt: number) =>
            Effect.gen(function* () {
                const native = client
                if (!native) return
                const gone = yield* hide(native, message)
                const { said, sent } = target
                    ? yield* submit(native, message.author.id, target, reason, { messageId: message.id, createdAt })
                    : { said: reportUsage, sent: false }
                yield* tell(
                    native,
                    message.author.id,
                    gone
                        ? said
                        : `${said}. NeonFlux may not delete messages in ${format.channelMention(message.channelId)}, so delete your command there yourself`,
                    message.channelId,
                    sent,
                )
            }),
        /** A report sent as a DM. Answers what to reply there */
        fromPrivate: (message: Message, target: ReportTarget, reason: string, createdAt: number) =>
            client
                ? submit(client, message.author.id, target, reason, { messageId: message.id, createdAt }).pipe(
                      Effect.map(({ said }) => said),
                  )
                : Effect.succeed("NeonFlux is still starting. Try again in a moment"),
        /**
         * A reaction on a message. One with another emoji costs nothing, and one outside the staff channel reads only memory once the
         * channel is known. Answers whether the message was a report card
         */
        reaction: (event: Pick<MessageReaction, "id" | "channelId" | "guildId" | "emoji">, userId: string) =>
            Effect.gen(function* () {
                const native = client,
                    action = cardActions.find((name) => reactions.matches(event.emoji, REPORT_EMOJI[name]))
                if (!native || !moderation || !action || event.guildId !== serverId) return false
                const staffChannel = yield* readChannel.pipe(
                    Effect.catch((error) =>
                        warnFailure("The report channel could not be read", error).pipe(Effect.as(null)),
                    ),
                )
                if (staffChannel === null || staffChannel !== event.channelId) return false
                const card = { id: event.id, channelId: event.channelId }
                const work = Effect.gen(function* () {
                    const found = yield* store.query({ serverId, operation: { type: "card", cardId: event.id } })
                    if (found.type !== "card" || !found.report) return false
                    const member = (yield* readNativeMember(native, serverId, userId, { cached: true })).member
                    if (!member || member.isBot) return true
                    const updated = yield* act(native, moderation, action, found.report, userId).pipe(
                        Effect.catch((error) =>
                            Effect.gen(function* () {
                                if (!(error instanceof ReportHandlingError))
                                    yield* warnFailure("A report card's reaction could not be applied", error)
                                yield* contained(
                                    native.messages.removeUserReaction(card, REPORT_EMOJI[action], userId, {
                                        timeoutMs: 5000,
                                    }),
                                    "A refused reaction could not be removed",
                                )
                                yield* note(
                                    native,
                                    event.channelId,
                                    `${format.userMention(userId)} ${
                                        error instanceof ReportHandlingError
                                            ? error.said
                                            : error instanceof ReportStoreError && error.status === 403
                                              ? `Only moderation staff can handle reports. See ${code(`${replyPrefix(serverId, serverId)}mod staff`)}`
                                              : error instanceof ModerationStoreError
                                                ? withPrefix(
                                                      moderationErrorMessage(error),
                                                      replyPrefix(serverId, serverId),
                                                  )
                                                : "NeonFlux could not confirm that. Look at the message before you try again"
                                    }`,
                                )
                                return undefined
                            }),
                        ),
                    )
                    if (updated) yield* show(native, updated, false)
                    return true
                })
                return yield* lock
                    .withPermit(work)
                    .pipe(
                        Effect.catch((error) =>
                            warnFailure("A report card's reaction could not be applied", error).pipe(Effect.as(true)),
                        ),
                    )
            }),
        /** The channel a command just saved. Reports that waited for one follow */
        saved: (value: string | null) =>
            Effect.suspend(() => {
                channelId = value
                held = value !== null
                return retry
            }),
        /** Reads the channel again after a change made on the dashboard, and posts what waited for it */
        reload: () =>
            Effect.suspend(() => {
                channelId = undefined
                return contained(readChannel, "The report channel could not be read").pipe(Effect.andThen(retry))
            }),
        /** A channel changed, which may have made the staff channel private. Once that channel is known this reads only memory */
        channelChanged: (id: string) =>
            contained(
                readChannel.pipe(Effect.flatMap((staffId) => (held && staffId === id ? retry : Effect.void))),
                "The report channel could not be read",
            ),
    }
    return runtime
}
