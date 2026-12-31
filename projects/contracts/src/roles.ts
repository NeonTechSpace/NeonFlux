import { permissionBits } from "@neontechspace/fluxerly/core"
import { Schema } from "effect"
import {
    Cursor,
    Id,
    Ids,
    Int,
    IsoTime,
    List,
    Millis,
    Name,
    NameInput,
    SERVER_ROLES,
    Str,
    Title,
    TITLE_LENGTH,
    Token,
    origin,
} from "./common.ts"
import { PublishingContent } from "./publishing-base.ts"
import { ModerationActor, ModerationSource, RolesMemberContext, RolesRoleSnapshot } from "./shared.ts"

// Role panels, rules verification, autorole and reservations, see docs/BOT.md#role-panels-reaction-verification-autorole-and-reservations

/** The permissions of an ordinary member, the only ones a role NeonFlux assigns may carry: Create invites, add reactions, view
 * channels and their members, send, embed, attach, read history, external emoji, connect, speak, create threads, send in threads
 * and the like. Fluxer gives a new role the invite, thread and member-list ones by default. Bot and backend each check a role
 * against it */
export const SAFE_ROLE_PERMISSIONS = permissionBits.from([
    "CreateInstantInvite",
    "AddReactions",
    "PrioritySpeaker",
    "Stream",
    "ViewChannel",
    "SendMessages",
    "SendTtsMessages",
    "EmbedLinks",
    "AttachFiles",
    "ReadMessageHistory",
    "UseExternalEmojis",
    "Connect",
    "Speak",
    "UseVad",
    "ChangeNickname",
    "CreatePublicThreads",
    "CreatePrivateThreads",
    "UseExternalStickers",
    "SendMessagesInThreads",
    "ViewChannelMembers",
])
/** A reserved grant may claim its native call for three minutes, and the native call itself gets five seconds */
export const ROLES_DISPATCH_WINDOW = 180000,
    ROLES_NATIVE_DEADLINE = 5000
const optional = Schema.optionalKey,
    flag = optional(Schema.Boolean)
const distinct = (values: ReadonlyArray<string>) => new Set(values).size === values.length
/** Backend row IDs and consumer keys in answers */
const key = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))
const nextCursor = optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)))
const panelName = Name
/** A panel name a command typed. The backend trims and lowercases it */
const nameInput = NameInput
const snapshots = List(RolesRoleSnapshot, 1000)
/** An emoji a panel maps: up to 100 characters without surrounding space or line breaks */
export const RolesEmoji = Schema.String.check(
    Schema.makeFilter(
        (value: string) =>
            value !== "" && value === value.trim() && value.length <= 100 && !/[\r\n\u000c\u202e]/.test(value),
    ),
)
/** The capability that binds one claimed native call or reaction page */
export const RolesClaimToken = Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/))

/**
 * Reservations and a mapping's required and excluded roles are sent whole with a role change, next to the snapshots of up
 * to 1,000 server roles, in one bot request of at most 262,144 characters. 200 reservations of 20 roles, or 20 mappings
 * with 100 required and 100 excluded roles each, fit beside them with the longest IDs
 */
export const ROLES_RESERVATIONS = 200,
    ROLES_PANEL_MAPPINGS = 20,
    ROLES_MAPPING_SCOPE = 100
/**
 * Autorole may give every role Fluxer allows in a server. A join gets its roles one request each, and when Fluxer's 20 role
 * additions per server every 10 seconds run out, the bot waits for them and goes on
 */
export const ROLES_AUTOROLES = SERVER_ROLES
export const RolesReservation = Schema.Struct({ userId: Id, roleIds: Ids(20).check(Schema.isMinLength(1)) })
export type RolesReservation = typeof RolesReservation.Type
/** Up to 200 reservations, one per user, as a request sends them. The backend drops repeated role IDs */
export const RolesReservationsInput = List(RolesReservation, ROLES_RESERVATIONS).check(
    Schema.makeFilter((rows) => distinct(rows.map((row) => row.userId))),
)
/** Reservations as the backend keeps them */
export const RolesReservations = RolesReservationsInput.check(
    Schema.makeFilter((rows) => rows.every((row) => distinct(row.roleIds))),
)
/** How long newcomers have to verify before they are kicked, in hours, where a server chose nothing else, and the longest it can choose */
export const VERIFICATION_KICK_HOURS = 24,
    VERIFICATION_KICK_HOURS_MAX = 720
