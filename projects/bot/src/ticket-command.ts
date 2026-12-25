import { hasText, isName } from "@neonflux/contracts/common"
import {
    TICKET_QUESTIONS,
    TICKET_SUPPORT_ROLES,
    type TicketAudience,
    type TicketVisibility,
} from "@neonflux/contracts/tickets"
import { commands } from "@neontechspace/fluxerly/effect"
import { argument, typedText } from "./command-arguments.ts"

export type TicketCommand =
    | { type: "help" | "settings" }
    | { type: "categories"; next?: true }
    | { type: "module"; enabled: boolean }
    | { type: "retention"; days: number }
    | {
          type: "category-create"
          name: string
          visibility: TicketVisibility
          parentId?: string
          supportRoleIds: string[]
      }
    | { type: "category-show" | "category-delete"; name: string }
    | { type: "category-set"; name: string; field: "visibility"; value: TicketVisibility }
    | { type: "category-set"; name: string; field: "parent"; value: string | null }
    | { type: "category-set"; name: string; field: "staff"; value: string[] }
    | { type: "category-set"; name: string; field: "enabled"; value: boolean }
    | { type: "category-set"; name: string; field: "description"; value: string }
    | { type: "question"; name: string; operation: "add"; text: string }
    | { type: "question"; name: string; operation: "set"; index: number; text: string }
    | { type: "question"; name: string; operation: "remove"; index: number }
    | { type: "question"; name: string; operation: "clear" }
    | { type: "canned"; category: string; operation: "list"; next?: true }
    | { type: "canned"; category: string; operation: "remove"; name: string }
    | { type: "canned"; category: string; operation: "set"; name: string; templateName: string }
    | { type: "open"; category?: string }
    | { type: "answer"; intakeNo: number; index: number; text: string }
    | { type: "review" | "cancel"; intakeNo: number }
    | { type: "submit"; intakeNo: number; visibility: TicketVisibility }
    // A plain DM routed to the member's one open intake, never parsed from a command
    | { type: "intake-reply"; intakeNo: number; text: string }
    | { type: "list"; next?: true }
    // In a ticket's own channel these may leave the number out
    | { type: "show" | "claim" | "unclaim" | "close" | "reopen"; ticketNo?: number }
    | { type: "intake" | "reconcile" | "abandon"; ticketNo: number }
    | { type: "attempt"; ticketNo: number; attemptNo?: number }
    | { type: "delete" | "erase"; ticketNo: number; confirmed: true }
    | { type: "priority"; ticketNo?: number; priority: "low" | "normal" | "high" | "urgent" }
    | { type: "reply"; ticketNo?: number; text: string }
    | { type: "reply-canned"; ticketNo?: number; name: string }
    | { type: "notes"; ticketNo: number; next?: true }
    | { type: "note"; ticketNo: number; text: string }
    | { type: "note-show"; ticketNo: number; noteNo: number }
    | { type: "transcript-capture"; ticketNo: number }
    | { type: "transcript-list"; ticketNo: number; next?: true }
    | { type: "transcript-show"; ticketNo: number; transcriptNo: number; next?: true }
    | { type: "transcript-file"; ticketNo: number; transcriptNo?: number }
    | { type: "panel"; category: string; channelId: string }
    | { type: "panel-remove"; category: string }
    | { type: "panels"; next?: true }

