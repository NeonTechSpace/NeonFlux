import { Schema } from "effect"
import { Cursor, Id, Int, IsoTime, List, Millis, Text, Token, origin } from "./common.ts"
import { ModerationSource } from "./shared.ts"
import {
    CIVIL_HORIZON_DAYS,
    CIVIL_LAST_MINUTE,
    CIVIL_WINDOW,
    CivilFoldPolicy,
    CivilLocalMinute,
    CivilOffset,
    CivilResume,
    CivilSkipped,
    CivilZoneName,
    civilAt,
    civilIntent,
    civilLocalAt,
    civilSeries,
    type CivilRecurrence,
} from "./civil.ts"
import {
    EVENTS_REMINDER_MAX_MINUTES,
    EVENTS_REMINDER_RANGE_MINUTES,
    PublishingContent,
    PublishingEventConsumer,
    PublishingGrant,
    PublishingName,
    PublishingProvenance,
    PublishingSource,
    publishingGrantFields,
} from "./publishing-base.ts"
import { SchedulesContext } from "./schedules.ts"

export const EVENTS_DAY = 86400000,
    EVENTS_BATCH = 20,
    /** Posted cards per card-index page, which the bot reads to the end */
    EVENTS_CARD_PAGE = 50,
    /** Members one card-missed request asks about */
    EVENTS_MISSED_PAGE = 50,
    /** Answers one card-answers page looks at */
    EVENTS_ANSWER_PAGE = 200,
    /** Members told per notice page, which is one worker pass, and dates listed in one member's notice */
    EVENTS_NOTICE_PAGE = 10,
    EVENTS_NOTICE_DATES = 5,
    /** Members one reminder mentions at most */
    EVENTS_REMINDER_MENTIONS = 50,
    /** Events one server can have that are not cancelled or over */
    EVENTS_OPEN = 50
const optional = Schema.optionalKey
const name = PublishingName
const requestName = Schema.String.check(
    Schema.makeFilter((value) => Schema.is(PublishingName)(value.trim().toLowerCase())),
)
/**
 * An event description has at most 1000 code units in chat, the dashboard and requests. Its staff detail reply adds at most about 900
 * code units of name, a 256-unit title, times, a 128-unit zone and labels, so in plain text the whole card stays within one 2000-unit
 * Fluxer message, of which the reply style fills 1900
 */
export const EVENTS_DESCRIPTION_LIMIT = 1000
const description = Schema.Union([Schema.Literal(""), Text(EVENTS_DESCRIPTION_LIMIT)])
export const EventsChoice = Schema.Literals(["going", "maybe", "not-going", "none"])
export type EventsChoice = typeof EventsChoice.Type
export const EventsLifecycle = Schema.Literals(["draft", "open", "started", "completed", "cancelled"])
export type EventsLifecycle = typeof EventsLifecycle.Type
export const EventsAllocation = Schema.Literals(["seat", "waitlist", "none"])
export const EventsDeliveryState = Schema.Literals([
    "queued",
    "blocked",
    "reserved",
    "sent",
    "failed",
    "uncertain",
    "skipped",
    "cancelled",
])
export const EventsCapacity = Schema.NullOr(Int(1))
export type EventsCapacity = typeof EventsCapacity.Type
export { EVENTS_REMINDER_MAX_MINUTES, EVENTS_REMINDER_RANGE_MINUTES }
/**
 * Reminders per event. A change cancels and queues the reminders of up to 26 stored dates in one transaction, at most 520 rows and
 * about 1,000 document writes, well inside Convex's per-transaction limits with room for the dates the change updates
 */
export const EVENTS_REMINDERS = 20
export const EventsReminderOffsets = List(Int(1, EVENTS_REMINDER_RANGE_MINUTES), EVENTS_REMINDERS).check(
    Schema.makeFilter((v) => new Set(v).size === v.length),
)
export type EventsReminderOffsets = typeof EventsReminderOffsets.Type
/**
 * A repeat's date lasts at most the 180-day window repeats store dates in. A repeat's dates are at least a day apart, so an event
 * has at most about 200 dates running at once, which one change reads and updates in a single transaction. A single date runs
 * alongside no other, so it may last until the last minute a calendar supports
 */
