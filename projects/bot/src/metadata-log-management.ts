import type {
    MetadataLogsEvent,
    MetadataLogsSettings,
    MetadataLogsEventRoute,
    MetadataLogsCounters,
    MetadataLogsDelivery,
    MetadataLogsEventType,
    MetadataLogsRecord,
    MetadataLogsManageOperation,
    MetadataLogsCategory,
} from "@neonflux/contracts/metadata-logs"
import { METADATA_CHANNEL_LIMIT, metadataCategoryLabels, metadataJoinMentions } from "@neonflux/contracts/metadata-logs"
import { serverCommands, serverLabel, serverOption, serverText } from "./server-scope.ts"
import { format, permissionBits, type BotEventContext } from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"
import type { BotConfig } from "./config.ts"
import {
    metadataEventLabel,
    metadataLogEventSelectors,
    metadataLogHelp,
    type MetadataLogChange,
    type MetadataLogCommand,
    type MetadataLogParse,
} from "./metadata-log-command.ts"
import {
    MetadataLogPermissionError,
    readMetadataDestinationEvidence,
    readMetadataLogContext,
} from "./metadata-log-permissions.ts"
import { refusedReason } from "./backend-http.ts"
import { metadataLogBinding, MetadataLogsStoreError, type MetadataLogsStore } from "./metadata-log-store.ts"
import { MetadataLogHandlingError, observeMetadataLogRecord } from "./metadata-logs.ts"
import { sourceTimestamp } from "./responses.ts"
import { replyPrefix, withPrefix } from "./general-settings.ts"
import { nextPosition, noNextPage, pageKey, rememberPosition } from "./paging.ts"
import { ago, code, commandHelp, onOff, replyCard, replyText, sendCard, type Card } from "./reply-style.ts"

/** Event overrides per !logs metadata overrides page */
export const OVERRIDE_PAGE = 10
/**
 * NeonFlux's missing permissions in each enabled log channel, missing for a channel Fluxer says does not exist, or undefined for a
 * channel that could not be checked
 */
