import { isId } from "@neonflux/contracts/common"
import { REPORT_REASON_LENGTH } from "@neonflux/contracts/reports"
import { commands, text } from "@neontechspace/fluxerly/effect"
import { argument, wholeNumber } from "./command-arguments.ts"

/** The message a report is about, as its link names it */
export interface ReportTarget {
    readonly serverId: string
    readonly channelId: string
    readonly messageId: string
}
export type ReportCommand =
    | { type: "help" }
    /** A report without a target names no message, so only its command is hidden and its author told how to report */
    | { type: "report"; target?: ReportTarget; reason: string }
    | { type: "status" }
    | { type: "channel"; channelId: string | null }
    | { type: "limit"; limit: number }
    | { type: "block" | "unblock"; userId: string }
    | { type: "blocks"; next: boolean }

/** The audit log reason of a deleted report command. It stays plain, because its entry names the member who sent the command */
export const REPORT_AUDIT_REASON = "Command cleanup"
export const reportUsage =
    "To report a message, reply to it with !report and a reason, or send NeonFlux a DM with the message's link and a reason"
export const reportHelp = [
    "!report [reason]: As a reply to a message, reports it to staff. NeonFlux deletes the command, so nobody else sees it",
    "A message link and a reason, sent to NeonFlux in a DM: The same, without writing in the server",
    "Send !report help all for the staff commands",
].join("\n")
/** The staff forms !report help leaves out, listed by !report help all */
export const reportHelpAll = [
    "!report status: The staff channel, the limit, open reports and blocked members",
    "!report channel #channel|off: Where reports go, which turns them on, or off",
    "!report limit <1-20>: Reports one member may send per hour, 15 by default",
    "!report block @member: Ignore a member who sends false reports",
    "!report unblock @member: Let a member report again",
    "!report blocks [next]: Members who may not report",
]
const link = /^<?https?:\/\/[^\s/<>]+\/channels\/(\d{1,20})\/(\d{1,20})\/(\d{1,20})\/?>?(?=\s|$)/i
/** A text that starts with a message link: The message and what follows it */
export function reportLink(content: string): { target: ReportTarget; rest: string } | undefined {
    const trimmed = content.trimStart(),
        found = link.exec(trimmed)
    if (!found) return
    const [whole, serverId, channelId, messageId] = found
    return isId(serverId) && isId(channelId) && isId(messageId)
        ? { target: { serverId, channelId, messageId }, rest: trimmed.slice(whole.length).trim() }
        : undefined
}
/** A DM that starts with a message link, with or without !report before it */
export function privateReport(content: string) {
    const command = /^\s*!report(?=\s|$)/i.exec(content),
        found = reportLink(command ? content.slice(command[0].length) : content)
    return found ? { ...found, command: command !== null } : undefined
}
const reasonOf = (value: string) => text.truncate(value.trim(), { maxLength: REPORT_REASON_LENGTH })

/**
 * The words after !report as typed, since a reason may hold quotes and apostrophes. In a reply every word is the reason, so a reason that
 * starts like a staff command stays a report
 */
export function parseReportCommand(raw: string, reply: boolean): ReportCommand | { error: string } {
    const words = raw.trim().split(/\s+/).filter(Boolean),
        verb = words[0]?.toLowerCase()
    if (reply) return { type: "report", reason: reasonOf(raw) }
    const linked = reportLink(raw)
    if (linked) return { type: "report", target: linked.target, reason: reasonOf(linked.rest) }
    if (!verb || (verb === "help" && words.length === 1)) return { type: "help" }
    if (verb === "status" && words.length === 1) return { type: "status" }
    if (verb === "channel" && words.length === 2) {
        const channelId = commands.parseArgument(words[1], argument.channel)
        if (words[1]!.toLowerCase() === "off") return { type: "channel", channelId: null }
        if (channelId) return { type: "channel", channelId }
    }
    if (verb === "limit" && words.length === 2) {
        const limit = wholeNumber(words[1], 1, 20)
        return limit === undefined ? { error: "Members can send 1 to 20 reports per hour" } : { type: "limit", limit }
    }
    if ((verb === "block" || verb === "unblock") && words.length === 2) {
        const userId = commands.parseArgument(words[1], argument.user)
        if (userId) return { type: verb, userId }
    }
    if (verb === "blocks" && (words.length === 1 || (words.length === 2 && words[1]!.toLowerCase() === "next")))
        return { type: "blocks", next: words.length === 2 }
    return { type: "report", reason: reasonOf(raw) }
}
