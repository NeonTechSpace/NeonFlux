import { errors, format, permissionBits } from "@neontechspace/fluxerly/effect"
import type { Cause } from "effect"
import { clip } from "./reply-style.ts"
import { SafetyPermissionError } from "./safety-permissions.ts"
import { WelcomePermissionError } from "./welcome-permissions.ts"

/** The Permissions keys of the bits in mask */
export const permissionNames = (mask: bigint) => [...permissionBits.inspect(mask).names]
const list = (items: readonly string[]) =>
    items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`
/** Items joined for a sentence, such as Autorole, Reaction roles and Role picker */
export const sentenceList = list

/**
 * Readable permission names joined for a sentence, such as Kick members and Ban members. Keys travel as strings through contracts
 * and stored entries, and the SDK throws for one it does not know, so such a key shows as it is
 */
export const labelList = (keys: readonly string[]) =>
    list(keys.map((key) => (permissionBits.isName(key) ? permissionBits.label(key) : key)))

/**
 * One sentence that says what to change when the bot lacks permissions or ranks too low, such as
 * "Grant Kick members to the NeonFlux role and move it above <@&role>". permissions are Permissions keys,
 * channelId names a channel whose overrides matter and roles are roles the bot's highest role must rank above
 */
export function fixSentence({
    permissions = [],
    channelId,
    roles = [],
}: {
    permissions?: readonly string[]
    channelId?: string | undefined
    roles?: readonly string[]
}) {
    const above = list(roles.map(format.roleMention))
    const grant = permissions.length
        ? `Grant ${labelList(permissions)} to the NeonFlux role${channelId ? ` and allow ${permissions.length > 1 ? "them" : "it"} in ${format.channelMention(channelId)}` : ""}`
        : ""
    return grant && above ? `${grant} and move it above ${above}` : grant || `Move the NeonFlux role above ${above}`
}

/** The fix for a channel Fluxer says does not exist, which is also its answer for one NeonFlux may not see */
export const hiddenChannel = (channelId: string) =>
    `NeonFlux cannot see ${format.channelMention(channelId)}. If the channel still exists, allow View channel for the NeonFlux role in it`

/** How many milliseconds Fluxer makes NeonFlux wait after too many requests, for an error such a pause caused */
export const pauseOf = (error: unknown) =>
    errors.isRateLimited(error)
        ? errors.retryAfterMs(error)
        : error instanceof SafetyPermissionError || error instanceof WelcomePermissionError
          ? error.retryAfterMs
          : undefined
/** Says that only waiting helps, since a permission or channel that is fine would otherwise get the blame for a pause */
export function pauseFix(error: unknown) {
    const wait = pauseOf(error)
    if (wait === undefined) return undefined
    const minutes = Math.max(1, Math.ceil(wait / 60000))
    return `Fluxer makes NeonFlux wait after too many requests. Try again in about ${minutes} ${minutes === 1 ? "minute" : "minutes"}`
}

/** The fix for an SDK operation error: To wait out a pause, or the permissions the SDK names for what Fluxer refused */
export function nativeFix(error: unknown, channelId?: string) {
    const pause = pauseFix(error)
    if (pause) return pause
    const required = errors.requiredPermissions(error)
    return required && required.every(permissionBits.isName)
        ? fixSentence({ permissions: required, channelId })
        : undefined
}

/**
 * The fix a failed dashboard job reports, the way chat replies name it: known turns a feature's own error into its sentence, and
 * a refusal from Fluxer names the permissions it needs. Undefined when no failure names a fix
 */
export function causeFix(
    cause: Cause.Cause<unknown>,
    channelId?: string,
    known: (error: unknown) => string | undefined = () => undefined,
) {
    for (const reason of cause.reasons) {
        const fix =
            reason._tag === "Fail"
                ? (pauseFix(reason.error) ?? known(reason.error) ?? nativeFix(reason.error, channelId))
                : undefined
        if (fix) return { reason: clip(fix, 500, "") }
    }
    return {}
}