type Checks = ReadonlyMap<string, readonly string[] | "missing" | undefined>
type Command = (rest: string) => string
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`
const destination = (channelId: string | undefined, ownerId: string | undefined) =>
    channelId
        ? `${format.channelMention(channelId)}${ownerId ? `, owner ${format.userMention(ownerId)}` : ""}`
        : "No channel"
/** The first few channels as mentions, then how many more */
const channels = (ids: readonly string[], shown = 5) =>
    `${ids.slice(0, shown).map(format.channelMention).join(", ")}${ids.length > shown ? ` and ${ids.length - shown} more` : ""}`
/** A record's event in plain words. An audit entry names its action */
const eventLabel = (e: MetadataLogsEvent) =>
    metadataEventLabel(e.auditAction === undefined ? e.type : `audit-entry:${e.auditAction}`)
/** !logs metadata status: The state in one line and only what needs a look. Categories and overrides have their own reports */
function statusCard(s: MetadataLogsSettings, checks: Checks, command: Command): Card {
    const visibleRoutes = s.routes.filter((r) => r.category !== "audit"),
        routed = visibleRoutes.filter((r) => r.enabled).length,
        off = s.eventRoutes.filter((r) => !r.enabled).length
    const lacking = [...checks].filter(([, check]) => Array.isArray(check) && check.length).map(([id]) => id),
        gone = [...checks].filter(([, check]) => check === "missing").map(([id]) => id),
        unchecked = [...checks].filter(([, check]) => !check).map(([id]) => id)
    const state = !s.enabled
        ? `Off. When on, ${routed} of ${visibleRoutes.length} categories post to a channel`
        : `On. ${routed} of ${visibleRoutes.length} categories post to a channel`
    return {
        title: "Metadata logs",
        description: `${state}${gone.length ? `. ${plural(gone.length, "log channel")} no longer exist${gone.length === 1 ? "s" : ""}` : ""}${lacking.length ? `. ${plural(lacking.length, "log channel")} lack${lacking.length === 1 ? "s" : ""} permissions` : ""}`,
        fields: [
            ...(s.eventRoutes.length
                ? [["Event overrides", `${s.eventRoutes.length}${off ? `, ${off} turned off` : ""}`] as const]
                : []),
            [
                "Message events",
                s.allChannels
                    ? `From every channel, ${s.excludedChannelIds.length} excluded`
                    : s.messageChannelIds.length
                      ? `From ${plural(s.messageChannelIds.length, "channel")}${s.excludedChannelIds.length ? `, ${s.excludedChannelIds.length} excluded` : ""}`
                      : "From no channels yet",
            ],
            ...(s.webhookPosts ? [["Webhook posts", "Logged"] as const] : []),
            ...(metadataJoinMentions(s.joinPings)
                ? [["A new member notifies", metadataJoinMentions(s.joinPings)] as const]
                : []),
            ...(gone.length ? [["Channels that no longer exist", channels(gone)] as const] : []),
            ...(lacking.length ? [["NeonFlux lacks permissions in", channels(lacking)] as const] : []),
            ...(unchecked.length ? [["Could not check permissions in", channels(unchecked)] as const] : []),
            // Storage evicts the oldest record when full, so only a nearly full store is worth a line
            ...(s.retained >= s.capacity * 0.8
                ? [["Stored events", `${s.retained} of ${s.capacity}. The oldest are removed when full`] as const]
                : []),
        ],
        note: `Send ${code(command("metadata categories"))} for each category${s.eventRoutes.length ? ` and ${code(command("metadata overrides"))} for event overrides` : ""}`,
    }
}
/** !logs metadata categories: One line per category with where it posts and whether NeonFlux can post there */
const categoriesCard = (
    s: MetadataLogsSettings,
    checks: Checks,
    command: Command,
    here: boolean,
    serverPrefix: string,
): Card => ({
    title: "Metadata log categories",
    description: [
        ...(s.enabled ? [] : ["Metadata logs are off, so nothing posts yet"]),
        ...s.routes
            .filter((r) => r.category !== "audit")
            .map((r) => {
                const missing = r.enabled && r.channelId ? checks.get(r.channelId) : [],
                    check =
                        !r.enabled || !r.channelId
                            ? ""
                            : !missing
                              ? ". Permissions could not be checked"
                              : missing === "missing"
                                ? ". The channel no longer exists, so nothing posts. Choose another channel"
                                : missing.length
                                  ? `. NeonFlux lacks ${missing.join(", ")}`
                                  : ". NeonFlux can post"
                return `**${metadataCategoryLabels[r.category]}**: ${r.enabled ? `On in ${destination(r.channelId, r.ownerId)}` : r.channelId ? `Off (${destination(r.channelId, r.ownerId)})` : "Off"}${check}`
            }),
    ].join("\n"),
    note: here
        ? `Change one with ${code(command("metadata route <category> <channel> [owner] on|off"))}`
        : `Change one in a server channel with ${code(`${serverPrefix}logs metadata route <category> <channel> [owner] on|off`)}`,
})
const overrideLine = (r: MetadataLogsEventRoute) =>
    `**${metadataEventLabel(r.eventType)}**: ${r.enabled ? `On in ${destination(r.channelId, r.ownerId)}` : "Off, so it never posts"}`
const counterCard = (c: MetadataLogsCounters, command: Command): Card => {
    const categories = Object.entries(c.categories)
        .filter(([, count]) => count)
        .map(([category, count]) => `${metadataCategoryLabels[category as MetadataLogsCategory]} ${count}`)
        .join(", ")
    const posts = (
        [
            [c.queued, "waiting"],
            [c.reserved, "posting"],
            [c.failed, "failed"],
            [c.uncertain, "not confirmed"],
        ] as const
    )
        .filter(([count]) => count)
        .map(([count, state]) => `${count} ${state}`)
        .join(", ")
    return {
        title: "Log counters",
        fields: [
            ["Open tickets", String(c.activeTicketSlots)],
            ["Moderation cases stored", String(c.retainedModerationCases)],
            ["Metadata events stored", `${c.retainedMetadataRecords}${categories ? `: ${categories}` : ""}`],
            ["Log posts", posts || "None waiting or failed"],
        ],
        ...(c.failed || c.uncertain
            ? { note: `${code(command("metadata status"))} names log channels NeonFlux cannot post in` }
            : {}),
    }
}
/** Where a record's log post stands. One that may or may not have posted names the command that checks it */
function deliveryStatus(d: MetadataLogsDelivery, command: (rest: string) => string) {
    const where = format.channelMention(d.channelId)
    const state =
        d.state === "queued"
            ? `Waiting to post in ${where}`
            : d.state === "reserved"
              ? `Posting in ${where}`
              : d.state === "sent"
                ? `Posted in ${where}`
                : d.state === "failed"
                  ? d.problem === "channel"
                      ? `Not sent, because ${where} no longer exists. Send ${code(command(d.routeEventType ? "metadata overrides" : "metadata categories"))} to choose another channel`
                      : `${d.noDispatch ? "Not sent" : "Failed"} in ${where}`
                  : d.state === "cancelled"
                    ? d.coveredBy === undefined
                        ? "Cancelled"
                        : `Left out, because record #${d.coveredBy} shows the same change and who made it`
                    : `Not confirmed yet in ${where}. Run ${code(command(`delivery reconcile ${d.recordNo}`))} to check it`
    return `${state}${d.resolution ? (d.resolution === "match" ? ". Checked: still posted" : ". Checked: the message is gone") : ""}`
}
const resourceMention = (type: MetadataLogsEventType) =>
    type.startsWith("member-") || type === "bot-join"
        ? format.userMention
        : type.startsWith("role-")
          ? format.roleMention
          : type.startsWith("channel-") || type.startsWith("thread-")
            ? format.channelMention
            : undefined
