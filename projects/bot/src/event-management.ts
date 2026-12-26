import type {
    EventsConfigurationOperation,
    EventsDefinition,
    EventsContext,
    EventsQueryRequest,
    EventsQueryResult,
    EventsMemberCursor,
    EventsDelivery,
} from "@neonflux/contracts/events"
import { errors, format, links, type BotEventContext } from "@neontechspace/fluxerly/effect"
import { Clock, Data, Effect } from "effect"
import { neutralMentions } from "@neonflux/contracts/member-content"
import type { BotConfig } from "./config.ts"
import { eventHelp, eventPublic, type EventCommand } from "./event-command.ts"
import { createEventCalendar } from "./event-calendar.ts"
import { CivilCalendarError, calendarFailure, expandCivilCalendar } from "./civil-calendar.ts"
import { civilEvery } from "@neonflux/contracts/civil"
import { eventDetail, eventAttendeeText, eventLine, eventStates, eventTimes } from "./event-render.ts"
import { forgetEventCard, forgetEventCards, rememberEventCard, seedEventReactions } from "./event-reactions.ts"
import { EventsStoreError, eventsErrorMessage, type EventsStore } from "./event-store.ts"
import type { PublishingStore } from "./publishing-store.ts"
import { checkedPost, grantOutcome, performPublishingGrant, unknownMessage } from "./publishing.ts"
import { publishingMessageContent } from "./publishing-content.ts"
import {
    ComposerPermissionError,
    readEventsContext,
    readPublishingAuthority,
    verifyPublishingMessage,
} from "./publishing-permissions.ts"
import { moderationActor } from "./moderation.ts"
import { sourceTimestamp } from "./responses.ts"
import {
    ago,
    at,
    code,
    commandHelp,
    duration,
    notSetUp,
    onOff,
    replyCard,
    replyText,
    usage,
    type Card,
} from "./reply-style.ts"
import { replyPrefix, withPrefix } from "./general-settings.ts"
import { readChannelParent } from "./channel-parents.ts"
import { nextPosition, noNextPage, pageKey, rememberPosition } from "./paging.ts"
import { memberTimeout } from "./safety-permissions.ts"

