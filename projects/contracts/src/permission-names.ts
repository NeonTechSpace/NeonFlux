import { Permissions, permissionBits, type PermissionName } from "@neontechspace/fluxerly/core"

// Fluxer's permission titles by SDK name, backed by the edge-safe @neontechspace/fluxerly/core entry

/** The title of each permission by the name the SDK and the backend's setup problems use */
export const permissionKeyTitles: Readonly<Record<string, string>> = Object.fromEntries(
    (Object.keys(Permissions) as PermissionName[]).map((key) => [key, permissionBits.label(key)]),
)
/** The titles of the permissions in a decimal bitfield, in bit order, with the bits Fluxer has no title for counted as one entry */
export function permissionNames(bits: string): string[] {
    const inspected = permissionBits.inspect(BigInt(bits))
    const names = inspected.names.map((name) => permissionBits.label(name))
    return inspected.unknownBits !== 0n ? [...names, "unnamed permissions"] : names
}
/** The titles of a bitfield's permissions as one list, or none */
export const permissionList = (bits: string) => permissionNames(bits).join(", ") || "none"
/** A channel's permissions for one role or member in words, as the restore check and the audit log's Details show them */
export const overwriteText = (p: { allow: string; deny: string }) =>
    `Allow ${permissionList(p.allow)}. Deny ${permissionList(p.deny)}`