const recordCard = (r: MetadataLogsRecord, command: (rest: string) => string): Card => {
    const mention = resourceMention(r.event.type)
    return {
        title: `Record #${r.recordNo}`,
        fields: [
            [
                "Event",
                `${eventLabel(r.event)}${r.event.category === "audit" ? "" : ` (${metadataCategoryLabels[r.event.category]})`}${r.event.count > 1 ? `, ${r.event.count} items` : ""}`,
            ],
            ["By", r.event.actor.kind === "unknown" ? "Unknown" : format.userMention(r.event.actor.userId)],
            ...(mention && r.event.resourceIds.length
                ? [["About", r.event.resourceIds.map(mention).join(", ")] as const]
                : []),
            ...(r.event.channelId ? [["Channel", format.channelMention(r.event.channelId)] as const] : []),
            ...(r.event.details?.webhookName ? [["Webhook", r.event.details.webhookName] as const] : []),
            ["When", ago(r.event.observedAt)],
            ["Log post", r.delivery ? deliveryStatus(r.delivery, command) : "None"],
        ],
    }
}
const recordLine = (r: MetadataLogsRecord) =>
    `**#${r.recordNo}** ${eventLabel(r.event)}${r.event.actor.kind === "unknown" ? "" : ` by ${format.userMention(r.event.actor.userId)}`}, ${ago(r.event.observedAt)}`

/**
 * A fresh owner or admin report. Status, categories, overrides and counters sent in a server's text or announcement
 * channel answer there. Event lists and records hold member text from channels the channel's readers may not see, so
 * they always answer by DM. Reads never admit log events
 */
