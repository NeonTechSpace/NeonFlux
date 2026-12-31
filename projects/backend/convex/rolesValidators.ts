import { v } from "convex/values"
import {
    RolesAction,
    RolesOutcome,
    RolesOwnershipStatus,
    RolesPanelKind,
    RolesWithdrawalStatus,
} from "@neonflux/contracts/roles"
import { publishingContent } from "./publishingValidators.ts"
// Stored enums follow the shared literals
const literals = <T extends string>(values: readonly T[]) => v.union(...values.map((value) => v.literal(value)))
export const rolesKind = literals(RolesPanelKind.literals)
export const rolesMapping = v.object({
    emoji: v.string(),
    roleId: v.string(),
    prerequisiteRoleIds: v.array(v.string()),
    exclusionRoleIds: v.array(v.string()),
})
export const rolesSettings = v.object({
    panelsEnabled: v.boolean(),
    verificationEnabled: v.boolean(),
    /** Only rows from before every check was a web check hold it. readRolesSettings leaves it out */
    advancedVerificationEnabled: v.optional(v.boolean()),
    turnstileEnabled: v.optional(v.boolean()),
    verificationKickEnabled: v.optional(v.boolean()),
    verificationKickHours: v.optional(v.number()),
    autoroleEnabled: v.boolean(),
    humansOnly: v.boolean(),
    autoroleIds: v.array(v.string()),
    reservations: v.optional(v.array(v.object({ userId: v.string(), roleIds: v.array(v.string()) }))),
    revision: v.number(),
})
export const rolesPanelSnapshot = v.object({
    revision: v.number(),
    publishedAt: v.number(),
    postNo: v.number(),
    postGeneration: v.number(),
    channelId: v.string(),
    messageId: v.string(),
    botId: v.string(),
    content: publishingContent,
    mappings: v.array(rolesMapping),
    exclusive: v.boolean(),
    pendingClear: v.optional(v.array(v.string())),
    clearGeneration: v.optional(v.number()),
})
export const rolesOutcome = literals(RolesOutcome.literals)
export const rolesOwnershipStatus = literals(RolesOwnershipStatus.literals)
export const rolesAction = literals(RolesAction.literals)
export const rolesWithdrawalStatus = literals(RolesWithdrawalStatus.literals)