const kickHours = optional(Int(1, VERIFICATION_KICK_HOURS_MAX))
export const RolesSettings = Schema.Struct({
    panelsEnabled: Schema.Boolean,
    verificationEnabled: Schema.Boolean,
    /** Whether the website check asks Cloudflare Turnstile too. Absent means no, and it counts only where the host set the keys */
    turnstileEnabled: flag,
    /** Whether members who join and do not verify in time are kicked. Absent means no */
    verificationKickEnabled: flag,
    /** Absent means VERIFICATION_KICK_HOURS */
    verificationKickHours: kickHours,
    autoroleEnabled: Schema.Boolean,
    humansOnly: Schema.Boolean,
    autoroleIds: Ids(ROLES_AUTOROLES).check(Schema.makeFilter(distinct)),
    reservations: optional(RolesReservations),
    revision: Int(1),
})
export type RolesSettings = typeof RolesSettings.Type
export const RolesPanelKind = Schema.Literals(["reaction", "verification"])
export type RolesPanelKind = typeof RolesPanelKind.Type
export const RolesMapping = Schema.Struct({
    emoji: RolesEmoji,
    roleId: Id,
    prerequisiteRoleIds: Ids(ROLES_MAPPING_SCOPE),
    exclusionRoleIds: Ids(ROLES_MAPPING_SCOPE),
}).check(
    Schema.makeFilter(
        (value) =>
            !value.prerequisiteRoleIds.includes(value.roleId) &&
            !value.exclusionRoleIds.includes(value.roleId) &&
            !value.prerequisiteRoleIds.some((id) => value.exclusionRoleIds.includes(id)),
    ),
)
export type RolesMapping = typeof RolesMapping.Type
/**
 * Up to 20 mappings with distinct emojis and roles, as a request sends them. The backend drops repeated prerequisite and exclusion roles.
 * On a panel with one choice every member reaction reads each mapped emoji's reactors once, and Fluxer allows 30 reaction reads per channel
 * every 10 seconds (CHANNEL_REACTIONS) and 30 different reactions on a message (MAX_REACTIONS_PER_MESSAGE)
 */