export const EVENTS_DURATION_MAX_MINUTES = CIVIL_HORIZON_DAYS * 1440
const LAST_MINUTE = Date.parse(`${CIVIL_LAST_MINUTE}Z`)
/** Whether a calendar has more than one date. A repeat of one date is a single date */
export const eventsRepeats = (r: CivilRecurrence) => r.type !== "none" && r.count !== 1
/** Why a calendar's date cannot last durationMinutes, or undefined when it can */
export function eventsDurationProblem(v: {
    localMinute: string
    recurrence: CivilRecurrence
    durationMinutes: number
}) {
    if (!Number.isSafeInteger(v.durationMinutes) || v.durationMinutes < 1)
        return "A date lasts a whole number of minutes, at least 1"
    if (eventsRepeats(v.recurrence))
        return v.durationMinutes > EVENTS_DURATION_MAX_MINUTES
            ? `A date of a repeat lasts at most ${EVENTS_DURATION_MAX_MINUTES} minutes (180 days), the window a repeat stores its dates in`
            : undefined
    return Date.parse(`${v.localMinute}Z`) + v.durationMinutes * 60000 > LAST_MINUTE
        ? "This date would end after 9999-12-31, the last date a calendar supports"
        : undefined
}
/**
 * The longest reminder lead in minutes for a calendar. A single date is stored when it is set, so its reminder may come any time
 * before it. A repeat with more than 26 dates stores its next 26 and adds each later date with its reminders when an earlier one
 * starts, so a later date is stored 26 of its steps ahead, or 180 days ahead when that is sooner. One day of that stays free for
 * the retention run that adds the date and for clock changes in the zone, as 179 of the 180 days do. A repeat of at most 26 dates
 * stores its later dates as they come 180 days ahead
 */
export function eventsReminderMaxMinutes(v: { localMinute: string; recurrence: CivilRecurrence }) {
    const r = v.recurrence
    if (r.type === "none" || r.count === 1) return EVENTS_REMINDER_RANGE_MINUTES
    if (civilLocalAt(v, CIVIL_WINDOW) === undefined) return EVENTS_REMINDER_MAX_MINUTES
    const stepDays = r.interval * (r.type === "weekly" ? 7 : 1)
    return Math.min(EVENTS_REMINDER_MAX_MINUTES, (CIVIL_WINDOW * stepDays - 1) * 1440)
}
/** Why reminders at these offsets would not come for every date of a calendar, or undefined when they do */
export function eventsReminderProblem(
    calendar: { localMinute: string; recurrence: CivilRecurrence },
    offsets: readonly number[],
) {
    const max = eventsReminderMaxMinutes(calendar)
    if (!offsets.some((offset) => offset > max)) return undefined
    return max === EVENTS_REMINDER_MAX_MINUTES
        ? `A reminder of a repeat comes at most ${max} minutes (179 days) before a date, since NeonFlux stores a repeat's later date once it is 180 days ahead`
        : `A reminder of this repeat comes at most ${max} minutes (${max / 1440} days) before a date, since NeonFlux stores its next 26 dates and adds each later date with its reminders as an earlier one starts`
}
const dateFields = { localMinute: CivilLocalMinute, startsAt: Int(), endsAt: Int(), offsetMinutes: CivilOffset }
const validDate = (v: EventsResolvedDate) =>
    v.endsAt > v.startsAt &&
    (v.endsAt - v.startsAt) % 60000 === 0 &&
    civilAt(v.localMinute, v.startsAt, v.offsetMinutes)
export const EventsResolvedDate = Schema.Struct(dateFields).check(Schema.makeFilter(validDate))
export type EventsResolvedDate = typeof EventsResolvedDate.Type
// Stored events keep their zone, so reading one back does not ask this runtime's zone database again
export const EventsCalendar = Schema.Struct({
    ...civilIntent,
    zone: CivilZoneName,
    durationMinutes: Int(1),
    dates: List(EventsResolvedDate, CIVIL_WINDOW),
}).check(
    Schema.makeFilter(
        (v) =>
            eventsDurationProblem(v) === undefined &&
            civilSeries(
                v,
                v.dates.map((d) => d.startsAt),
            ) &&
            v.dates.every((d) => d.endsAt - d.startsAt === v.durationMinutes * 60000),
    ),
)
export type EventsCalendar = typeof EventsCalendar.Type
const title = Schema.String.check(Schema.makeFilter((v) => v.trim().length > 0 && v.length <= 256))
/** How far the last notice to members whose dates changed has come */
export const EventsNoticeProgress = Schema.Struct({ sent: Int(), failed: Int(), done: Schema.Boolean })
/**
 * postId is the forum post that holds the card in a forum or media channel, and threadId the discussion thread started on the card
 * in another channel. next is the earliest date that has not ended, in a single event's answer, and resume is where a changed
 * repeat continues once its first date has started
 */