export const ticketHelp = [
    "!ticket open [category]: Open a ticket. NeonFlux asks its questions privately",
    "!ticket list [next]: The tickets you can see. A server channel lists only those whose readers include everyone who reads it",
    "!ticket show [number]: A ticket's state, people and channel. In the ticket's own channel the number may be left out",
    "!ticket claim [number]: Take a ticket",
    '!ticket reply <text> | <number> "text": Reply in this ticket\'s channel, or in the one you name',
    "!ticket close|reopen [number]: Close a ticket or open it again",
    "!ticket category create <name> private|public #parent|none @roles|none: Add a category",
    "!ticket module on|off: Turn tickets on or off",
    "Send !ticket help all for the other commands",
].join("\n")
/** The forms !ticket help leaves out, listed by !ticket help all */
export const ticketHelpAll = [
    "!ticket categories [next]: The ticket categories",
    "!ticket settings: The ticket settings",
    "!ticket retention <1-365>: Days a closed ticket's private text is kept, 30 by default",
    "!ticket category show|delete <name>: Show or delete a category",
    "!ticket category set <name> description <text>: Its public description",
    "!ticket category set <name> visibility private|public: Whether its new tickets are private or public",
    "!ticket category set <name> parent #category|none: Where its channels go",
    "!ticket category set <name> staff @roles|none: Its support roles",
    "!ticket category set <name> enabled on|off: Turn a category on or off",
    "!ticket question <category> add <question>: Add an opening question, up to 25",
    "!ticket question <category> set <1-25> <question>: Change a question",
    "!ticket question <category> remove <1-25> | clear: Remove one question or all",
    "!ticket canned <category> set <name> <template>: A canned reply that follows a publishing template",
    "!ticket canned <category> remove <name> | list [next]: Remove or list canned replies",
    "!ticket panel <category> #channel|remove | !ticket panels [next]: Post or remove a panel members react to for a ticket, or list them",
    "!ticket answer <number> <1-25> <answer>: Answer an opening question, in a DM",
    "!ticket review|cancel <number>: Check your answers or stop, in a DM",
    "!ticket submit <number> private|public: Send your answers and open the ticket, in a DM",
    "!ticket intake <number>: A ticket's opening answers, privately or in a channel only its support roles see",
    "!ticket unclaim [number]: Release a ticket you took",
    "!ticket priority [number] low|normal|high|urgent: Set a ticket's priority",
    "!ticket reply [number] canned <name>: Post a canned reply",
    "!ticket note <number> add <text> | list [next] | show <note>: Staff notes, privately or in a channel only its support roles see",
    "!ticket transcript <number> capture: Bring the ticket's saved transcript up to date",
    "!ticket transcript <number> list [next] | show <transcript> [next] | file [transcript]: Read saved transcripts, privately or in a channel only the ticket's readers see",
    "!ticket attempt <number> [try]: What the last ticket action did, or one numbered try",
    "!ticket reconcile <number>: Check a close, reopen or opening that was not confirmed",
    "!ticket abandon <number>: Free the member's ticket slot when an opening was not confirmed",
    "!ticket delete <number> confirm: Delete a closed ticket's channel",
    "!ticket erase <number> confirm: Erase its stored answers, notes and transcripts",
]

/** A question's place in its category */
const questionIndex = { type: "integer", min: 1, max: TICKET_QUESTIONS } as const
const name = (value: string | undefined) => (value && isName(value.toLowerCase()) ? value.toLowerCase() : undefined)
const text = (value: string | undefined, max = 2000) =>
    value !== undefined && value.length <= max && hasText(value) ? value : undefined
const visibility = (value: string | undefined): TicketVisibility | undefined =>
    value === "private" || value === "public" ? value : undefined
const roleIds = (input: readonly string[]) => {
    if (input.length === 1 && input[0] === "none") return []
    const ids = input.map((value) => commands.parseArgument(value, argument.role))
    return ids.length > 0 && ids.length <= TICKET_SUPPORT_ROLES && ids.every((id) => id !== undefined)
        ? [...new Set(ids as string[])]
        : undefined
}