export const RolesMappingsInput = List(RolesMapping, ROLES_PANEL_MAPPINGS).check(
    Schema.makeFilter((list) => distinct(list.map((row) => row.emoji)) && distinct(list.map((row) => row.roleId))),
)
/** Mappings as the backend keeps them */
export const RolesMappings = RolesMappingsInput.check(
    Schema.makeFilter((list) =>
        list.every((row) => distinct(row.prerequisiteRoleIds) && distinct(row.exclusionRoleIds)),
    ),
)
export const RolesPanelSnapshot = Schema.Struct({
    revision: Int(1),
    publishedAt: Millis,
    postNo: Int(1),
    postGeneration: Int(1),
    channelId: Id,
    messageId: Id,
    botId: Id,
    content: PublishingContent,
    mappings: RolesMappings,
    exclusive: Schema.Boolean,
    /** Emojis whose meaning changed under the posted message. A reaction with one counts only after the bot cleared it */
    pendingClear: optional(List(RolesEmoji, 40)),
    /** Grows with each change that adds an emoji to clear, so a clear that ran before a newer change never lets it count */
    clearGeneration: optional(Int()),
})
export type RolesPanelSnapshot = typeof RolesPanelSnapshot.Type
export const RolesPanel = Schema.Struct({
    name: panelName,
    /** The name as a person typed it on the website. Commands use the name */
    title: optional(Str(TITLE_LENGTH)),
    kind: RolesPanelKind,
    revision: Int(1),
    enabled: Schema.Boolean,
    exclusive: Schema.Boolean,
    mappings: RolesMappings,
    published: optional(RolesPanelSnapshot),
    withdrawing: Schema.Boolean,
}).check(Schema.makeFilter((value) => !value.published || value.published.revision <= value.revision))
export type RolesPanel = typeof RolesPanel.Type
export const RolesSource = Schema.Struct({ sourceId: Token, createdAt: Millis })
export type RolesSource = typeof RolesSource.Type
export const RolesOutcome = Schema.Literals(["pending", "succeeded", "failed", "uncertain"])
export const RolesAction = Schema.Literals(["add", "remove"])
export const RolesOwnershipStatus = Schema.Literals(["idle", "pending", "uncertain"])
export const RolesWithdrawalStatus = Schema.Literals(["pending", "blocked", "complete"])
export type RolesOutcome = typeof RolesOutcome.Type
const grantFields = {
    attemptId: key,
    ownershipId: key,
    generation: Int(1),
    sourceId: key,
    action: RolesAction,
    userId: Id,
    joinedAt: IsoTime,
    roleId: Id,
    botId: Id,
    expectedPresent: Schema.Boolean,
    consumerKey: key,
    dispatchExpiresAt: Int(1),
    nativeDeadlineMs: Schema.Literal(ROLES_NATIVE_DEADLINE),
}
/** A reserved native role change. A removal expects the role present and an addition expects it absent */
export const RolesGrant = Schema.Struct(grantFields).check(
    Schema.makeFilter((value) => value.expectedPresent === (value.action === "remove")),
)
export type RolesGrant = typeof RolesGrant.Type
/** An attempt may claim its native call for three minutes, or until an earlier proof deadline of advanced verification */
export const RolesAttempt = Schema.Struct({
    ...grantFields,
    outcome: RolesOutcome,
    createdAt: Millis,
    finishedAt: optional(Millis),
    noDispatch: optional(Schema.Literal(true)),
    dispatchedAt: optional(Millis),
}).check(
    Schema.makeFilter(
        (value) =>
            value.expectedPresent === (value.action === "remove") &&
            value.dispatchExpiresAt > value.createdAt &&
            value.dispatchExpiresAt <= value.createdAt + ROLES_DISPATCH_WINDOW &&
            (value.finishedAt === undefined || value.finishedAt >= value.createdAt) &&
            (value.dispatchedAt === undefined ||
                (value.dispatchedAt >= value.createdAt && value.dispatchedAt < value.dispatchExpiresAt)) &&
            (!value.noDispatch || (value.outcome === "failed" && value.dispatchedAt === undefined)),
    ),
)
export type RolesAttempt = typeof RolesAttempt.Type
/** A member's ownership of one role in one membership epoch. Generation 0 is a reference without any attempt */
export const RolesClaim = Schema.Struct({
    ownershipId: key,
    userId: Id,
    joinedAt: IsoTime,
    roleId: Id,
    generation: Int(),
    owned: Schema.Boolean,
    status: RolesOwnershipStatus,
    consumerKeys: List(key, 100),
    attempt: optional(RolesAttempt),
}).check(
    Schema.makeFilter(
        (value) =>
            (value.generation !== 0 || (!value.owned && value.status === "idle" && value.attempt === undefined)) &&
            (!value.attempt ||
                (value.attempt.ownershipId === value.ownershipId &&
                    value.attempt.userId === value.userId &&
                    value.attempt.joinedAt === value.joinedAt &&
                    value.attempt.roleId === value.roleId &&
                    value.attempt.generation === value.generation)),
    ),
)
export type RolesClaim = typeof RolesClaim.Type
export const RolesAcknowledgment = Schema.Struct({
    acknowledged: Schema.Boolean,
    rulesRevision: optional(Int(1)),
    acknowledgedAt: optional(Millis),
    accessConfirmed: Schema.Boolean,
    accessRolePresent: Schema.Boolean,
})
export type RolesAcknowledgment = typeof RolesAcknowledgment.Type
/** A settings patch changes at least one setting. Stored row IDs and the settings revision a chat edit read are checked by the backend, which answers 404 or 409 */
export const RolesManageOperation = Schema.Union([
    Schema.Struct({
        type: Schema.Literal("settings"),
        patch: Schema.Struct({
            panelsEnabled: flag,
            verificationEnabled: flag,
            turnstileEnabled: flag,
            verificationKickEnabled: flag,
            verificationKickHours: kickHours,
            autoroleEnabled: flag,
            humansOnly: flag,
            autoroleIds: optional(Ids(ROLES_AUTOROLES)),
            reservations: optional(RolesReservationsInput),
        }).check(Schema.makeFilter((patch) => Object.keys(patch).length > 0)),
        roles: optional(snapshots),
        expectedRevision: optional(Schema.Finite),
    }),
    Schema.Struct({
        type: Schema.Literal("panel-create"),
        name: nameInput,
        title: optional(Title),
        kind: RolesPanelKind,
        mappings: optional(RolesMappingsInput),
        roles: optional(snapshots),
        exclusive: flag,
    }),
    Schema.Struct({
        type: Schema.Literal("panel-update"),
        name: nameInput,
        expectedRevision: Int(1),
        patch: Schema.Struct({ enabled: flag, exclusive: flag, mappings: optional(RolesMappingsInput) }),
        roles: optional(snapshots),
        /** Changes a posted reaction panel under its posted message instead of waiting for a new one */
        inPlace: optional(Schema.Literal(true)),
    }),
    Schema.Struct({
        type: Schema.Literal("panel-bind"),
        name: nameInput,
        expectedRevision: Int(1),
        postNo: Int(1),
        expectedPostGeneration: Int(1),
        /** Also turns the panel and its module on, for a panel one command sets up */
        activate: optional(Schema.Literal(true)),
    }),
    Schema.Struct({ type: Schema.Literal("withdraw"), name: nameInput, revision: Int(1), deletePanel: flag }),
    Schema.Struct({ type: Schema.Literal("autorole-withdraw"), revision: Int(1) }),
    Schema.Struct({ type: Schema.Literal("withdraw-next"), withdrawalId: Schema.String, expectedStep: Int() }),
    Schema.Struct({
        ...origin,
        type: Schema.Literal("withdraw-departed"),
        withdrawalId: Schema.String,
        userId: Id,
        joinedAt: IsoTime,
        currentJoinedAt: Schema.NullOr(IsoTime),
        observedAt: Millis,
        memberUserId: optional(Schema.String),
    }),
])
export type RolesManageOperation = typeof RolesManageOperation.Type
export const RolesWithdrawal = Schema.Struct({
    withdrawalId: key,
    consumerKey: key,
    step: Int(1),
    status: RolesWithdrawalStatus,
    remainingAtLeast: Int(),
    hasMore: Schema.Boolean,
    deletePanel: Schema.Boolean,
    targets: List(Schema.Struct({ userId: Id, joinedAt: IsoTime, roleId: Id }), 10),
    nextCursor,
}).check(
    Schema.makeFilter(
        (value) =>
            value.remainingAtLeast >= value.targets.length &&
            (value.status !== "complete" ||
                (value.remainingAtLeast === 0 && !value.hasMore && value.targets.length === 0)),
    ),
)
export type RolesWithdrawal = typeof RolesWithdrawal.Type
export const RolesManageRequest = Schema.Struct({
    ...ModerationSource.fields,
    serverId: Id,
    actor: ModerationActor,
    operation: RolesManageOperation,
    source: optional(Schema.Literals(["chat", "dashboard"])),
})
export type RolesManageRequest = typeof RolesManageRequest.Type
export const RolesManageResult = Schema.Union([
    Schema.Struct({ duplicate: Schema.Literal(true) }),
    Schema.Struct({ duplicate: Schema.Literal(false), type: Schema.Literal("settings"), settings: RolesSettings }),
    Schema.Struct({ duplicate: Schema.Literal(false), type: Schema.Literal("panel"), panel: RolesPanel }),
    Schema.Struct({
        duplicate: Schema.Literal(false),
        type: Schema.Literal("withdrawal"),
        withdrawal: RolesWithdrawal,
    }),
])
export type RolesManageResult = typeof RolesManageResult.Type
export const RolesQueryRequest = Schema.Struct({
    serverId: Id,
    actor: ModerationActor,
    operation: Schema.Union([
        Schema.Struct({ type: Schema.Literal("settings") }),
        Schema.Struct({ type: Schema.Literal("panel-show"), name: nameInput }),
        Schema.Struct({ type: Schema.Literal("panel-list"), page: optional(Int(1, 6)) }),
        /** The member's claims of one membership, or of every membership without a join time */
        Schema.Struct({
            type: Schema.Literal("claim-list"),
            userId: Id,
            joinedAt: optional(IsoTime),
            cursor: optional(Cursor),
        }),
        Schema.Struct({
            type: Schema.Literal("withdrawal-show"),
            withdrawalId: Schema.String,
            cursor: optional(Cursor),
        }),
        /** The newest unfinished role removal of the named panel, or of autorole without a name */
        Schema.Struct({ type: Schema.Literal("withdrawal-open"), name: optional(nameInput) }),
        /** The configured role references of the named panel, or of autorole without a name */
        Schema.Struct({
            type: Schema.Literal("configuration-list"),
            name: optional(nameInput),
            cursor: optional(Cursor),
        }),
        /** The kept role changes of the named panel, or of autorole without a name, newest first */
        Schema.Struct({ type: Schema.Literal("history"), name: optional(nameInput), cursor: optional(Cursor) }),
    ]),
})
export type RolesQueryRequest = typeof RolesQueryRequest.Type
export const RolesQueryResult = Schema.Union([
    /** `turnstile` tells whether the host set the Turnstile keys, without which the setting for it has no effect */
    Schema.Struct({ type: Schema.Literal("settings"), settings: RolesSettings, turnstile: flag }),
    Schema.Struct({ type: Schema.Literal("panel"), panel: RolesPanel }),
    Schema.Struct({ type: Schema.Literal("panels"), panels: List(RolesPanel, 10), page: Int(1), totalPages: Int(1) }),
    Schema.Struct({ type: Schema.Literal("claims"), claims: List(RolesClaim, 10), nextCursor }),
    Schema.Struct({ type: Schema.Literal("withdrawal"), withdrawal: RolesWithdrawal }),
    Schema.Struct({
        type: Schema.Literal("configurations"),
        references: List(Schema.Struct({ consumerKey: key, roleId: Id, postNo: optional(Int(1)) }), 10),
        nextCursor,
    }),
    Schema.Struct({
        type: Schema.Literal("history"),
        changes: List(
            Schema.Struct({ userId: Id, roleId: Id, action: RolesAction, outcome: RolesOutcome, at: Millis }),
            10,
        ),
        nextCursor,
    }),
])
export type RolesQueryResult = typeof RolesQueryResult.Type
export const RolesEvaluateOperation = Schema.Union([
    Schema.Struct({
        type: Schema.Literal("choose"),
        name: panelName,
        revision: Int(1),
        roleId: Id,
        selected: Schema.Boolean,
    }),
    Schema.Struct({ type: Schema.Literal("level-sync"), roleId: Id }),
    Schema.Struct({
        type: Schema.Literal("reaction"),
        name: panelName,
        revision: Int(1),
        messageId: Id,
        presentEmojis: List(RolesEmoji, 20),
        /** The emojis whose reactions were read, when not all of them were. The others keep the role they gave */
        checkedEmojis: optional(List(RolesEmoji, 20)),
        panelVerified: Schema.Boolean,
        /** The posted panel's clearGeneration the bot read the reactions under, absent meaning 0. Another one is refused with PANEL_CHANGED */
        clearGeneration: optional(Int()),
    }),
    Schema.Struct({
        type: Schema.Literal("verify"),
        name: panelName,
        revision: Int(1),
        messageId: optional(Id),
        panelVerified: flag,
        reactionPresent: flag,
    }),
    Schema.Struct({ type: Schema.Literal("join") }),
    Schema.Struct({ type: Schema.Literal("withdraw"), withdrawalId: Token, roleId: Id }),
    Schema.Struct({
        type: Schema.Literal("withdraw-member"),
        consumerKey: Schema.String.check(Schema.isPattern(/^(panel:[a-z0-9][a-z0-9_-]{0,31}|autorole):[1-9]\d{0,15}$/)),
        roleId: Id,
        /** The website's revoke that asks for it, whose person may manage the server without being an administrator */
        jobId: optional(Token),
    }),
    /** A website role picker request. The queued member job binds the menu, role and direction */
    Schema.Struct({
        type: Schema.Literal("pick"),
        jobId: Token,
        menu: panelName,
        roleId: Id,
        selected: Schema.Boolean,
    }),
    /** A temporary role. The grant decides the direction: Added before its end time and removed after it. The source is the grant's sourceId */
    Schema.Struct({ type: Schema.Literal("temporary"), roleId: Id }),
    /** The onboarding completion role, added once. The source is the one the member's onboarding progress names */
    Schema.Struct({ type: Schema.Literal("onboarding"), roleId: Id }),
])
export type RolesEvaluateOperation = typeof RolesEvaluateOperation.Type
/** Where one member of a claimed reaction page sits. The backend compares generation and page step with the job */
export const RolesReactionJobBinding = Schema.Struct({
    jobId: Schema.String,
    generation: Schema.Finite,
    claimToken: RolesClaimToken,
    pageStep: Schema.Finite,
    index: Int(0, 9),
})
export type RolesReactionJobBinding = typeof RolesReactionJobBinding.Type
/** Level rewards, temporary roles and onboarding roles take no continuation, actor or reaction page */
export const RolesEvaluateRequest = Schema.Struct({
    ...RolesSource.fields,
    serverId: Id,
    context: RolesMemberContext,
    operation: RolesEvaluateOperation,
    continuationAttemptId: optional(Schema.String),
    actor: optional(ModerationActor),
    reactionJob: optional(RolesReactionJobBinding),
}).check(
    Schema.makeFilter(
        (value) =>
            !["level-sync", "temporary", "onboarding"].includes(value.operation.type) ||
            (value.continuationAttemptId === undefined && value.actor === undefined && value.reactionJob === undefined),
    ),
)
export type RolesEvaluateRequest = typeof RolesEvaluateRequest.Type
export const RolesEvaluateResult = Schema.Struct({
    duplicate: Schema.Boolean,
    status: Schema.Literals(["unchanged", "acknowledged", "reserved", "partial", "ambiguous", "blocked"]),
    acknowledgment: RolesAcknowledgment,
    grant: optional(RolesGrant),
})
export type RolesEvaluateResult = typeof RolesEvaluateResult.Type
const attemptBinding = {
    serverId: Id,
    attemptId: Schema.String,
    ownershipId: Schema.String,
    generation: Schema.Finite,
    sourceId: Schema.String,
}
export const RolesDispatchRequest = Schema.Struct({
    ...attemptBinding,
    claimToken: RolesClaimToken,
    context: RolesMemberContext,
    actor: optional(ModerationActor),
})
export type RolesDispatchRequest = typeof RolesDispatchRequest.Type
export const RolesDispatchResult = Schema.Struct({
    claimed: Schema.Boolean,
    dispatchExpiresAt: Int(1),
    nativeDeadlineMs: Schema.Literal(ROLES_NATIVE_DEADLINE),
})
export type RolesDispatchResult = typeof RolesDispatchResult.Type
export const RolesOutcomeRequest = Schema.Struct({
    ...attemptBinding,
    claimToken: optional(RolesClaimToken),
    outcome: Schema.Literals(["succeeded", "failed", "uncertain"]),
})
export type RolesOutcomeRequest = typeof RolesOutcomeRequest.Type
export const RolesOutcomeResult = Schema.Struct({ recorded: Schema.Boolean })
export type RolesOutcomeResult = typeof RolesOutcomeResult.Type
export const RolesReconcileRequest = Schema.Struct({
    ...ModerationSource.fields,
    serverId: Id,
    actor: ModerationActor,
    attemptId: Schema.String,
    generation: Schema.Finite,
    observation: Schema.Struct({
        ...origin,
        observedAt: Millis,
        userId: Id,
        /** The membership Fluxer shows now, or null for someone who is not in the server any more */
        joinedAt: Schema.NullOr(IsoTime),
        roleId: Id,
        present: Schema.Boolean,
    }),
})
export type RolesReconcileRequest = typeof RolesReconcileRequest.Type
export const RolesReconcileResult = Schema.Struct({ recorded: Schema.Boolean, claim: RolesClaim })
export type RolesReconcileResult = typeof RolesReconcileResult.Type
export const RolesMemberQueryRequest = Schema.Struct({ serverId: Id, context: RolesMemberContext })
export type RolesMemberQueryRequest = typeof RolesMemberQueryRequest.Type
/** A server keeps at most 50 reaction panels and one verification panel */
export const RolesMemberQueryResult = Schema.Struct({
    settings: RolesSettings,
    panels: List(RolesPanel, 51).check(
        Schema.makeFilter(
            (panels) =>
                panels.filter((panel) => panel.kind === "verification").length <= 1 &&
                panels.filter((panel) => panel.kind === "reaction").length <= 50 &&
                distinct(panels.map((panel) => panel.name)),
        ),
    ),
    acknowledgment: RolesAcknowledgment,
})
export type RolesMemberQueryResult = typeof RolesMemberQueryResult.Type
export const RolesObserveRequest = Schema.Union([
    /** The bot starts, so what it had reserved before is settled */
    Schema.Struct({ serverId: Id, mode: Schema.Literal("restart") }),
    /** A member left, so their role records go after 30 days unless they come back */
    Schema.Struct({ serverId: Id, mode: Schema.Literal("left"), userId: Id, observedAt: Millis }),
])
export type RolesObserveRequest = typeof RolesObserveRequest.Type
export const RolesObserveResult = Schema.Struct({ uncertainAttempts: Int() })
export type RolesObserveResult = typeof RolesObserveResult.Type
/** Who never has to accept the rules: The owner, and everyone with a role that has Administrator. The bot tells it when it starts and on changes */
export const RolesStaffRequest = Schema.Struct({ serverId: Id, ownerId: Id, adminRoleIds: Ids(1000) })
export type RolesStaffRequest = typeof RolesStaffRequest.Type
/** The role of the posted rules while verification is on, which these people get without the check */
export const RolesStaffResult = Schema.Struct({ roleId: Schema.NullOr(Id) })
export type RolesStaffResult = typeof RolesStaffResult.Type
export const RolesPolicyRequest = Schema.Struct({ serverId: Id })
export type RolesPolicyRequest = typeof RolesPolicyRequest.Type
export const RolesPolicyResult = Schema.Struct({ settings: RolesSettings })
export type RolesPolicyResult = typeof RolesPolicyResult.Type
export const RolesReactionJob = Schema.Struct({
    jobId: key,
    name: panelName,
    revision: Int(1),
    messageId: Id,
    channelId: Id,
    generation: Int(),
    pageStep: Int(),
    status: Schema.Literals(["queued", "running", "blocked", "complete", "cancelled"]),
    rerun: Schema.Boolean,
    leaseExpiresAt: optional(Int(1)),
    /** The check takes no role from a member whose reaction is gone, such as after someone cleared the message */
    keepsRoles: optional(Schema.Literal(true)),
})
export type RolesReactionJob = typeof RolesReactionJob.Type
export const RolesReactionJobsRequest = Schema.Struct({
    serverId: Id,
    operation: Schema.Union([
        /**
         * clearedEmojis names the emojis whose reactions the bot cleared, which then count again. clearGeneration is the panel's
         * generation the clear read, and a report of an older one clears nothing
         */
        Schema.Struct({
            type: Schema.Literal("enqueue"),
            messageId: Id,
            clearedEmojis: optional(List(RolesEmoji, 40)),
            clearGeneration: optional(Int()),
            keepsRoles: optional(Schema.Literal(true)),
        }),
        Schema.Struct({ type: Schema.Literal("list") }),
        /**
         * Which of the people who reacted for a role of a panel and lack it NeonFlux never handled: No record of that role names them, or of any
         * role where the panel gives one at a time, and for the rules no acceptance and no link of the last day
         */
        Schema.Struct({
            type: Schema.Literal("unhandled"),
            messageId: Id,
            roleId: Id,
            members: List(Schema.Struct({ userId: Id, joinedAt: IsoTime }), 50),
        }),
        Schema.Struct({ type: Schema.Literal("claim"), jobId: Schema.String, claimToken: RolesClaimToken }),
        Schema.Struct({
            ...origin,
            type: Schema.Literal("skip"),
            binding: RolesReactionJobBinding,
            currentJoinedAt: Schema.NullOr(IsoTime),
            observedAt: optional(Millis),
            memberUserId: optional(Schema.String),
        }),
        Schema.Struct({ type: Schema.Literal("block"), binding: RolesReactionJobBinding }),
        Schema.Struct({
            type: Schema.Literal("checkpoint"),
            jobId: Schema.String,
            generation: Schema.Finite,
            claimToken: RolesClaimToken,
            pageStep: Schema.Finite,
            blocked: Schema.Boolean,
        }),
    ]),
})
export type RolesReactionJobsRequest = typeof RolesReactionJobsRequest.Type
export const RolesReactionJobsResult = Schema.Union([
    Schema.Struct({ type: Schema.Literal("jobs"), jobs: List(RolesReactionJob, 51) }),
    Schema.Struct({ type: Schema.Literal("job"), job: RolesReactionJob }),
    Schema.Struct({ type: Schema.Literal("page"), claimed: Schema.Literal(false), job: RolesReactionJob }),
    Schema.Struct({
        type: Schema.Literal("page"),
        claimed: Schema.Literal(true),
        job: RolesReactionJob,
        targets: List(Schema.Struct({ userId: Id, joinedAt: IsoTime, sourceId: key }), 10),
        hasMore: Schema.Boolean,
    }),
    Schema.Struct({ type: Schema.Literal("unhandled"), userIds: Ids(50) }),
])
export type RolesReactionJobsResult = typeof RolesReactionJobsResult.Type