export const EventsDefinition = Schema.Struct({
    eventNo: Int(1),
    name,
    revision: Int(1),
    channelId: Id,
    title,
    description,
    capacity: EventsCapacity,
    reminderOffsets: EventsReminderOffsets,
    state: EventsLifecycle,
    participationStarted: Schema.Boolean,
    calendar: optional(EventsCalendar),
    next: optional(EventsResolvedDate),
    resume: optional(CivilResume),
    lastSkipped: optional(CivilSkipped),
    notice: optional(EventsNoticeProgress),
    template: optional(Schema.Struct({ name, revision: Int(1), content: PublishingContent })),
    cardPostNo: optional(Int(1)),
    postId: optional(Id),
    threadId: optional(Id),
    createdAt: Int(),
    updatedAt: Int(),
}).check(
    Schema.makeFilter(
        (v) =>
            v.updatedAt >= v.createdAt && ((v.state !== "open" && v.state !== "started") || v.calendar !== undefined),
    ),
)
export type EventsDefinition = typeof EventsDefinition.Type
export const EventsOccurrence = Schema.Struct({
    ...dateFields,
    eventNo: Int(1),
    occurrenceNo: Int(1),
    revision: Int(1),
    state: EventsLifecycle,
    participationStarted: Schema.Boolean,
    going: Int(),
    waitlisted: Int(),
    capacity: EventsCapacity,
    workGeneration: Int(),
}).check(Schema.makeFilter((v) => validDate(v) && (v.capacity === null || v.going <= v.capacity)))
export type EventsOccurrence = typeof EventsOccurrence.Type
export const EventsRsvp = Schema.Struct({
    eventNo: Int(1),
    occurrenceNo: Int(1),
    userId: Id,
    joinedAt: IsoTime,
    membershipGeneration: Int(1),
    revision: Int(1),
    choice: EventsChoice,
    allocation: EventsAllocation,
    queueOrder: optional(Int(1)),
    acceptedCreatedAt: Int(),
    acceptedMessageId: Id,
}).check(
    Schema.makeFilter(
        (v) =>
            (v.choice === "going" ? v.allocation !== "none" : v.allocation === "none") &&
            (v.allocation === "waitlist" ? v.queueOrder !== undefined : v.queueOrder === undefined),
    ),
)
export type EventsRsvp = typeof EventsRsvp.Type
/** mentions says whether reminders mention the members who are going. It is sent only to a bot that asked for it */
export const EventsSettings = Schema.Struct({
    enabled: Schema.Boolean,
    revision: Int(1),
    threads: Schema.Boolean,
    mentions: optional(Schema.Boolean),
})
export type EventsSettings = typeof EventsSettings.Type
const eventProvenance = PublishingProvenance.members[6]
export const EventsDeliveryGrant = Schema.Struct({
    ...publishingGrantFields,
    source: PublishingSource,
    provenance: eventProvenance,
    consumer: PublishingEventConsumer,
}).check(Schema.makeFilter(Schema.is(PublishingGrant)))
export type EventsDeliveryGrant = typeof EventsDeliveryGrant.Type
export const EventsManageResult = Schema.Union([
    Schema.Struct({ duplicate: Schema.Literal(true) }),
    Schema.Struct({ duplicate: Schema.Literal(false), type: Schema.Literal("settings"), settings: EventsSettings }),
    Schema.Struct({
        duplicate: Schema.Literal(false),
        type: Schema.Literal("event"),
        event: EventsDefinition,
        grant: optional(EventsDeliveryGrant),
    }),
    Schema.Struct({
        duplicate: Schema.Literal(false),
        type: Schema.Literal("forgotten"),
        eventNo: Int(1),
        complete: Schema.Boolean,
        removed: Int(),
    }),
])
export type EventsManageResult = typeof EventsManageResult.Type
/** A place in a member's replies, in event and date order */
export const EventsMemberCursor = Schema.Struct({ eventNo: Int(1), occurrenceNo: Int(1) })
export type EventsMemberCursor = typeof EventsMemberCursor.Type
export const EventsQueryResult = Schema.Union([
    Schema.Struct({ type: Schema.Literal("settings"), settings: EventsSettings }),
    Schema.Struct({
        type: Schema.Literal("status"),
        settings: EventsSettings,
        definitions: Int(0, 50),
        rsvps: Int(0),
        receipts: Int(0),
    }),
    Schema.Struct({
        type: Schema.Literal("events"),
        events: List(EventsDefinition, 20),
        nextBeforeEventNo: optional(Int(1)),
    }),
    /** The events of a channel that still go on, by their next date, or the ones that are over, newest first */
    Schema.Struct({
        type: Schema.Literal("agenda"),
        events: List(
            Schema.Struct({
                eventNo: Int(1),
                name,
                title,
                state: EventsLifecycle,
                /** The next date that has not started, or else the one that runs now */
                startsAt: optional(Int()),
                endsAt: optional(Int()),
            }),
            2 * EVENTS_OPEN,
        ),
        nextBeforeEventNo: optional(Int(1)),
    }),
    Schema.Struct({ type: Schema.Literal("event"), event: EventsDefinition }),
    Schema.Struct({
        type: Schema.Literal("dates"),
        dates: List(EventsOccurrence, 20),
        nextAfterOccurrenceNo: optional(Int(1)),
    }),
    Schema.Struct({
        type: Schema.Literal("attendees"),
        attendees: List(EventsRsvp, 20),
        nextAfterUserId: optional(Id),
    }),
    /** The actor's own Going and Maybe answers for dates of events in this channel that have not ended, soonest first */
    Schema.Struct({
        type: Schema.Literal("mine"),
        entries: List(
            Schema.Struct({
                eventNo: Int(1),
                name,
                title,
                occurrenceNo: Int(1),
                startsAt: Int(),
                choice: Schema.Literals(["going", "maybe"]),
                /** Going without a seat yet */
                waiting: optional(Schema.Literal(true)),
            }),
            20,
        ),
        more: Schema.Boolean,
        /** Where the next page of the member's replies starts. The bot reads every page and shows the soonest overall */
        nextCursor: optional(EventsMemberCursor),
    }),
])
export type EventsQueryResult = typeof EventsQueryResult.Type
export const EventsPromotionJob = Schema.Struct({
    eventNo: Int(1),
    occurrenceNo: Int(1),
    revision: Int(1),
    generation: Int(1),
    nextCheckAt: Int(),
    channelId: Id,
})
export type EventsPromotionJob = typeof EventsPromotionJob.Type
export const EventsPromotionBinding = Schema.Struct({
    eventNo: Int(1),
    occurrenceNo: Int(1),
    revision: Int(1),
    generation: Int(1),
    claimToken: Schema.String.check(Schema.makeFilter((v) => /^[a-f0-9]{32}$/.test(v))),
    rsvpRevision: Int(1),
    membershipGeneration: Int(1),
    userId: Id,
    joinedAt: IsoTime,
    queueOrder: Int(1),
})
export type EventsPromotionBinding = typeof EventsPromotionBinding.Type
export const EventsMemberTarget = Schema.Struct({
    eventNo: Int(1),
    occurrenceNo: Int(1),
    revision: Int(1),
    generation: Int(),
    userId: Id,
    joinedAt: IsoTime,
    membershipGeneration: Int(1),
    rsvpRevision: Int(1),
})
export type EventsMemberTarget = typeof EventsMemberTarget.Type
/** One changed date in a member's notice: When it starts now and when it started before, or that it was cancelled */
export const EventsNoticeDate = Schema.Struct({
    occurrenceNo: Int(1),
    choice: Schema.Literals(["going", "maybe"]),
    startsAt: Int(),
    fromStartsAt: Int(),
    cancelled: optional(Schema.Literal(true)),
})
export type EventsNoticeDate = typeof EventsNoticeDate.Type
/** Members to tell by DM that dates they replied Going or Maybe to changed. The backend counts them as claimed before the bot sends */
export const EventsNoticePage = Schema.Struct({
    eventNo: Int(1),
    revision: Int(1),
    title,
    channelId: Id,
    /** The whole event was cancelled. It is sent only to a bot that asked for it */
    cancelled: optional(Schema.Literal(true)),
    targets: List(
        Schema.Struct({
            userId: Id,
            /** The membership the replies were given in. A member who left or joined again since is not told */
            joinedAt: IsoTime,
            dates: List(EventsNoticeDate, EVENTS_NOTICE_DATES).check(Schema.isMinLength(1)),
            more: Int(),
        }),
        EVENTS_NOTICE_PAGE,
    ),
})
export type EventsNoticePage = typeof EventsNoticePage.Type
/** One published event card that takes reaction RSVPs. cardChannelId is the forum post when the destination is a forum */
export const EventsCardIndexEntry = Schema.Struct({
    eventNo: Int(1),
    channelId: Id,
    cardChannelId: Id,
    messageId: Id,
})
export type EventsCardIndexEntry = typeof EventsCardIndexEntry.Type
/** A member and the one RSVP emoji they hold, or answered with, on an event card */
export const EventsCardAnswer = Schema.Struct({
    userId: Id,
    choice: Schema.Literals(["going", "maybe", "not-going"]),
})
export type EventsCardAnswer = typeof EventsCardAnswer.Type
/**
 * A posted card to bring up to date: The next date of a repeat after one started, or that the event was cancelled. With reset, the reactions
 * on it answered an earlier date, so the bot takes them off and offers its own again
 */