export function handleMetadataPrivateReport(
    store: MetadataLogsStore,
    config: BotConfig,
    report: Extract<MetadataLogCommand, { type: "query" }>,
    context: BotEventContext<"messageCreate">,
) {
    const { operation, next = false, view } = report
    return Effect.gen(function* () {
        const { message, client } = context
        if ((message.guildId !== undefined && message.guildId !== config.serverId) || message.author.isSystem) return
        // A thread, forum post or voice channel cannot hold the report, so it goes to the DM then
        const here =
            message.guildId !== undefined && (operation.type === "settings" || operation.type === "counters")
                ? yield* readMetadataLogContext(client, config.serverId, message.author.id, message.channelId).pipe(
                      Effect.catch((error) =>
                          error.stage === "channelType" ? Effect.succeed(undefined) : Effect.fail(error),
                      ),
                  )
                : undefined
        const channelId =
            here || message.guildId === undefined
                ? message.channelId
                : (yield* client.directMessages
                      .open(message.author.id, { timeoutMs: 5000 })
                      .pipe(Effect.mapError(() => new MetadataLogHandlingError({ stage: "private" })))).id
        const fresh =
            here ?? (yield* readMetadataLogContext(client, config.serverId, message.author.id, channelId, true))
        if (!here && !fresh.privateRead) return yield* Effect.fail(new MetadataLogHandlingError({ stage: "private" }))
        const confirmDm =
            !here && message.guildId !== undefined ? replyText(context, "Details sent by DM") : Effect.void
        // Replies in a server channel use the server's prefix and no --server selector; DM replies keep the fixed !
        const card = (value: Card) =>
            here
                ? replyCard(context, config.serverId, value)
                : sendCard(client, channelId, config, value).pipe(
                      Effect.mapError(() => new MetadataLogHandlingError({ stage: "private" })),
                      Effect.andThen(confirmDm),
                  )
        const send = (content: string) =>
            here
                ? replyText(context, content)
                : Effect.gen(function* () {
                      const label =
                          config.scope?.mode === "multi" ? yield* serverLabel(client, config.serverId) : undefined
                      yield* client.messages.send(
                          channelId,
                          { content: label ? serverText(content, label) : content },
                          { timeoutMs: 5000 },
                      )
                  }).pipe(
                      Effect.mapError(() => new MetadataLogHandlingError({ stage: "private" })),
                      Effect.andThen(confirmDm),
                  )
        const serverPrefix = replyPrefix(config.serverId, config.serverId)
        const command = (rest: string) =>
                here
                    ? `${replyPrefix(config.serverId, message.guildId)}logs ${rest}`
                    : `!logs${serverOption(config)} ${rest}`,
            list = command("events list"),
            at = { channelId, author: message.author },
            key = pageKey(config.serverId, at, "logs", "events")
        const before = operation.type === "list" && next ? nextPosition<number>(key) : undefined
        if (operation.type === "list" && next && before === undefined) {
            yield* send(noNextPage(list))
            return
        }
        const overrides = command("metadata overrides"),
            overrideKey = pageKey(config.serverId, at, "logs", "overrides"),
            overridePage = view === "overrides" && next ? nextPosition<number>(overrideKey) : 1
        if (overridePage === undefined) {
            yield* send(noNextPage(overrides))
            return
        }
        const result = yield* store.query({
            serverId: config.serverId,
            context: fresh.context,
            ...(fresh.privateRead ? { privateRead: fresh.privateRead } : {}),
            operation: before ? { type: "list", beforeRecordNo: before } : operation,
        })
        if (result.type === "counters") {
            yield* card(counterCard(result.counters, command))
            return
        }
        if (result.type === "settings" && view === "overrides") {
            // Overrides keep the order of the event list, so pages stay stable between reads
            const rows = [...result.settings.eventRoutes].sort(
                (a, b) =>
                    metadataLogEventSelectors.indexOf(a.eventType) - metadataLogEventSelectors.indexOf(b.eventType),
            )
            const pages = Math.max(1, Math.ceil(rows.length / OVERRIDE_PAGE)),
                page = Math.min(overridePage, pages)
            rememberPosition(overrideKey, page < pages ? page + 1 : undefined)
            yield* card({
                title: "Event overrides",
                description:
                    rows
                        .slice((page - 1) * OVERRIDE_PAGE, page * OVERRIDE_PAGE)
                        .map(overrideLine)
                        .join("\n") || "No event overrides. Every event follows its category",
                ...(rows.length
                    ? {
                          note: here
                              ? `Send ${code(command("metadata inherit <event>"))} to remove one`
                              : `Send ${code(`${serverPrefix}logs metadata inherit <event>`)} in a server channel to remove one`,
                      }
                    : {}),
                fields: page < pages ? [["Next", code(`${overrides} next`)]] : [],
            })
            return
        }
        if (result.type === "settings") {
            // NeonFlux's fresh permissions in each enabled destination. Categories check only their own channels
            const checks = new Map<string, readonly string[] | "missing" | undefined>()
            for (const r of view === "categories"
                ? result.settings.routes
                : [...result.settings.routes, ...result.settings.eventRoutes]) {
                if (!r.enabled || !r.channelId || checks.has(r.channelId)) continue
                const evidence = yield* readMetadataDestinationEvidence(
                    client,
                    config.serverId,
                    message.author.id,
                    r.channelId,
                ).pipe(Effect.catch((error) => Effect.succeed(error.stage === "missing" ? error.stage : undefined)))
                checks.set(
                    r.channelId,
                    evidence === "missing"
                        ? evidence
                        : evidence && [
                              ...(evidence.permissions.view ? [] : [permissionBits.label("ViewChannel")]),
                              ...(evidence.permissions.send ? [] : [permissionBits.label("SendMessages")]),
                              ...(evidence.permissions.embed ? [] : [permissionBits.label("EmbedLinks")]),
                              ...(evidence.permissions.history ? [] : [permissionBits.label("ReadMessageHistory")]),
                          ],
                )
            }
            yield* card(
                view === "categories"
                    ? categoriesCard(result.settings, checks, command, Boolean(here), serverPrefix)
                    : statusCard(result.settings, checks, command),
            )
            return
        }
        if (result.type === "record") {
            yield* card(recordCard(result.record, command))
            return
        }
        if (result.type === "records") {
            rememberPosition(key, result.nextBeforeRecordNo)
            yield* card({
                title: "Metadata events",
                description: result.records.map(recordLine).join("\n") || "No events recorded yet",
                fields: [
                    ...(result.records.length ? [["Details", code(command("events show <record>"))] as const] : []),
                    ...(result.nextBeforeRecordNo ? [["Next", code(`${list} next`)] as const] : []),
                ],
            })
            return
        }
    }).pipe(
        Effect.catch((error) =>
            replyText(
                context,
                error instanceof MetadataLogsStoreError
                    ? error.status === 404
                        ? "That record was not found. Check its number"
                        : (refusedReason(error) ?? "The logs could not be read right now. Try again shortly")
                    : error instanceof MetadataLogHandlingError && error.stage === "private"
                      ? "NeonFlux could not send the log report by DM. Allow direct messages from this server and try again"
                      : error instanceof MetadataLogPermissionError && error.stage === "authority"
                        ? "Only the server owner or an administrator can read metadata logs, or current permissions could not be checked right now"
                        : "The log report could not be sent right now. Try again shortly",
            ).pipe(Effect.ignore),
        ),
    )
}

