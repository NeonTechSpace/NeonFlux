import { Schema } from "effect"
import { Appeal } from "./appeal.ts"
import { Id, Ids, Int, List, Millis, Str, Text, Token, origin } from "./common.ts"
import { ModerationActionGrant } from "./moderation.ts"
import { ModerationActor } from "./shared.ts"

// The bot's live checks of website viewers' access to private cases and private case or appeal actions

const optional = Schema.optionalKey
const caseNo = Int(1),
    appealNo = Int(1),
    reason = Text(500)

/** Private case and appeal actions queued behind privateDataRoleId and re-verified by the bot before execution */
export const PrivateDataActionOperation = Schema.Union([
    Schema.Struct({ type: Schema.Literal("case-reason"), caseNo, reason }),
    Schema.Struct({ type: Schema.Literal("case-void"), caseNo }),
    Schema.Struct({ type: Schema.Literal("case-erase"), caseNo, confirm: Schema.Literal("erase") }),
    Schema.Struct({ type: Schema.Literal("appeal-approve"), appealNo, reason }),
    Schema.Struct({ type: Schema.Literal("appeal-reject"), appealNo, reason }),
])
export type PrivateDataActionOperation = typeof PrivateDataActionOperation.Type
export const PrivateDataActionJob = Schema.Struct({
    id: Token,
    actorId: Id,
    operation: PrivateDataActionOperation,
    state: Schema.Literals(["queued", "applied", "failed"]),
    createdAt: Millis,
    expiresAt: Millis,
    error: optional(Str(512)),
})
export type PrivateDataActionJob = typeof PrivateDataActionJob.Type

export const PrivateAccessReadyRequest = Schema.Struct({ serverId: Id })
export type PrivateAccessReadyRequest = typeof PrivateAccessReadyRequest.Type
/** Website viewers waiting for the bot to check their access to private cases, and queued private case or appeal actions */
export const PrivateAccessReady = Schema.Struct({
    checks: List(Schema.Struct({ userId: Id }), 10),
    actions: optional(List(PrivateDataActionJob, 4)),
})
export type PrivateAccessReady = typeof PrivateAccessReady.Type
const read = { originServerId: Schema.String, isOwner: Schema.Boolean, present: Schema.Boolean, roleIds: Ids(1000) },
    failed = { failed: Schema.Literal(true) }
/**
 * The bot's fresh read of one viewer for /private-data/record: whether they own the server and the roles they hold. present is false
 * when they are not a member, and failed reports that Fluxer could not be read
 */
export const PrivateAccessAnswer = Schema.Union([Schema.Struct(read), Schema.Struct(failed)])
export type PrivateAccessAnswer = typeof PrivateAccessAnswer.Type
const viewer = { serverId: Id, userId: Id }
export const PrivateAccessRecordRequest = Schema.Union([
    Schema.Struct({ ...viewer, ...read }),
    Schema.Struct({ ...viewer, ...failed }),
])
export type PrivateAccessRecordRequest = typeof PrivateAccessRecordRequest.Type
/** recorded is false for a late answer, since the website already reports that the bot did not answer */
export const PrivateAccessRecordResult = Schema.Struct({ recorded: Schema.Boolean })
export type PrivateAccessRecordResult = typeof PrivateAccessRecordResult.Type
export const PrivateDataExecuteRequest = Schema.Union([
    Schema.Struct({
        ...origin,
        serverId: Id,
        jobId: Token,
        actorId: Id,
        observedAt: Millis,
        actor: ModerationActor,
        present: Schema.Boolean,
        actorTimedOut: Schema.Boolean,
        /** The bot tells the member about a decided appeal */
        tellsAppeals: optional(Schema.Literal(true)),
    }),
    Schema.Struct({ serverId: Id, jobId: Token, actorId: Id, failed: Schema.Literal(true) }),
])
export type PrivateDataExecuteRequest = typeof PrivateDataExecuteRequest.Type
/** grant is set for a voided warning case so the bot delivers its moderation log entry, and appeal for a decided appeal, whose member the bot tells */
export const PrivateDataExecuteResult = Schema.Struct({
    recorded: Schema.Boolean,
    grant: optional(ModerationActionGrant),
    appeal: optional(Appeal),
})
export type PrivateDataExecuteResult = typeof PrivateDataExecuteResult.Type