/** Members one request puts on the waiting list for autoroles */
export const ROLES_WAITS_PAGE = 100
/** How long a member waits for autoroles at most, and how often one is looked at whom a hold still keeps from them */
export const ROLES_WAIT_MS = 30 * 86400000,
    ROLES_WAIT_RETRY_MS = 600000
const waitingMember = { userId: Id, joinedAt: IsoTime }
/** Roles of the member, by which the backend knows an administrator and someone staff gave the role of the rules */
const heldRoles = { roleIds: optional(Ids(100)) }
/**
 * Members who still get their autoroles: A hold, such as a timeout, a quarantine or a DEFCON level below 3, kept them from the roles when they
 * joined, or staff asked to catch up everyone who lacks them. until is the end of a timeout
 */
export const RolesWaitsRequest = Schema.Struct({
    serverId: Id,
    operation: Schema.Union([
        /** The backend keeps nobody who gets the roles another way: Without autorole, or before the rules are accepted */
        Schema.Struct({ type: Schema.Literal("add"), ...waitingMember, ...heldRoles, until: optional(Millis) }),
        Schema.Struct({
            type: Schema.Literal("catchup"),
            actor: ModerationActor,
            members: List(Schema.Struct({ ...waitingMember, ...heldRoles, until: optional(Millis) }), ROLES_WAITS_PAGE),
        }),
        /** Members whose turn it is, those a hold kept waiting first */
        Schema.Struct({ type: Schema.Literal("due") }),
        /** done takes the member off the list. Otherwise they stay while a hold keeps them from the roles */
        Schema.Struct({
            type: Schema.Literal("settle"),
            ...waitingMember,
            done: Schema.Boolean,
            until: optional(Millis),
        }),
        Schema.Struct({ type: Schema.Literal("count"), actor: ModerationActor }),
        /** Ends a catch-up. Members a hold kept waiting stay on the list */
        Schema.Struct({ type: Schema.Literal("stop"), actor: ModerationActor }),
    ]),
})
export type RolesWaitsRequest = typeof RolesWaitsRequest.Type
export const RolesWaitsResult = Schema.Union([
    Schema.Struct({ type: Schema.Literal("added"), added: Int() }),
    Schema.Struct({ type: Schema.Literal("due"), members: List(Schema.Struct(waitingMember), 10) }),
    Schema.Struct({ type: Schema.Literal("settled") }),
    /** Members a catch-up still has to reach. more means that there are more than it counted */
    Schema.Struct({ type: Schema.Literal("count"), waiting: Int(), more: Schema.Boolean }),
    Schema.Struct({ type: Schema.Literal("stopped"), removed: Int(), more: Schema.Boolean }),
])
export type RolesWaitsResult = typeof RolesWaitsResult.Type