export function handleMetadataLogCommand(
    store: MetadataLogsStore,
    config: BotConfig,
    command: MetadataLogParse,
    context: BotEventContext<"messageCreate">,
    worker?: { notify: () => Effect.Effect<void> },
) {
    return Effect.gen(function* () {
        const { message } = context
        if (message.guildId !== undefined && message.guildId !== config.serverId) return
        if ("error" in command) {
            yield* context.reply({ content: command.error })
            return
        }
        if (command.type === "help") {
            yield* replyCard(
                context,
                config.serverId,
                commandHelp(
                    replyPrefix(config.serverId, message.guildId),
                    "logs metadata",
                    message.guildId === undefined ? serverCommands(metadataLogHelp, config) : metadataLogHelp,
                ),
            )
            return
        }
        if (command.type === "query") {
            yield* handleMetadataPrivateReport(store, config, command, context)
            return
        }
        if (message.guildId === undefined) {
            yield* context.reply({
                content: "Metadata logs are configured in a server channel. Reports and event lists also work here",
            })
            return
        }
        yield* manageMetadataLogs(store, config, command, context, worker)
    })
}

/** A configuration change in one sentence */
function changed(change: MetadataLogChange, enabled: boolean) {
    // A route or event that posts somewhere does nothing while logs themselves are off
    const off = !enabled && "enabled" in change && change.enabled
    return `${changeText(change)}${off && change.type !== "module" ? ". Nothing posts until logs themselves are on: `!logs metadata module on`" : ""}`
}
function changeText(change: MetadataLogChange) {
    switch (change.type) {
        case "module":
            return `Metadata logs are now ${onOff(change.enabled).toLowerCase()}`
        case "webhook-posts":
            return change.enabled
                ? "What webhooks post is now logged, up to 30 at once and then 30 a minute. Excluded channels still apply"
                : "What webhooks post is no longer logged. Their edits and deletions still are, at most 30 at once and then one a minute"
        case "join-pings":
            return metadataJoinMentions(change)
                ? `The post about a new member now notifies ${metadataJoinMentions(change)}, at most once a minute`
                : "The post about a new member no longer notifies anyone"
        case "route":
            return `${metadataCategoryLabels[change.category]} events ${change.enabled ? "now post" : "are off. When on they post"} in ${destination(change.channelId, change.ownerId)}`
        case "clear":
            return `${metadataCategoryLabels[change.category]} events no longer have a log channel`
        case "channels":
            return `Message events now come from ${change.allChannels ? "every channel" : channels(change.messageChannelIds, 20) || "no channels"}. Excluded: ${channels(change.excludedChannelIds, 20) || "none"}`
        case "event-route":
            return change.enabled
                ? `**${metadataEventLabel(change.eventType)}** events now post in ${destination(change.channelId, change.ownerId)}`
                : `**${metadataEventLabel(change.eventType)}** events are now off`
        case "event-clear":
            return `**${metadataEventLabel(change.eventType)}** events now follow their category again`
    }
}

