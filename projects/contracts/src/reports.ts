import { Schema } from "effect"
import { Id, Ids, Int, IsoTime, List, Millis, Str, origin } from "./common.ts"
import { ModerationActor } from "./shared.ts"

// Member reports, see docs/BOT.md#member-reports. The staff channel and the hourly limit are moderation settings

/** A report keeps at most this much of the message and of a reason, and a card shows the newest reporters */
export const REPORT_QUOTE_LENGTH = 1000,
    REPORT_REASON_LENGTH = 300,
    REPORT_REPORTERS_SHOWN = 5
/** How long a report's text and reporters are kept after its last report, and how long its card's reactions work */
export const REPORT_KEPT_DAYS = 30
/** The author's earlier cases are counted up to this many */
export const REPORT_CASES_COUNTED = 100
/** How long the timeout reaction of a card lasts */
export const REPORT_TIMEOUT_SECONDS = 3600
/** Members staff can block from reporting */
export const REPORT_BLOCKS = 500
export const REPORT_BLOCKS_PAGE = 10
/** Waiting reports the bot reads at once when it can post again */
export const REPORT_WAITING_PAGE = 10

/** One member's report of a message. reason is empty when they gave none */
export const ReportEntry = Schema.Struct({ reporterId: Id, reason: Str(REPORT_REASON_LENGTH), createdAt: Millis })
export type ReportEntry = typeof ReportEntry.Type
export const ReportAuthor = Schema.Literals(["member", "bot", "webhook"])
export type ReportAuthor = typeof ReportAuthor.Type
/**
 * One reported message and its card. reporters holds the newest first, and count every report. cases is how many moderation cases the
 * author had at the last read, up to REPORT_CASES_COUNTED. cardId is null while the report waits for its card, which happens when
 * NeonFlux could not post in the staff channel or everyone could read it
 */
export const Report = Schema.Struct({
    reportNo: Int(1),
    messageId: Id,
    channelId: Id,
    authorId: Id,
    author: ReportAuthor,
    content: Str(REPORT_QUOTE_LENGTH),
    attachments: Int(),
    count: Int(1),
    reporters: List(ReportEntry, REPORT_REPORTERS_SHOWN),
    cases: Int(0, REPORT_CASES_COUNTED),
    cardChannelId: Id,
    cardId: Schema.NullOr(Id),
    handledBy: Schema.optionalKey(Id),
    deleteCaseNo: Schema.optionalKey(Int(1)),
    timeoutCaseNo: Schema.optionalKey(Int(1)),
    createdAt: Millis,
})
export type Report = typeof Report.Type

/**
 * A member's report of a message the bot just read. authorProtected says the author owns the server or holds a staff permission, which
 * the bot read, and the backend adds the roles staff classes name
 */
export const ReportSubmitRequest = Schema.Struct({
    ...origin,
    serverId: Id,
    messageId: Id,
    createdAt: Millis,
    reporter: Schema.Struct({ userId: Id, timeoutUntil: Schema.NullOr(IsoTime) }),
    reason: Str(REPORT_REASON_LENGTH),
    message: Schema.Struct({
        messageId: Id,
        channelId: Id,
        authorId: Id,
        author: ReportAuthor,
        authorRoleIds: Ids(1000),
        authorProtected: Schema.Boolean,
        content: Str(REPORT_QUOTE_LENGTH),
        attachments: Int(0, 1000),
    }),
})
export type ReportSubmitRequest = typeof ReportSubmitRequest.Type
/** Why nothing was recorded. limit names the hourly limit that applied */
export const ReportRefusal = Schema.Literals(["off", "blocked", "limit", "repeated", "self", "staff", "unavailable"])
export type ReportRefusal = typeof ReportRefusal.Type
export const ReportSubmitResult = Schema.Union([
    Schema.Struct({
        type: Schema.Literal("refused"),
        reason: ReportRefusal,
        limit: Schema.optionalKey(Int(1)),
        /** When a member at the limit can report again */
        nextAt: Schema.optionalKey(Millis),
    }),
    Schema.Struct({ type: Schema.Literal("recorded"), report: Report }),
])
export type ReportSubmitResult = typeof ReportSubmitResult.Type

/**
 * channel is the staff channel or null while reports are off, and whether reports wait for a card. waiting lists the oldest of those. card
 * is the report whose card a message is. blocks pages after the last member shown
 */
export const ReportQueryRequest = Schema.Struct({
    ...origin,
    serverId: Id,
    operation: Schema.Union([
        Schema.Struct({ type: Schema.Literal("channel") }),
        Schema.Struct({ type: Schema.Literal("waiting") }),
        Schema.Struct({ type: Schema.Literal("card"), cardId: Id }),
        Schema.Struct({ type: Schema.Literal("status"), actor: ModerationActor }),
        Schema.Struct({
            type: Schema.Literal("blocks"),
            actor: ModerationActor,
            afterUserId: Schema.optionalKey(Id),
        }),
    ]),
})
export type ReportQueryRequest = typeof ReportQueryRequest.Type
export const ReportQueryResult = Schema.Union([
    Schema.Struct({ type: Schema.Literal("channel"), channelId: Schema.NullOr(Id), waiting: Schema.Boolean }),
    Schema.Struct({ type: Schema.Literal("waiting"), reports: List(Report, REPORT_WAITING_PAGE) }),
    Schema.Struct({ type: Schema.Literal("card"), report: Schema.NullOr(Report) }),
    /** open counts reports nobody handled yet, and waiting those without a card, each up to 100 */
    Schema.Struct({
        type: Schema.Literal("status"),
        channelId: Schema.NullOr(Id),
        hourlyLimit: Int(1),
        open: Int(0, 100),
        waiting: Int(0, 100),
        blocked: Int(0, REPORT_BLOCKS),
    }),
    Schema.Struct({
        type: Schema.Literal("blocks"),
        userIds: Ids(REPORT_BLOCKS_PAGE),
        nextAfterUserId: Schema.optionalKey(Id),
    }),
])
export type ReportQueryResult = typeof ReportQueryResult.Type

/**
 * card records the card the bot posted and its channel, or with null that staff cannot see the report's newest state yet. acted records a case that a card's reaction opened, which the backend checks against the case.
 * handled closes the report without an action. block and unblock decide who may report
 */
export const ReportOperation = Schema.Union([
    Schema.Struct({
        type: Schema.Literal("card"),
        reportNo: Int(1),
        card: Schema.NullOr(Schema.Struct({ channelId: Id, messageId: Id })),
    }),
    Schema.Struct({ type: Schema.Literal("acted"), reportNo: Int(1), caseNo: Int(1), actor: ModerationActor }),
    Schema.Struct({ type: Schema.Literal("handled"), reportNo: Int(1), actor: ModerationActor }),
    Schema.Struct({ type: Schema.Literal("block"), userId: Id, actor: ModerationActor }),
    Schema.Struct({ type: Schema.Literal("unblock"), userId: Id, actor: ModerationActor }),
])
export type ReportOperation = typeof ReportOperation.Type
export const ReportManageRequest = Schema.Struct({ ...origin, serverId: Id, operation: ReportOperation })
export type ReportManageRequest = typeof ReportManageRequest.Type
export const ReportManageResult = Schema.Union([
    /** A report that expired meanwhile is null */
    Schema.Struct({ type: Schema.Literal("report"), report: Schema.NullOr(Report) }),
    /** changed is false when the member already was, or was not, blocked */
    Schema.Struct({ type: Schema.Literal("block"), userId: Id, blocked: Schema.Boolean, changed: Schema.Boolean }),
])
export type ReportManageResult = typeof ReportManageResult.Type
