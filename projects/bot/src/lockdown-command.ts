import { commands } from "@neontechspace/fluxerly/effect"
import { hasText } from "@neonflux/contracts/common"
import { argument, freeText } from "./command-arguments.ts"

export type LockdownCommand =
    | { type: "help" }
    | { type: "status" }
    | { type: "on" | "off"; reason?: string }
    | { type: "exempt"; channelId: string; exempt: boolean }
    | { type: "exempt-list"; next?: true }
    | { type: "stages"; enabled: boolean }
    | { type: "toggles"; pauseInvites?: boolean; pauseMemberDms?: boolean }

export const lockdownHelp = [
    "!lockdown on [reason]: Stop posting in every text, announcement, forum, media, voice and stage channel the everyone role can see",
    "!lockdown off [reason]: Give every channel back what it had, except what changed since",
    "!lockdown status: How many channels are locked, failed or unconfirmed, and names up to 10 problem channels",
    "!lockdown exempt add|remove #channel: Leave a channel out of the next lockdown",
    "!lockdown exempt list [next]: The channels a lockdown leaves out",
    "!lockdown stages on|off: Also end live stages in stage channels a lockdown locks, disconnecting everyone in them. It starts off",
    "!lockdown invites on|off: Also pause server invites during a lockdown and restore them when lifted",
    "!lockdown dms on|off: Also pause member DMs during a lockdown and restore them when lifted",
    "A channel locked with !security lock stays locked after !lockdown off. A channel created during a lockdown is not touched",
    "Before a raid, exempt staff channels that a role without staff permissions can see, since a lockdown counts those as public",
].join("\n")

const syntax = { error: "Check the lockdown command syntax. Use !lockdown help" }
const onOff = (word: string | undefined) => (word === "on" ? true : word === "off" ? false : undefined)
export function parseLockdownCommand(args: readonly string[]): LockdownCommand | { error: string } {
    const verb = args[0]?.toLowerCase()
    if (!verb || (verb === "status" && args.length === 1)) return { type: "status" }
    if (verb === "help" && args.length === 1) return { type: "help" }
    if (verb === "on" || verb === "off") {
        const text = freeText(args, 1)
        if (!hasText(text)) return { type: verb }
        return text.length > 512 ? syntax : { type: verb, reason: text }
    }
    if (verb === "exempt") {
        const action = args[1]?.toLowerCase()
        if (action === "list" && (args.length === 2 || (args.length === 3 && args[2]!.toLowerCase() === "next")))
            return { type: "exempt-list", ...(args[2] ? { next: true as const } : {}) }
        if ((action === "add" || action === "remove") && args.length === 3) {
            const channelId = commands.parseArgument(args[2], argument.channel)
            return channelId ? { type: "exempt", channelId, exempt: action === "add" } : syntax
        }
    }
    if (verb === "stages" && args.length === 2) {
        const enabled = onOff(args[1]?.toLowerCase())
        return enabled === undefined ? syntax : { type: "stages", enabled }
    }
    if (verb === "invites" && args.length === 2) {
        const pauseInvites = onOff(args[1]?.toLowerCase())
        return pauseInvites === undefined ? syntax : { type: "toggles", pauseInvites }
    }
    if (verb === "dms" && args.length === 2) {
        const pauseMemberDms = onOff(args[1]?.toLowerCase())
        return pauseMemberDms === undefined ? syntax : { type: "toggles", pauseMemberDms }
    }
    return syntax
}
/** Starting and lifting a lockdown and reading its state stay reachable for an Administrator at DEFCON 1 */
export const lockdownCritical = (command: LockdownCommand | { error: string }) =>
    "type" in command && (command.type === "on" || command.type === "off" || command.type === "status")