/** source is the command after the prefix, so text at the end of a command needs no quotes and keeps its line breaks */
export function parseTicketCommand(input: readonly string[], source?: string): TicketCommand | { error: string } {
    // args leaves the first word out, which the source still holds
    const ending = (from: number) => typedText(input, from + 1, source)
    const args = [...input],
        verb = args.shift()?.toLowerCase() ?? "help"
    const error = { error: "Check quoting and syntax. Use !ticket help for examples" }
    if (["help", "settings"].includes(verb) && args.length === 0) return { type: verb as "help" | "settings" }
    if (verb === "categories" && (!args.length || (args.length === 1 && args[0] === "next")))
        return { type: "categories", ...(args[0] ? { next: true } : {}) }
    if (verb === "module" && args.length === 1 && ["on", "off"].includes(args[0]!))
        return { type: "module", enabled: args[0] === "on" }
    const days =
        verb === "retention" && args.length === 1
            ? commands.parseArgument(args[0], { type: "integer", min: 1, max: 365 })
            : undefined
    if (days) return { type: "retention", days }
    if (verb === "category") {
        const operation = args[0],
            category = name(args[1])
        if (!category) return error
        if (["show", "delete"].includes(operation ?? "") && args.length === 2)
            return { type: operation === "show" ? "category-show" : "category-delete", name: category }
        if (operation === "create" && args.length >= 5 && visibility(args[2])) {
            const parentId = args[3] === "none" ? null : commands.parseArgument(args[3], argument.channel),
                supportRoleIds = roleIds(args.slice(4))
            if (parentId !== undefined && supportRoleIds)
                return {
                    type: "category-create",
                    name: category,
                    visibility: visibility(args[2])!,
                    supportRoleIds,
                    ...(parentId ? { parentId } : {}),
                }
        }
        if (operation === "set") {
            const field = args[2]
            if (field === "visibility" && args.length === 4 && visibility(args[3]))
                return { type: "category-set", name: category, field, value: visibility(args[3])! }
            const parentId =
                field === "parent" && args.length === 4
                    ? args[3] === "none"
                        ? null
                        : commands.parseArgument(args[3], argument.channel)
                    : undefined
            if (parentId !== undefined)
                return { type: "category-set", name: category, field: "parent", value: parentId }
            if (field === "enabled" && args.length === 4 && ["on", "off"].includes(args[3]!))
                return { type: "category-set", name: category, field, value: args[3] === "on" }
            if (field === "description" && args.length >= 4 && ending(3).length <= 1000)
                return { type: "category-set", name: category, field, value: ending(3) }
            const staff = field === "staff" ? roleIds(args.slice(3)) : undefined
            if (staff) return { type: "category-set", name: category, field: "staff", value: staff }
        }
    }
    if (verb === "question" && name(args[0])) {
        const category = name(args[0])!,
            operation = args[1]
        if (operation === "clear" && args.length === 2) return { type: "question", name: category, operation }
        if (operation === "add" && text(ending(2), 200))
            return { type: "question", name: category, operation, text: ending(2) }
        const index = commands.parseArgument(args[2], questionIndex)
        if (operation === "set" && index && text(ending(3), 200))
            return { type: "question", name: category, operation, index, text: ending(3) }
        if (operation === "remove" && args.length === 3 && index)
            return { type: "question", name: category, operation, index }
    }
    if (verb === "canned" && name(args[0])) {
        const category = name(args[0])!,
            operation = args[1]
        if (operation === "list" && (args.length === 2 || (args.length === 3 && args[2] === "next")))
            return { type: "canned", category, operation, ...(args[2] ? { next: true } : {}) }
        if (operation === "remove" && args.length === 3 && name(args[2]))
            return { type: "canned", category, operation, name: name(args[2])! }
        if (operation === "set" && args.length === 4 && name(args[2]) && name(args[3]))
            return { type: "canned", category, operation, name: name(args[2])!, templateName: name(args[3])! }
    }
    if (verb === "open" && args.length === 0) return { type: "open" }
    if (verb === "open" && args.length === 1 && name(args[0])) return { type: "open", category: name(args[0])! }
    if (verb === "panels" && (!args.length || (args.length === 1 && args[0] === "next")))
        return { type: "panels", ...(args[0] ? { next: true } : {}) }
    if (verb === "panel" && args.length === 2 && name(args[0])) {
        if (args[1] === "remove") return { type: "panel-remove", category: name(args[0])! }
        const channelId = commands.parseArgument(args[1], argument.channel)
        if (channelId) return { type: "panel", category: name(args[0])!, channelId }
    }
    // In a ticket's own channel the number may be left out
    if (["show", "claim", "unclaim", "close", "reopen"].includes(verb) && args.length === 0)
        return { type: verb as "show" }
    if (verb === "priority" && args.length === 1 && ["low", "normal", "high", "urgent"].includes(args[0]!))
        return { type: "priority", priority: args[0] as "low" }
    if (verb === "reply" && args.length === 2 && args[0] === "canned" && name(args[1]))
        return { type: "reply-canned", name: name(args[1])! }
    if (verb === "reply" && args.length === 1 && text(args[0])) return { type: "reply", text: args[0]! }
    if (verb === "reply" && args.length > 1 && args[0] !== "canned" && !/^#?\d/.test(args[0]!) && text(ending(0)))
        return { type: "reply", text: ending(0) }
    const no = commands.parseArgument(args[0], argument.positive)
    const answerIndex = verb === "answer" ? commands.parseArgument(args[1], questionIndex) : undefined
    if (verb === "answer" && no && answerIndex && text(ending(2)))
        return { type: "answer", intakeNo: no, index: answerIndex, text: ending(2) }
    if ((verb === "review" || verb === "cancel") && args.length === 1 && no) return { type: verb, intakeNo: no }
    if (verb === "submit" && args.length === 2 && no && visibility(args[1]))
        return { type: "submit", intakeNo: no, visibility: visibility(args[1])! }
    if (verb === "list" && (!args.length || (args.length === 1 && args[0] === "next")))
        return { type: "list", ...(args[0] ? { next: true } : {}) }
    if (
        ["show", "intake", "claim", "unclaim", "close", "reopen", "reconcile", "abandon"].includes(verb) &&
        args.length === 1 &&
        no
    )
        return { type: verb as "show", ticketNo: no }
    const attemptNo = verb === "attempt" ? commands.parseArgument(args[1], argument.positive) : undefined
    if (verb === "attempt" && args.length === 1 && no) return { type: "attempt", ticketNo: no }
    if (verb === "attempt" && args.length === 2 && no && attemptNo) return { type: "attempt", ticketNo: no, attemptNo }
    if ((verb === "delete" || verb === "erase") && args.length === 2 && no && args[1] === "confirm")
        return { type: verb, ticketNo: no, confirmed: true }
    if (verb === "priority" && args.length === 2 && no && ["low", "normal", "high", "urgent"].includes(args[1]!))
        return { type: "priority", ticketNo: no, priority: args[1] as "low" }
    if (verb === "reply" && no) {
        if (args.length === 3 && args[1] === "canned" && name(args[2]))
            return { type: "reply-canned", ticketNo: no, name: name(args[2])! }
        if (args.length === 2 && text(args[1])) return { type: "reply", ticketNo: no, text: args[1]! }
        // Without quotes the number could belong to the text, and the reply would go to another ticket
        if (args.length > 2 && args[1] !== "canned")
            return { error: `Put the text in quotes after a ticket number, such as !ticket reply ${no} "text"` }
    }
    if (verb === "note" && no) {
        if (args[1] === "add" && text(ending(2))) return { type: "note", ticketNo: no, text: ending(2) }
        if (args[1] === "list" && (args.length === 2 || (args.length === 3 && args[2] === "next")))
            return { type: "notes", ticketNo: no, ...(args[2] ? { next: true } : {}) }
        const noteNo = commands.parseArgument(args[2], argument.positive)
        if (args[1] === "show" && args.length === 3 && noteNo) return { type: "note-show", ticketNo: no, noteNo }
    }
    if (verb === "transcript" && no) {
        const transcriptNo = commands.parseArgument(args[2], argument.positive)
        if (args[1] === "capture" && args.length === 2) return { type: "transcript-capture", ticketNo: no }
        if (args[1] === "file" && args.length === 2) return { type: "transcript-file", ticketNo: no }
        if (args[1] === "file" && args.length === 3 && transcriptNo)
            return { type: "transcript-file", ticketNo: no, transcriptNo }
        if (args[1] === "list" && (args.length === 2 || (args.length === 3 && args[2] === "next")))
            return { type: "transcript-list", ticketNo: no, ...(args[2] ? { next: true } : {}) }
        if (args[1] === "show" && transcriptNo && (args.length === 3 || (args.length === 4 && args[3] === "next")))
            return {
                type: "transcript-show",
                ticketNo: no,
                transcriptNo,
                ...(args[3] ? { next: true } : {}),
            }
    }
    return error
}

/** The intake forms, which carry or show a member's answers, so they work only in a DM */
export function ticketDmOnlyCommand(command: TicketCommand) {
    return ["answer", "review", "submit", "cancel", "intake-reply"].includes(command.type)
}
/**
 * Who must be the only ones who can see a server channel for a command's private answer there. Staff notes and intake
 * answers need a channel only the ticket's staff see, so the requester never reads them there. Transcripts may also
 * answer where the requester can
 */
export function ticketDestinationCommand(command: TicketCommand): TicketAudience | undefined {
    if (["intake", "notes", "note", "note-show"].includes(command.type)) return "staff"
    if (["transcript-list", "transcript-show", "transcript-file"].includes(command.type)) return "readers"
    return undefined
}