export const EventsCardWork = Schema.Struct({
    eventNo: Int(1),
    postNo: Int(1),
    generation: Int(1),
    channelId: Id,
    messageId: Id,
    content: PublishingContent,
    reset: Schema.Boolean,
})
export type EventsCardWork = typeof EventsCardWork.Type
export const EventsWorkResult = Schema.Union([
    Schema.Struct({
        type: Schema.Literal("jobs"),
        jobs: List(EventsPromotionJob, 20),
        nextCursor: optional(EventsMemberCursor),
    }),
    Schema.Struct({ type: Schema.Literal("head"), claimed: Schema.Literal(false) }),
    Schema.Struct({
        type: Schema.Literal("member-targets"),
        targets: List(EventsMemberTarget, 20),
        nextCursor: optional(EventsMemberCursor),
    }),
    Schema.Struct({
        type: Schema.Literal("head"),
        claimed: Schema.Literal(true),
        binding: EventsPromotionBinding,
        leaseExpiresAt: Int(1),
    }),
    Schema.Struct({
        type: Schema.Literal("progress"),
        recorded: Schema.Boolean,
        promoted: optional(Schema.Boolean),
        /** What a member who got a seat is told. It is sent only to a bot that asked for it */
        seat: optional(Schema.Struct({ title, startsAt: Int() })),
    }),
    Schema.Struct({ type: Schema.Literal("notices"), page: optional(EventsNoticePage) }),
    Schema.Struct({
        type: Schema.Literal("card-index"),
        cards: List(EventsCardIndexEntry, EVENTS_CARD_PAGE),
        cursor: optional(Cursor),
    }),
    Schema.Struct({ type: Schema.Literal("card-missed"), userIds: List(Id, EVENTS_MISSED_PAGE) }),
    Schema.Struct({
        type: Schema.Literal("card-answers"),
        answers: List(EventsCardAnswer, EVENTS_ANSWER_PAGE),
        cursor: optional(Cursor),
    }),
    Schema.Struct({ type: Schema.Literal("card-work"), card: optional(EventsCardWork) }),
])
export type EventsWorkResult = typeof EventsWorkResult.Type
export const EventsDeliveryBinding = Schema.Struct({
    deliveryId: Token,
    eventNo: Int(1),
    occurrenceNo: Int(1),
    revision: Int(1),
    offsetMinutes: Int(1, EVENTS_REMINDER_RANGE_MINUTES),
})
export type EventsDeliveryBinding = typeof EventsDeliveryBinding.Type
export const EventsDelivery = Schema.Struct({
    ...EventsDeliveryBinding.fields,
    dueAt: Int(),
    startsAt: Int(),
    state: EventsDeliveryState,
    nextCheckAt: Int(),
    channelId: Id,
    postNo: optional(Int(1)),
    attemptId: optional(Token),
}).check(
    Schema.makeFilter(
        (v) =>
            v.dueAt === v.startsAt - v.offsetMinutes * 60000 &&
            (v.postNo === undefined) === (v.attemptId === undefined),
    ),
)
export type EventsDelivery = typeof EventsDelivery.Type
const threadTitle = Schema.String.check(Schema.makeFilter((v) => v.trim().length > 0 && v.length <= 256))
/** Discussion thread work: Start a thread on the card message, or archive and lock the thread or forum post once the event is over */
export const EventsThreadWork = Schema.Union([
    Schema.Struct({
        eventNo: Int(1),
        channelId: Id,
        title: threadTitle,
        action: Schema.Literal("open"),
        messageId: Id,
    }),
    Schema.Struct({
        eventNo: Int(1),
        channelId: Id,
        title: threadTitle,
        action: Schema.Literal("close"),
        threadId: Id,
    }),
])
export type EventsThreadWork = typeof EventsThreadWork.Type
export const EventsDeliveryResult = Schema.Union([
    Schema.Struct({ type: Schema.Literal("event"), event: EventsDefinition }),
    Schema.Struct({
        type: Schema.Literal("deliveries"),
        deliveries: List(EventsDelivery, 20),
        nextAfterDeliveryId: optional(Token),
        threads: optional(List(EventsThreadWork, 10)),
    }),
    Schema.Struct({
        type: Schema.Literal("reservation"),
        status: Schema.Literal("reserved"),
        grant: EventsDeliveryGrant,
    }),
    Schema.Struct({
        type: Schema.Literal("reservation"),
        status: Schema.Literals(["waiting", "skipped", "cancelled", "terminal"]),
    }),
    Schema.Struct({ type: Schema.Literal("progress"), recorded: Schema.Boolean }),
])
export type EventsDeliveryResult = typeof EventsDeliveryResult.Type
export const EventsContext = SchedulesContext
export type EventsContext = typeof EventsContext.Type
export const EventsSource = Schema.Struct({ ...ModerationSource.fields, serverId: Id, context: EventsContext })
export type EventsSource = typeof EventsSource.Type
export const EventsManageOperation = Schema.Union([
    Schema.Struct({ type: Schema.Literal("settings"), expectedRevision: Int(1), enabled: Schema.Boolean }),
    Schema.Struct({ type: Schema.Literal("threads"), expectedRevision: Int(1), enabled: Schema.Boolean }),
    Schema.Struct({
        type: Schema.Literal("create"),
        name: requestName,
        title: Text(256),
        description: optional(description),
        channelId: Id,
    }),
    Schema.Struct({
        type: Schema.Literal("calendar"),
        eventNo: Int(1),
        expectedRevision: Int(1),
        calendar: EventsCalendar,
    }),
    Schema.Struct({
        type: Schema.Literal("content"),
        eventNo: Int(1),
        expectedRevision: Int(1),
        title: Text(256),
        description,
    }),
    Schema.Struct({
        type: Schema.Literal("capacity"),
        eventNo: Int(1),
        expectedRevision: Int(1),
        capacity: EventsCapacity,
    }),
    Schema.Struct({
        type: Schema.Literal("reminders"),
        eventNo: Int(1),
        expectedRevision: Int(1),
        offsets: EventsReminderOffsets,
    }),
    Schema.Struct({
        type: Schema.Literal("template"),
        eventNo: Int(1),
        expectedRevision: Int(1),
        templateName: Schema.NullOr(requestName),
        expectedTemplateRevision: optional(Int(1)),
    }).check(Schema.makeFilter((value) => value.templateName === null || value.expectedTemplateRevision !== undefined)),
    /** Moves one date that has not started. It keeps its number and replies, in the event's zone and length */
    Schema.Struct({
        type: Schema.Literal("move"),
        eventNo: Int(1),
        expectedRevision: Int(1),
        occurrenceNo: Int(1),
        date: EventsResolvedDate,
        fold: CivilFoldPolicy,
    }),
    Schema.Struct({
        type: Schema.Literals(["publish", "cancel", "reconcile"]),
        eventNo: Int(1),
        expectedRevision: Int(1),
    }),
    Schema.Struct({
        type: Schema.Literal("forget"),
        eventNo: Int(1),
        expectedRevision: Int(1),
        confirm: Schema.Literal("forget"),
    }),
    Schema.Struct({ type: Schema.Literal("mentions"), expectedRevision: Int(1), enabled: Schema.Boolean }),
    /** Posts the card of a published event again, after the bot found the message of post postNo deleted or never sent */
    Schema.Struct({
        type: Schema.Literal("repost"),
        eventNo: Int(1),
        expectedRevision: Int(1),
        postNo: Int(1),
    }),
])
export type EventsManageOperation = typeof EventsManageOperation.Type
// Dashboard jobs can also change a draft's destination
export const EventsConfigurationOperation = Schema.Union([
    EventsManageOperation,
    Schema.Struct({ type: Schema.Literal("destination"), eventNo: Int(1), expectedRevision: Int(1), channelId: Id }),
])
export type EventsConfigurationOperation = typeof EventsConfigurationOperation.Type
export const EventsManageRequest = Schema.Struct({
    ...EventsSource.fields,
    operation: EventsConfigurationOperation,
})
export type EventsManageRequest = typeof EventsManageRequest.Type
export const EventsQueryRequest = Schema.Struct({
    serverId: Id,
    context: EventsContext,
    operation: Schema.Union([
        Schema.Struct({ type: Schema.Literal("settings"), mentions: optional(Schema.Literal(true)) }),
        Schema.Struct({ type: Schema.Literal("status"), mentions: optional(Schema.Literal(true)) }),
        Schema.Struct({ type: Schema.Literal("list"), beforeEventNo: optional(Int(1)) }),
        Schema.Struct({
            type: Schema.Literal("agenda"),
            past: optional(Schema.Literal(true)),
            beforeEventNo: optional(Int(1)),
        }),
        Schema.Struct({ type: Schema.Literal("show"), eventNo: Int(1) }),
        /** Event names are unique in a server, so the bot finds the event a command names this way */
        Schema.Struct({ type: Schema.Literal("show"), name: requestName }),
        Schema.Struct({ type: Schema.Literal("dates"), eventNo: Int(1), afterOccurrenceNo: optional(Int()) }),
        Schema.Struct({
            type: Schema.Literal("attendees"),
            eventNo: Int(1),
            occurrenceNo: Int(1),
            afterUserId: optional(Id),
        }),
        Schema.Struct({ type: Schema.Literal("mine"), cursor: optional(EventsMemberCursor) }),
    ]),
})
export type EventsQueryRequest = typeof EventsQueryRequest.Type
export const EventsRsvpRequest = Schema.Struct({
    ...EventsSource.fields,
    eventNo: Int(1),
    /** Without a number the backend answers for the event's earliest date that still takes RSVPs */
    occurrenceNo: optional(Int(1)),
    choice: EventsChoice,
    /** Present on a card reaction RSVP. cardChannelId is the forum post when in a forum, and removing names the emoji cleared */
    reaction: optional(
        Schema.Struct({
            cardChannelId: Id,
            removing: optional(Schema.Literals(["going", "maybe", "not-going"])),
        }),
    ),
})
export type EventsRsvpRequest = typeof EventsRsvpRequest.Type
export const EventsRsvpResult = Schema.Struct({
    duplicate: Schema.Boolean,
    accepted: Schema.Boolean,
    rsvp: Schema.NullOr(EventsRsvp),
    occurrence: EventsOccurrence,
})
export type EventsRsvpResult = typeof EventsRsvpResult.Type
export const EventsWorkRequest = Schema.Struct({
    serverId: Id,
    operation: Schema.Union([
        Schema.Struct({
            type: Schema.Literal("list"),
            cursor: optional(EventsMemberCursor),
            limit: optional(Int(1, EVENTS_BATCH)),
        }),
        Schema.Struct({ type: Schema.Literal("member-targets"), userId: Id, cursor: optional(EventsMemberCursor) }),
        Schema.Struct({
            type: Schema.Literal("claim"),
            eventNo: Int(1),
            occurrenceNo: Int(1),
            revision: Int(1),
            generation: Int(1),
            claimToken: EventsPromotionBinding.fields.claimToken,
        }),
        Schema.Struct({
            type: Schema.Literal("promote"),
            binding: EventsPromotionBinding,
            context: EventsContext,
            seat: optional(Schema.Literal(true)),
        }),
        Schema.Struct({ type: Schema.Literal("defer"), binding: EventsPromotionBinding }),
        Schema.Struct({
            ...origin,
            type: Schema.Literal("observe"),
            ...EventsMemberTarget.fields,
            generation: Int(1),
            observedAt: Millis,
            memberAbsent: Schema.Literal(true),
        }),
        Schema.Struct({ type: Schema.Literal("notice-claim"), cancelled: optional(Schema.Literal(true)) }),
        Schema.Struct({
            type: Schema.Literal("notice-outcome"),
            eventNo: Int(1),
            revision: Int(1),
            sent: Int(0, EVENTS_NOTICE_PAGE),
            failed: Int(0, EVENTS_NOTICE_PAGE),
        }),
        /** One page of the posted cards of open events, which tell the bot which reactions are RSVPs */
        Schema.Struct({ type: Schema.Literal("card-index"), cursor: optional(Cursor) }),
        /** Which of the members holding one emoji of a card changed their reaction while the bot could not see it */
        Schema.Struct({
            type: Schema.Literal("card-missed"),
            eventNo: Int(1),
            messageId: Id,
            held: List(EventsCardAnswer, EVENTS_MISSED_PAGE),
            /** When the bot began to read these reactions, which tells them from ones of before the card moved on to its next date */
            readAt: optional(Millis),
        }),
        /** One page of the answers members gave by reacting on a card, for the date it takes answers for now */
        Schema.Struct({
            type: Schema.Literal("card-answers"),
            eventNo: Int(1),
            messageId: Id,
            cursor: optional(Cursor),
        }),
        /** Whether any member has an answer that a leave could change */
        Schema.Struct({ type: Schema.Literal("answered") }),
        /** Claims the next posted card to bring up to date */
        Schema.Struct({ type: Schema.Literal("card-claim") }),
        Schema.Struct({
            type: Schema.Literal("card-done"),
            eventNo: Int(1),
            postNo: Int(1),
            generation: Int(1),
            outcome: Schema.Literals(["shown", "gone", "failed"]),
            /** Whether the members' reactions are off a card that was reset */
            cleared: Schema.Boolean,
        }),
    ]),
})
export type EventsWorkRequest = typeof EventsWorkRequest.Type
export const EventsAutomationContext = Schema.Struct({
    ...origin,
    observedAt: Millis,
    channelId: Id,
    botId: Id,
    botAuthorized: Schema.Literal(true),
})
export type EventsAutomationContext = typeof EventsAutomationContext.Type
export const EventsDeliveryRequest = Schema.Struct({
    serverId: Id,
    operation: Schema.Union([
        // Lists due reminders by the backend's clock
        Schema.Struct({ type: Schema.Literal("list") }),
        Schema.Struct({ type: Schema.Literal("status"), eventNo: Int(1), afterDeliveryId: optional(Token) }),
        Schema.Struct({ type: Schema.Literal("show"), eventNo: Int(1) }),
        Schema.Struct({
            type: Schema.Literal("reserve"),
            binding: EventsDeliveryBinding,
            context: EventsAutomationContext,
        }),
        Schema.Struct({ type: Schema.Literal("defer"), binding: EventsDeliveryBinding }),
        Schema.Struct({
            type: Schema.Literal("thread"),
            eventNo: Int(1),
            outcome: Schema.Literal("opened"),
            threadId: Id,
        }),
        Schema.Struct({
            type: Schema.Literal("thread"),
            eventNo: Int(1),
            outcome: Schema.Literals(["closed", "deferred"]),
        }),
    ]),
})
export type EventsDeliveryRequest = typeof EventsDeliveryRequest.Type
