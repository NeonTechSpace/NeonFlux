import { auditLogChanges, type AuditLogChange } from "@neontechspace/fluxerly/effect"

// How security alerts and metadata logs read the before and after values of an audit entry's changes. Audit entries may
// name permissions as API constants such as MANAGE_GUILD, or as bitfields

/** A permission bitfield value, or undefined when the value is not one */
export const auditBits = (value: unknown) =>
    typeof value === "string" && /^\d{1,20}$/.test(value)
        ? BigInt(value)
        : typeof value === "number" && Number.isSafeInteger(value) && value >= 0
          ? BigInt(value)
          : undefined

/** The permission names a `{ added, removed }` value lists on one side, or undefined when the value has another shape */
export const auditNames = (value: unknown, side: "added" | "removed") => {
    const list =
        value !== null && typeof value === "object" && !Array.isArray(value)
            ? (value as Record<string, unknown>)[side]
            : undefined
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : undefined
}

/**
 * Permissions added and removed by an audit change list, delegating directly to Fluxerly's `auditLogChanges.permissionDiff`
 * (using the separate `denied` delta when only channel overwrite `deny` changes are passed)
 */
export function auditPermissionDiff(changes: readonly AuditLogChange[] | undefined) {
    const diff = auditLogChanges.permissionDiff(changes)
    if (diff.denied && diff.addedBits === 0n && diff.removedBits === 0n) return diff.denied
    return diff
}

/** The role IDs a member's `roles` change added and removed: The full lists before and after, compared */
export function auditRoleChange(changes: readonly AuditLogChange[] | undefined) {
    const diff = auditLogChanges.roleDiff(changes)
    return {
        found: changes?.some((item) => item.key === "roles") ?? false,
        added: diff.added,
        removed: diff.removed,
    }
}