/** A change from a server channel. A failed write is answered here, since nothing else replies to it */
function manageMetadataLogs(
    store: MetadataLogsStore,
    config: BotConfig,
    command: Exclude<MetadataLogParse, { error: string } | { type: "help" } | { type: "query" }>,
    context: BotEventContext<"messageCreate">,
    worker?: { notify: () => Effect.Effect<void> },
) {
    const prefix = replyPrefix(config.serverId, context.message.guildId)
    const reply = (content: string) => replyText(context, withPrefix(content, prefix))
    return Effect.gen(function* () {
        const { message, client } = context
        const destination =
            command.type === "manage" && "channelId" in command.operation && command.operation.channelId
                ? command.operation.channelId
                : message.channelId
        const fresh = yield* readMetadataLogContext(client, config.serverId, message.author.id, destination)
        let managementContext = fresh.context
        let operation: MetadataLogsManageOperation
        let applied: MetadataLogChange | undefined
        if (command.type === "reconcile") {
            const found = yield* store.query({
                serverId: config.serverId,
                context: fresh.context,
                operation: { type: "show", recordNo: command.recordNo },
            })
            if (found.type !== "record" || !found.record.delivery)
                return yield* Effect.fail(new MetadataLogHandlingError({ stage: "response" }))
            if (!found.record.delivery.messageId) {
                yield* reply(
                    `Record #${command.recordNo} has no message to check, because its send never returned one. Look in the log channel yourself, and after a few minutes forget the record with ${code(`!logs metadata forget ${command.recordNo} confirm`)}`,
                )
                return
            }
            operation = {
                type: "reconcile",
                binding: metadataLogBinding(found.record.delivery),
                observation: yield* observeMetadataLogRecord(client, config.serverId, message.author.id, found.record),
            }
            managementContext = (yield* readMetadataLogContext(
                client,
                config.serverId,
                message.author.id,
                found.record.delivery.channelId,
            )).context
        } else if (command.operation.type === "forget") operation = command.operation
        else {
            const typed = command.operation
            // A route the sender names no owner for is theirs
            let change =
                typed.type === "route" || (typed.type === "event-route" && typed.enabled)
                    ? { ...typed, ownerId: typed.ownerId ?? message.author.id }
                    : typed
            // An enabled route needs its owner's own fresh authority in the destination
            const recipient =
                change.type === "route" || (change.type === "event-route" && change.enabled)
                    ? (yield* readMetadataLogContext(client, config.serverId, change.ownerId!, change.channelId!))
                          .context
                    : undefined
            // Chat changes apply to the current revisions, read right before the write, so the last of two changes wins
            const current = yield* store.query({
                serverId: config.serverId,
                context: fresh.context,
                operation: { type: "settings" },
            })
            if (current.type !== "settings")
                return yield* Effect.fail(new MetadataLogHandlingError({ stage: "response" }))
            const { revision, routes, configRevision } = current.settings,
                routeRevision = (category: MetadataLogsCategory) =>
                    routes.find((r) => r.category === category)?.revision ?? configRevision
            // A list edit becomes the whole lists, from the ones just read
            if (change.type === "channel-list") {
                const edit = change,
                    s = current.settings,
                    edited = (list: readonly string[]) =>
                        edit.add
                            ? [...list, ...edit.channelIds.filter((id) => !list.includes(id))]
                            : list.filter((id) => !edit.channelIds.includes(id))
                if (edit.list === "listed" && s.allChannels) {
                    yield* reply(
                        "Message events come from every channel now, so there is no list to change. Exclude channels with `!logs metadata exclude add <channel IDs>`",
                    )
                    return
                }
                const messageChannelIds =
                        edit.list === "listed" ? edited(s.messageChannelIds) : [...s.messageChannelIds],
                    excludedChannelIds =
                        edit.list === "excluded" ? edited(s.excludedChannelIds) : [...s.excludedChannelIds]
                if (Math.max(messageChannelIds.length, excludedChannelIds.length) > METADATA_CHANNEL_LIMIT) {
                    yield* reply(
                        `Each channel list holds at most ${METADATA_CHANNEL_LIMIT} channels. Nothing was changed`,
                    )
                    return
                }
                change = {
                    type: "channels",
                    ...(s.allChannels ? { allChannels: true } : {}),
                    messageChannelIds,
                    excludedChannelIds,
                }
            }
            applied = change
            operation =
                change.type === "module" ||
                change.type === "channels" ||
                change.type === "webhook-posts" ||
                change.type === "join-pings"
                    ? { ...change, expectedRevision: revision }
                    : change.type === "route"
                      ? { ...change, expectedRevision: routeRevision(change.category), recipientOwner: recipient! }
                      : change.type === "clear"
                        ? { ...change, expectedRevision: routeRevision(change.category) }
                        : change.type === "event-clear"
                          ? { ...change, expectedRevision: configRevision }
                          : {
                                ...change,
                                expectedRevision: configRevision,
                                ...(recipient ? { recipientOwner: recipient } : {}),
                            }
        }
        const result = yield* store.manage({
            serverId: config.serverId,
            messageId: message.id,
            createdAt: yield* sourceTimestamp(message),
            context: managementContext,
            operation,
        })
        if (worker) yield* worker.notify()
        yield* reply(
            result.duplicate
                ? "That change was already made. Check !logs metadata status before another change"
                : result.type === "settings"
                  ? applied
                      ? changed(applied, result.settings.enabled)
                      : "Metadata log settings saved"
                  : result.type === "forgotten"
                    ? `Record #${result.recordNo} forgotten. Posted log messages stay`
                    : `Checked record #${result.record.recordNo}. ${result.record.delivery?.resolution === "match" ? "Its log message is still posted" : result.record.delivery?.resolution === "absent" ? "Its log message is gone" : "Whether it posted is still not confirmed"}`,
        )
    }).pipe(
        Effect.catch((error) =>
            reply(
                error instanceof MetadataLogsStoreError
                    ? (refusedReason(error) ??
                          (error.status === 409
                              ? "Metadata log settings changed while this command ran. Check !logs metadata status, then send the command again"
                              : error.status === 403
                                ? "Current permissions or server restrictions do not allow this metadata log change"
                                : "The metadata log change was not confirmed. Check !logs metadata status before another change"))
                    : error instanceof MetadataLogPermissionError && error.stage === "channelType"
                      ? "Use a text or announcement channel for this command, not a thread, forum post or voice channel. Nothing was changed"
                      : "Current permissions, the log channel or the record could not be checked. Nothing was changed",
            ).pipe(Effect.asVoid),
        ),
    )
}
