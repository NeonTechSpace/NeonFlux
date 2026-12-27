import { Schema } from "effect"
import { Id, Int, List, Millis, NameInput, Str, Text } from "./common.ts"
import { ModerationActor, RolesMemberContext } from "./shared.ts"

// The bot side of advanced verification, see docs/WEB.md#verification. The website's own types stay in backend/verification-contracts.d.ts

const key = Str(256).check(Schema.isMinLength(1))
// A bot-made link or claim secret
const secret = Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/))
// A panel name the backend matches in lowercase
const panelName = NameInput

export const VerificationIssueRequest = Schema.Struct({
    serverId: Id,
    createdAt: Millis,
    context: RolesMemberContext,
    panelName,
    revision: Int(1),
    messageId: Schema.String,
    panelVerified: Schema.Literal(true),
    reactionPresent: Schema.Literal(true),
    linkToken: secret,
})
export type VerificationIssueRequest = typeof VerificationIssueRequest.Type
export const VerificationIssueResult = Schema.Struct({
    issued: Schema.Boolean,
    challengeId: Schema.optionalKey(key),
}).check(Schema.makeFilter((value) => value.issued === (value.challengeId !== undefined)))
export type VerificationIssueResult = typeof VerificationIssueResult.Type
export const VerificationReady = Schema.Struct({
    challengeId: key,
    userId: Id,
    joinedAt: key,
    panelName: key,
    revision: Int(),
    messageId: Id,
})
export type VerificationReady = typeof VerificationReady.Type
export const VerificationReadyRequest = Schema.Struct({ serverId: Id })
export type VerificationReadyRequest = typeof VerificationReadyRequest.Type
export const VerificationReadyResult = Schema.Struct({ requests: List(VerificationReady, 10) })
export type VerificationReadyResult = typeof VerificationReadyResult.Type
/** One proof by its challenge, which answers its VerificationReady */
export const VerificationRequestRequest = Schema.Struct({ serverId: Id, challengeId: Schema.String })
export type VerificationRequestRequest = typeof VerificationRequestRequest.Type
export const VerificationClaimRequest = Schema.Struct({
    serverId: Id,
    challengeId: Schema.String,
    context: RolesMemberContext,
    panelVerified: Schema.Literal(true),
})
export type VerificationClaimRequest = typeof VerificationClaimRequest.Type
export const VerificationClaimResult = Schema.Struct({
    claimed: Schema.Boolean,
    sourceId: Schema.optionalKey(key),
    createdAt: Schema.optionalKey(Millis),
}).check(
    Schema.makeFilter((value) => value.claimed === (value.sourceId !== undefined && value.createdAt !== undefined)),
)
export type VerificationClaimResult = typeof VerificationClaimResult.Type
/** The bot confirmed the role, or the member left, which ends discovery of the proof */
export const VerificationDeliveryRequest = Schema.Struct({
    serverId: Id,
    challengeId: Schema.String,
    outcome: Schema.Literals(["succeeded", "failed"]),
})
export type VerificationDeliveryRequest = typeof VerificationDeliveryRequest.Type
export const VerificationDeliveryResult = Schema.Struct({ recorded: Schema.Boolean })
export type VerificationDeliveryResult = typeof VerificationDeliveryResult.Type
/** An Administrator's manual approval for a member who cannot complete the web challenge */
export const VerificationReviewRequest = Schema.Struct({
    serverId: Id,
    challengeId: Schema.String,
    context: RolesMemberContext,
    actor: ModerationActor,
    panelVerified: Schema.Literal(true),
})
export type VerificationReviewRequest = typeof VerificationReviewRequest.Type
export const VerificationReviewResult = Schema.Struct({ reviewed: Schema.Boolean })
export type VerificationReviewResult = typeof VerificationReviewResult.Type

/** Whom the website lists: Those who still have to verify, those who did, or everyone a typed name fits */
export const VerificationListFilter = Schema.Literals(["waiting", "verified", "all"])
export type VerificationListFilter = typeof VerificationListFilter.Type
export const VERIFICATION_LIST_PAGE = 25
/** A member on the website's list. role says that they hold the role of the rules, and staff that they never have to verify */
export const VerificationListMember = Schema.Struct({
    id: Id,
    name: Text(100),
    username: Text(100),
    role: Schema.Boolean,
    staff: Schema.optionalKey(Schema.Literal(true)),
})
export type VerificationListMember = typeof VerificationListMember.Type
const deskJob = { id: key, actorId: Id }
/** What someone who manages the server asks for on the website: A page of members, or to mark one as verified or take that back */
export const VerificationDeskJob = Schema.Union([
    Schema.Struct({
        ...deskJob,
        kind: Schema.Literal("list"),
        filter: VerificationListFilter,
        text: Str(100),
        offset: Int(),
        roleId: Id,
    }),
    Schema.Struct({ ...deskJob, kind: Schema.Literals(["grant", "revoke"]), memberId: Id }),
    /** Verification was turned on, so the owner and administrators get the role of the rules */
    Schema.Struct({ id: key, kind: Schema.Literal("staff"), roleId: Id }),
])
export type VerificationDeskJob = typeof VerificationDeskJob.Type
export const VerificationDeskReadyRequest = Schema.Struct({ serverId: Id })
export const VerificationDeskReadyResult = Schema.Struct({ jobs: List(VerificationDeskJob, 10) })
export type VerificationDeskReadyResult = typeof VerificationDeskReadyResult.Type
/** next is where the following page starts, and is left out on the last one */
export const VerificationDeskAnswerRequest = Schema.Struct({
    serverId: Id,
    id: key,
    answer: Schema.Union([
        Schema.Struct({
            ok: Schema.Literal(true),
            members: List(VerificationListMember, VERIFICATION_LIST_PAGE),
            next: Schema.optionalKey(Int()),
        }),
        Schema.Struct({ ok: Schema.Literal(false), failure: Schema.Literals(["access", "indexing", "error"]) }),
    ]),
})
export type VerificationDeskAnswerRequest = typeof VerificationDeskAnswerRequest.Type
export const VerificationDeskAnswerResult = Schema.Null
/** The bot checked the person who asks and read the member. allowed says that they manage the server */
export const VerificationDeskBeginRequest = Schema.Struct({
    serverId: Id,
    id: key,
    allowed: Schema.Boolean,
    context: RolesMemberContext,
})
export type VerificationDeskBeginRequest = typeof VerificationDeskBeginRequest.Type
export const VerificationDeskBeginResult = Schema.Union([
    /** Nothing is left to do, and the website knows why */
    Schema.Struct({ type: Schema.Literal("ended") }),
    Schema.Struct({ type: Schema.Literal("grant"), request: VerificationReady }),
    /** What NeonFlux gave under each version of the rules, and the role to take in any case */
    Schema.Struct({
        type: Schema.Literal("revoke"),
        roleId: Id,
        consumerKeys: List(Str(100), 100),
        message: Schema.Struct({ channelId: Id, messageId: Id, emoji: Str(100) }),
    }),
])
export type VerificationDeskBeginResult = typeof VerificationDeskBeginResult.Type
export const VerificationDeskFinishRequest = Schema.Struct({
    serverId: Id,
    id: key,
    error: Schema.optionalKey(Str(512)),
})
export type VerificationDeskFinishRequest = typeof VerificationDeskFinishRequest.Type
export const VerificationDeskFinishResult = Schema.Null