export class EventsHandlingError extends Data.TaggedError("EventsHandlingError")<{
    readonly stage: "response" | "grant"
}> {}
/** A link to a message, or undefined when its IDs cannot form one */
function messageLink(messageId: string, channelId: string, serverId: string) {
    try {
        return links.message({ id: messageId, channelId }, { id: channelId, guildId: serverId })
    } catch {
        return undefined
    }
}
/** The one thing a change to an existing event did, with its new value */
function eventChange(command: EventCommand, event: EventsDefinition, movedTo?: number) {
    const name = `Event ${event.name}`,
        calendar = event.calendar,
        first = calendar?.dates[0],
        // A published event keeps its upcoming dates, and members who replied to a changed date hear of it by DM
        told = event.notice?.done === false ? "members who replied Going or Maybe are told by DM" : ""
    if (command.type === "move")
        return `${name} date #${command.occurrenceNo} now starts ${at(movedTo!)}${told ? ". Members who replied Going or Maybe are told by DM" : ""}`
    if (command.type === "time" || command.type === "repeat") {
        if (!calendar || !first) return `${name} has no dates now`
        const r = calendar.recurrence,
            plan =
                r.type === "none" || r.count === 1
                    ? `${name} now runs once, ${eventTimes(first)}`
                    : `${name} now runs ${civilEvery(r)} from ${at(first.startsAt)}, ${r.count ? `${r.count} times` : r.until ? `until ${r.until}` : "with no end date"}`
        return event.state === "draft"
            ? plan
            : `${plan}. Its upcoming dates keep their numbers and replies${told ? `, and ${told}` : ""}`
    }
    const change = command.type === "change" ? command.change : undefined
    if (change?.type === "content") return `${name} is now titled ${event.title}`
    if (change?.type === "capacity")
        return event.capacity === null
            ? `${name} has no seat limit now`
            : `${name} now has ${event.capacity} seat${event.capacity === 1 ? "" : "s"}`
    if (change?.type === "reminders")
        return event.reminderOffsets.length
            ? `${name} now sends reminders ${event.reminderOffsets.map((m) => duration(m * 60)).join(" and ")} before the start`
            : `${name} sends no reminders now`
    if (change?.type === "template")
        return event.template ? `${name} now uses template ${event.template.name}` : `${name} no longer uses a template`
    if (change?.type === "destination") return `${name} now posts in ${format.channelMention(event.channelId)}`
    return change?.type === "cancel"
        ? `${name} cancelled${event.cardPostNo ? ". Its card says so in a moment" : ""}${told ? `, and ${told}` : ""}`
        : `${name} is ${eventStates[event.state].toLowerCase()}`
}
export function handleEventCommand(
    store: EventsStore,
    publishing: PublishingStore | undefined,
    config: BotConfig,
    command: EventCommand | { error: string },
    context: BotEventContext<"messageCreate">,
    worker?: { notify: () => Effect.Effect<void> },
) {
    const prefix = replyPrefix(config.serverId, context.message.guildId)
    const reply = (content: string) => replyText(context, content),
        card = (value: Card) => replyCard(context, config.serverId, value)
    const next = (command: string | undefined): NonNullable<Card["fields"]> =>
        command ? [["Next", code(`${prefix}${command} next`)]] : []
    return Effect.gen(function* () {
        if (context.message.guildId !== config.serverId) return
        if ("error" in command) {
            yield* reply(command.error)
            return
        }
        if (command.type === "help") {
            yield* card(commandHelp(prefix, "event", eventHelp()))
            return
        }
        const { client, message } = context
        // A command in a thread, such as an event's discussion or a post of a forum destination, counts as in the channel that holds it
        const here = (yield* readChannelParent(client, message.channelId)) ?? message.channelId
        const fresh = () =>
            readEventsContext(client, config.serverId, message.author.id, here, {
                staff: !eventPublic(command),
                forum: "forum",
            }).pipe(
                Effect.flatMap((value) =>
                    eventPublic(command) &&
                    (!value.member?.canView ||
                        !value.member.canReadHistory ||
                        !value.botAuthorized ||
                        memberTimeout(
                            client,
                            { communicationDisabledUntil: value.member.timeoutUntil },
                            value.observedAt,
                        ) !== "none")
                        ? Effect.fail(new ComposerPermissionError({ stage: "member" }))
                        : Effect.succeed(value),
                ),
            )
        const ask = (context: EventsContext, operation: EventsQueryRequest["operation"]) =>
            store.query({ serverId: config.serverId, context, operation })
        // Names are unique in a server, so every later step uses the number and current revision this read returns
        const named = (context: EventsContext, name: string) =>
            ask(context, { type: "show", name }).pipe(
                Effect.flatMap((found) =>
                    found.type === "event"
                        ? Effect.succeed(found.event)
                        : Effect.fail(new EventsHandlingError({ stage: "response" })),
                ),
            )
        const noNext = (start: string) => reply(withPrefix(noNextPage(start), prefix))
        // Where the event card stands, in plain words read from its post. A forum event's card is the first message of its own post
        const cardState = (current: EventsContext, event: EventsDefinition) => {
            const where = format.channelMention(event.postId ?? event.channelId),
                postNo = event.cardPostNo
            if (!postNo) return Effect.succeed("Not published yet")
            if (!publishing) return Effect.succeed(`Published in ${where}`)
            return publishing
                .query({ serverId: config.serverId, actor: current.actor, operation: { type: "post-show", postNo } })
                .pipe(
                    Effect.map((found) => {
                        if (found.type !== "post") return `Published in ${where}`
                        const post = found.post,
                            url =
                                post.messageId && !event.postId
                                    ? messageLink(post.messageId, post.channelId, config.serverId)
                                    : undefined,
                            link = url ? `. [Open it](${url})` : ""
                        return post.outcome === "sent"
                            ? `Posted in ${where} ${ago(post.createdAt)}${link}`
                            : post.outcome === "pending"
                              ? `Sending to ${where}`
                              : post.outcome === "failed"
                                ? post.messageId
                                    ? `Posted in ${where}, but its last change did not reach it${link}`
                                    : `Could not be posted in ${where}. Try again with ${code(`${prefix}event publish ${event.name}`)}`
                                : `Not confirmed yet. Check it with ${code(`${prefix}event reconcile ${event.name}`)}`
                    }),
                    Effect.catch(() => Effect.succeed(`Published in ${where}`)),
                )
        }
        if (command.type === "list") {
            const current = yield* fresh(),
                list = command.past ? "event list past" : "event list",
                key = pageKey(config.serverId, message, "event", command.past ? "past" : "list"),
                position = command.next ? nextPosition<number>(key) : 0
            if (position === undefined) {
                yield* noNext(`!${list}`)
                return
            }
            const result = yield* ask(current, {
                type: "agenda",
                ...(command.past ? { past: true, ...(position ? { beforeEventNo: position } : {}) } : {}),
            })
            if (result.type !== "agenda") return yield* Effect.fail(new EventsHandlingError({ stage: "response" }))
            // Past events come a page at a time, and the others all at once, so their position is how many were shown
            const shown = command.past ? result.events : result.events.slice(position, position + 10),
                nextPage = command.past
                    ? result.nextBeforeEventNo
                    : result.events.length > position + 10
                      ? position + 10
                      : undefined,
                now = yield* Clock.currentTimeMillis
            rememberPosition(key, nextPage)
            yield* card({
                title: command.past ? "Past events" : "Events",
                description:
                    shown.map((event) => eventLine(event, now)).join("\n") ||
                    (command.past ? "No past events in this channel" : "No events are planned in this channel"),
                fields: next(nextPage ? list : undefined),
                ...(shown.length
                    ? {
                          note: `Details: ${code(`${prefix}event show <name>`)}${command.past ? "" : `. Past events: ${code(`${prefix}event list past`)}`}`,
                      }
                    : command.past
                      ? {}
                      : { note: `Past events: ${code(`${prefix}event list past`)}` }),
            })
            return
        }
        if (command.type === "mine") {
            // Each page names its own soonest replies, so the soonest of all pages are the soonest overall
            const context = yield* fresh(),
                entries: Extract<EventsQueryResult, { type: "mine" }>["entries"][number][] = []
            let more = false,
                cursor: EventsMemberCursor | undefined
            do {
                const page = yield* ask(context, { type: "mine", ...(cursor ? { cursor } : {}) })
                if (page.type !== "mine") return yield* Effect.fail(new EventsHandlingError({ stage: "response" }))
                entries.push(...page.entries)
                more ||= page.more
                cursor = page.nextCursor
            } while (cursor)
            entries.sort((a, b) => a.startsAt - b.startsAt || a.eventNo - b.eventNo || a.occurrenceNo - b.occurrenceNo)
            const result = { entries: entries.slice(0, 20), more: more || entries.length > 20 }
            yield* card({
                title: "Your event RSVPs",
                description:
                    result.entries
                        .map(
                            (e) =>
                                `**${e.name}** ${neutralMentions(e.title)} #${e.occurrenceNo}, ${at(e.startsAt)}, ${e.choice === "going" ? "Going" : "Maybe"}${e.waiting ? ", on the waiting list" : ""}`,
                        )
                        .join("\n") || "You have no Going or Maybe RSVPs for events here",
                ...(result.more ? { note: "Showing the 20 soonest" } : {}),
            })
            return
        }
        if (command.type === "show") {
            // The owner and Administrators read an event from any channel, and everyone else is told where it is
            const event = yield* named(yield* fresh(), command.name)
            yield* card(eventDetail(event, prefix, yield* Clock.currentTimeMillis))
            return
        }
        if (command.type === "dates") {
            const current = yield* fresh(),
                event = yield* named(current, command.name),
                calendar = event.calendar
            if (!calendar) {
                yield* reply(
                    event.state === "draft"
                        ? `Event ${event.name} has no dates yet. Set the first with ${code(`${prefix}event time ${event.name} …`)}`
                        : `The dates of event ${event.name} are no longer stored`,
                )
                return
            }
            const key = pageKey(config.serverId, message, "event", "dates", event.eventNo),
                after = command.next ? nextPosition<number>(key) : 0
            if (after === undefined) {
                yield* noNext(`!event dates ${event.name}`)
                return
            }
            const result = yield* ask(current, {
                type: "dates",
                eventNo: event.eventNo,
                ...(after ? { afterOccurrenceNo: after } : {}),
            })
            // Every change to the event renews the dates that have not ended, so a change between the two reads shows here
            if (
                result.type !== "dates" ||
                result.dates.some(
                    (d) => ["draft", "open", "started"].includes(d.state) && d.revision !== event.revision,
                )
            )
                return yield* Effect.fail(new EventsHandlingError({ stage: "response" }))
            rememberPosition(key, result.nextAfterOccurrenceNo)
            // One line per date: The number that rsvp takes, which a date keeps when others change, its start, and a state other than open
            yield* card({
                title: `Event ${event.name} dates`,
                description: result.dates
                    .map(
                        (d) =>
                            `**#${d.occurrenceNo}** ${at(d.startsAt)}${d.state === "open" ? "" : `, ${eventStates[d.state].toLowerCase()}`}, ${d.going} going${d.waitlisted ? `, ${d.waitlisted} waiting` : ""}`,
                    )
                    .join("\n"),
                fields: next(result.nextAfterOccurrenceNo ? `event dates ${event.name}` : undefined),
                note: `Reply with ${code(`${prefix}event rsvp ${event.name} <date> going|maybe|not-going|none`)}`,
            })
            return
        }
        if (command.type === "attendees") {
            const current = yield* fresh(),
                event = yield* named(current, command.name)
            const key = pageKey(config.serverId, message, "event", "attendees", event.eventNo, command.occurrenceNo),
                after = command.next ? nextPosition<string>(key) : ""
            if (after === undefined) {
                yield* noNext(`!event attendees ${event.name} ${command.occurrenceNo}`)
                return
            }
            const result = yield* ask(current, {
                type: "attendees",
                eventNo: event.eventNo,
                occurrenceNo: command.occurrenceNo,
                ...(after ? { afterUserId: after } : {}),
            })
            if (result.type !== "attendees") return yield* Effect.fail(new EventsHandlingError({ stage: "response" }))
            rememberPosition(key, result.nextAfterUserId)
            yield* card({
                title: `Event ${event.name}, date #${command.occurrenceNo}`,
                description:
                    result.attendees.map((a) => eventAttendeeText(a, message.author.id)).join("\n") || "No replies yet",
                fields: next(
                    result.nextAfterUserId ? `event attendees ${event.name} ${command.occurrenceNo}` : undefined,
                ),
            })
            return
        }
        if (command.type === "status") {
            const result = yield* ask(yield* fresh(), { type: "status", mentions: true })
            if (result.type !== "status") return yield* Effect.fail(new EventsHandlingError({ stage: "response" }))
            // Limits show only once they are nearly reached
            yield* card({
                title: "Events",
                fields: [
                    ["Status", onOff(result.settings.enabled)],
                    ["Discussion threads", onOff(result.settings.threads)],
                    ["Mentions in reminders", onOff(result.settings.mentions ?? true)],
                    ["Events", usage(result.definitions, 50)],
                ],
            })
            return
        }
        if (command.type === "delivery-status") {
            const current = yield* fresh(),
                event = yield* named(current, command.name)
            const key = pageKey(config.serverId, message, "event", "status", event.eventNo),
                after = command.next ? nextPosition<string>(key) : ""
            if (after === undefined) {
                yield* noNext(`!event status ${event.name}`)
                return
            }
            const result = yield* store.delivery({
                serverId: config.serverId,
                operation: { type: "status", eventNo: event.eventNo, ...(after ? { afterDeliveryId: after } : {}) },
            })
            if (result.type !== "deliveries") return yield* Effect.fail(new EventsHandlingError({ stage: "response" }))
            rememberPosition(key, result.nextAfterDeliveryId)
            const where = format.channelMention(event.channelId),
                once = event.calendar?.recurrence.type !== "daily" && event.calendar?.recurrence.type !== "weekly",
                notice = event.notice
            const reminder = (d: EventsDelivery) =>
                d.state === "queued"
                    ? `Due ${at(d.dueAt)}`
                    : d.state === "blocked"
                      ? `Due ${at(d.dueAt)}. Waiting until NeonFlux can post in ${where}`
                      : d.state === "reserved"
                        ? "Sending now"
                        : d.state === "uncertain"
                          ? `Not confirmed yet${d.postNo ? `, post #${d.postNo}` : ""}`
                          : `${{ sent: "Sent", failed: "Could not be sent", skipped: "Skipped", cancelled: "Cancelled" }[d.state]}, was due ${at(d.dueAt)}`
            // A one-date event names no date, and a repeating one names each date by when it starts
            const label = (d: EventsDelivery) =>
                `${once ? "" : `${at(d.startsAt)}, `}${duration(d.offsetMinutes * 60)} before`
            yield* card({
                title: `Event ${event.name} reminders`,
                description:
                    result.deliveries.map((d) => `**${label(d)}:** ${reminder(d)}`).join("\n") ||
                    (event.reminderOffsets.length ? "No reminders planned yet" : "Reminders are off"),
                fields: [
                    ["Event", eventStates[event.state]],
                    ["Card", yield* cardState(current, event)],
                    // Members who replied to a moved or cancelled date are told by DM, counted as the notice goes out
                    ...(notice
                        ? [
                              [
                                  "Notice",
                                  `${notice.done ? "Told" : "Telling members by DM. So far told"} ${notice.sent} member${notice.sent === 1 ? "" : "s"}${notice.failed ? `, ${notice.failed} could not be reached` : ""}`,
                              ] as const,
                          ]
                        : []),
                    ...next(result.nextAfterDeliveryId ? `event status ${event.name}` : undefined),
                ],
                ...(result.deliveries.some((d) => d.state === "uncertain" && d.postNo)
                    ? {
                          note: `Check a reminder that is not confirmed with ${code(`${prefix}event reconcile ${event.name} <post>`)}`,
                      }
                    : {}),
            })
            return
        }
        if (command.type === "forget" && !command.confirmed) {
            const event = yield* named(yield* fresh(), command.name)
            yield* reply(
                `Forgetting removes event ${event.name} with its RSVPs and reminder history. Posted messages stay\nConfirm: ${code(`${prefix}event forget ${event.name} confirm`)}`,
            )
            return
        }
        const createdAt = yield* sourceTimestamp(message)
        if (command.type === "reconcile") {
            const permission = yield* fresh(),
                event = yield* named(permission, command.name)
            const postNo = command.postNo ?? event.cardPostNo
            if (!publishing || !postNo) {
                yield* reply(
                    `Event ${event.name} has no posted card. Find a reminder's post number with ${code(`${prefix}event status ${event.name}`)}`,
                )
                return
            }
            const tracked = yield* publishing.query({
                serverId: config.serverId,
                actor: permission.actor,
                operation: { type: "post-show", postNo },
            })
            if (
                tracked.type !== "post" ||
                tracked.post.consumer?.type !== "event" ||
                tracked.post.consumer.eventNo !== event.eventNo
            )
                return yield* Effect.fail(new EventsHandlingError({ stage: "grant" }))
            const post = tracked.post
            if (!post.messageId) {
                yield* reply(unknownMessage(post))
                return
            }
            const authority = yield* readPublishingAuthority(
                client,
                config.serverId,
                message.author.id,
                post.channelId,
                false,
                true,
                false,
                "post",
            )
            if (authority.botId !== post.botId) return yield* Effect.fail(new EventsHandlingError({ stage: "grant" }))
            const native = yield* client.messages.fetch(
                { channelId: post.channelId, id: post.messageId },
                { timeoutMs: 5000 },
            )
            yield* verifyPublishingMessage(native, {
                serverId: config.serverId,
                channelId: post.channelId,
                messageId: post.messageId,
                botId: post.botId,
                verifiedChannel: authority.channel!,
            })
            const content = publishingMessageContent(native)
            if (!content) return yield* Effect.fail(new EventsHandlingError({ stage: "grant" }))
            const result = yield* publishing.reconcile({
                serverId: config.serverId,
                actor: moderationActor(authority),
                messageId: message.id,
                createdAt,
                postNo,
                attemptId: post.attempt.attemptId,
                expectedGeneration: post.generation,
                observation: {
                    originServerId: config.serverId,
                    observedAt: yield* Clock.currentTimeMillis,
                    messageId: native.id,
                    channelId: native.channelId,
                    botId: native.author.id,
                    content,
                },
            })
            yield* reply(
                checkedPost(
                    result.post,
                    `${tracked.post.consumer.purpose === "reminder" ? "The reminder" : "The card"} of event ${event.name}`,
                ),
            )
            return
        }
        if (command.type === "rsvp") {
            const current = yield* fresh(),
                event = yield* named(current, command.name)
            const result = yield* store.rsvp({
                serverId: config.serverId,
                context: current,
                messageId: message.id,
                createdAt,
                eventNo: event.eventNo,
                ...(command.occurrenceNo ? { occurrenceNo: command.occurrenceNo } : {}),
                choice: command.choice,
            })
            if (worker) yield* worker.notify()
            const date = `Event ${event.name} on ${at(result.occurrence.startsAt)}`
            yield* reply(
                !result.accepted && !result.duplicate
                    ? `${date}: Your reply was not accepted`
                    : `${date}: ${result.rsvp ? eventAttendeeText(result.rsvp, message.author.id) : "Your reply is recorded"}`,
            )
            return
        }
        // Chat changes apply to the current settings or event, so of two staff changes the later one wins
        let operation: EventsConfigurationOperation
        let destination = here
        let found: EventsDefinition | undefined
        let movedTo: number | undefined
        if (command.type === "create") {
            operation = { ...command }
            destination = command.channelId
        } else if (command.type === "module" || command.type === "threads" || command.type === "mentions") {
            const current = yield* ask(yield* fresh(), { type: "settings" })
            if (current.type !== "settings") return yield* Effect.fail(new EventsHandlingError({ stage: "response" }))
            operation = {
                type: command.type === "module" ? "settings" : command.type,
                enabled: command.enabled,
                expectedRevision: current.settings.revision,
            }
        } else {
            const staff = yield* fresh(),
                event = yield* named(staff, command.name),
                target = { eventNo: event.eventNo, expectedRevision: event.revision }
            found = event
            destination = event.channelId
            if (command.type === "forget") operation = { type: "forget", ...target, confirm: "forget" }
            else if (
                command.type === "change" &&
                command.change.type === "publish" &&
                (event.state === "open" || event.state === "started") &&
                event.cardPostNo
            ) {
                // The card was posted before, so it is posted again only once its message is gone
                if (!publishing) {
                    yield* reply(notSetUp("Publishing"))
                    return
                }
                const tracked = yield* publishing.query({
                    serverId: config.serverId,
                    actor: staff.actor,
                    operation: { type: "post-show", postNo: event.cardPostNo },
                })
                if (tracked.type !== "post") return yield* Effect.fail(new EventsHandlingError({ stage: "response" }))
                const post = tracked.post
                if (post.outcome === "pending" || (!post.messageId && post.outcome !== "failed")) {
                    yield* reply(
                        post.outcome === "pending"
                            ? `The card of event ${event.name} is on its way`
                            : `It is not known whether the card of event ${event.name} was posted, so no second one is. Check it with ${code(`${prefix}event reconcile ${event.name}`)}`,
                    )
                    return
                }
                const posted = post.messageId
                    ? yield* client.messages
                          .fetch({ channelId: post.channelId, id: post.messageId }, { timeoutMs: 5000 })
                          .pipe(
                              Effect.catch((error) =>
                                  // A forum post that moderators deleted took its card with it. That NeonFlux can still post in the forum is
                                  // checked below, since Fluxer reports a post it may not see as missing too
                                  errors.isNotFound(error, "message") ||
                                  (errors.isNotFound(error, "channel") && post.channelId !== event.channelId)
                                      ? Effect.succeed(undefined)
                                      : Effect.fail(error),
                              ),
                          )
                    : undefined
                if (posted) {
                    const url = messageLink(posted.id, posted.channelId, config.serverId)
                    yield* reply(
                        `The card of event ${event.name} is still in ${format.channelMention(posted.channelId)}, so no second one is posted${url ? `. [Open it](${url})` : ""}`,
                    )
                    return
                }
                operation = { type: "repost", ...target, postNo: event.cardPostNo }
            } else if (command.type === "change") {
                const change = command.change
                if (change.type === "destination") destination = change.channelId
                if (change.type !== "template" || change.templateName === null) operation = { ...change, ...target }
                else {
                    if (!publishing) {
                        yield* reply(notSetUp("Publishing"))
                        return
                    }
                    // The event copies the template as it is now
                    const template = yield* publishing.query({
                        serverId: config.serverId,
                        actor: staff.actor,
                        operation: { type: "draft-show", kind: "template", name: change.templateName },
                    })
                    if (template.type !== "draft")
                        return yield* Effect.fail(new EventsHandlingError({ stage: "response" }))
                    operation = { ...change, ...target, expectedTemplateRevision: template.draft.revision }
                }
            } else if (command.type === "move") {
                const current = event.calendar
                if (!current) {
                    yield* reply(`Set the first date with ${code(`${prefix}event time ${event.name} …`)} first`)
                    return
                }
                const [date] = yield* calendarFailure(() =>
                    expandCivilCalendar(command.localMinute, current.zone, command.fold),
                )
                if (date!.instantAt <= (yield* Clock.currentTimeMillis)) {
                    yield* reply("Choose a time in the future")
                    return
                }
                movedTo = date!.instantAt
                operation = {
                    type: "move",
                    ...target,
                    occurrenceNo: command.occurrenceNo,
                    fold: command.fold,
                    date: {
                        localMinute: date!.localMinute,
                        startsAt: date!.instantAt,
                        endsAt: date!.instantAt + current.durationMinutes * 60000,
                        offsetMinutes: date!.offsetMinutes,
                    },
                }
            } else {
                const current = event.calendar
                if (command.type === "repeat" && !current) {
                    yield* reply(
                        `Set the first date with ${code(`${prefix}event time ${event.name} …`)} before choosing repeat`,
                    )
                    return
                }
                // Once a published repeat has begun, a new time keeps the dates its count has left, and a new repeat continues
                // from its next date that has not started
                const resume = event.resume
                if (command.type === "time" && resume?.count === 0) {
                    yield* reply(
                        `Every date of this repeat has started, so no date is left to move. Choose a new repeat with ${code(`${prefix}event repeat ${event.name} …`)}`,
                    )
                    return
                }
                const recurrence =
                    resume?.count !== undefined && current?.recurrence.type !== "none"
                        ? { ...current!.recurrence, count: resume.count }
                        : current?.recurrence
                const calendar = yield* calendarFailure(() =>
                    command.type === "time"
                        ? createEventCalendar(
                              command.localMinute,
                              command.zone,
                              command.durationMinutes,
                              command.fold,
                              recurrence,
                          )
                        : createEventCalendar(
                              resume?.localMinute ?? current!.localMinute,
                              current!.zone,
                              current!.durationMinutes,
                              current!.fold,
                              command.recurrence,
                          ),
                )
                if (calendar.dates[0]!.startsAt <= (yield* Clock.currentTimeMillis)) {
                    yield* reply("The first date must start in the future. Choose a later start")
                    return
                }
                operation = { type: "calendar", ...target, calendar }
            }
        }
        const isWrite =
            operation.type === "publish" ||
            operation.type === "repost" ||
            operation.type === "destination" ||
            (found?.cardPostNo !== undefined && !["settings", "cancel", "forget", "reconcile"].includes(operation.type))
        if (!isWrite && operation.type !== "create") destination = here
        const result = yield* store.manage({
            serverId: config.serverId,
            messageId: message.id,
            createdAt,
            context: yield* readEventsContext(client, config.serverId, message.author.id, destination, {
                staff: true,
                write: isWrite,
                hasEmbed: true,
                forum: "forum",
            }),
            operation,
        })
        if (result.duplicate) {
            yield* reply("This command was already handled, so nothing changed again")
            return
        }
        if (worker) yield* worker.notify()
        if (result.type === "settings") {
            if (command.type === "module" && !result.settings.enabled) forgetEventCards(client, config.serverId)
            yield* reply(
                command.type === "threads"
                    ? result.settings.threads
                        ? "Events published from now on get a discussion thread"
                        : "Discussion threads are off"
                    : command.type === "mentions"
                      ? result.settings.mentions
                          ? "Reminders mention the members who are going to that date, up to 50"
                          : "Reminders mention nobody"
                      : result.settings.enabled
                        ? "Events are on. A reminder that came due while events were off still goes out if its five minutes have not passed"
                        : "Events are off. Events and replies are kept",
            )
        } else if (result.type === "forgotten") {
            forgetEventCard(client, config.serverId, result.eventNo)
            yield* reply(
                result.complete
                    ? `Event ${found!.name} forgotten. Posted messages stay`
                    : `Event ${found!.name} is being forgotten, which takes a while. Posted messages stay`,
            )
        } else {
            if (command.type === "change" && (command.change.type === "cancel" || operation.type === "repost"))
                forgetEventCard(client, config.serverId, result.event.eventNo)
            let posted: string | undefined
            if (result.grant) {
                const status = code(`${prefix}event status ${result.event.name}`)
                if (!publishing) {
                    yield* reply(
                        `Event ${result.event.name} is saved, but its card was not posted. ${notSetUp("Publishing")}`,
                    )
                    return
                }
                // The backend renders the card, and the bot publishes the content it granted
                const outcome = yield* performPublishingGrant(
                    publishing,
                    config.serverId,
                    result.grant.actorId,
                    client,
                    result.grant,
                    () =>
                        readEventsContext(client, config.serverId, result.grant!.actorId, result.grant!.channelId, {
                            staff: true,
                            write: true,
                            hasEmbed: !!result.grant!.content.embed,
                            forum: "post",
                        }),
                )
                // A newly published card offers ✅, ❔ and ❌ for 1-tap RSVP, in its forum post when published in a forum
                if (result.grant.action === "send" && outcome.outcome === "sent" && outcome.messageId) {
                    const cardChannelId = outcome.threadId ?? result.grant.channelId
                    yield* seedEventReactions(client, { id: outcome.messageId, channelId: cardChannelId })
                    rememberEventCard(client, config.serverId, {
                        eventNo: result.event.eventNo,
                        channelId: result.event.channelId,
                        cardChannelId,
                        messageId: outcome.messageId,
                    })
                }
                posted = outcome.missing
                    ? `The card was deleted from the channel. Post it again with ${code(`${prefix}event publish ${result.event.name}`)}`
                    : grantOutcome(
                          outcome,
                          `The card of event ${result.event.name}`,
                          result.grant,
                          code(`${prefix}event reconcile ${result.event.name}`),
                          status,
                      )
            }
            // A new event shows its whole detail. A change names what changed, followed by what happened to its posted card
            if (command.type === "create") {
                if (posted) yield* reply(posted)
                yield* card(eventDetail(result.event, prefix, yield* Clock.currentTimeMillis))
            } else
                yield* reply(
                    command.type === "change" && command.change.type === "publish" && posted
                        ? posted
                        : [eventChange(command, result.event, movedTo), posted].filter(Boolean).join(". "),
                )
        }
    }).pipe(
        Effect.catch((error) =>
            reply(
                error instanceof EventsStoreError
                    ? withPrefix(eventsErrorMessage(error), prefix)
                    : error instanceof CivilCalendarError
                      ? error.message
                      : error instanceof ComposerPermissionError && error.stage === "administrator"
                        ? "Only the server owner or an administrator can manage events"
                        : "NeonFlux could not check your access, the event's channel or its posted card. Check the event before you try again",
            ),
        ),
    )
}
