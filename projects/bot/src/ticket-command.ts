import { hasText, isName } from "@neonflux/contracts/common"
import {
    TICKET_QUESTIONS,
    TICKET_SUPPORT_ROLES,
    type TicketAudience,
    type TicketVisibility,
} from "@neonflux/contracts/tickets"
import { commands } from "@neontechspace/fluxerly/effect"
import { argument, switchedOn, typedText } from "./command-arguments.ts"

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
    | { type: "category-set"; name: string; field: "mention"; value: boolean }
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
    | { type: "list"; closed?: true; next?: true }
    // In a ticket's own channel these may leave the number out
    | { type: "show" | "claim" | "unclaim" | "close" | "reopen"; ticketNo?: number }
    | { type: "add" | "remove"; ticketNo?: number; userId: string }
    | { type: "intake" | "reconcile" | "abandon"; ticketNo: number }
    | { type: "attempt"; ticketNo: number; attemptNo?: number }
    | { type: "erase"; ticketNo: number; confirmed: true }
    | { type: "delete"; ticketNo: number; confirmed: true; withoutTranscript?: true }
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
    "!ticket list [closed] [next]: The tickets you can see, open ones first, or only the closed ones. A server channel lists only those whose readers include everyone who reads it",
    "!ticket show [number]: A ticket's state, people and channel. In the ticket's own channel the number may be left out",
    "!ticket claim|unclaim [number]: Take a ticket, or release it",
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
    "!ticket category set <name> mention|enabled on|off: Mention its support roles in a new ticket, or turn the category on or off",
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
    "!ticket add|remove [number] @user: Let one more member into a private ticket, or take them out again",
    "!ticket priority [number] low|normal|high|urgent: Set a ticket's priority",
    "!ticket reply [number] canned <name>: Post a canned reply",
    "!ticket note <number> add <text> | list [next] | show <note>: Staff notes, privately or in a channel only its support roles see",
    "!ticket transcript <number> capture: Bring the ticket's saved transcript up to date",
    "!ticket transcript <number> list [next] | show <transcript> [next] | file [transcript]: Read saved transcripts, privately or in a channel only the ticket's readers see",
    "!ticket attempt <number> [try]: What the last ticket action did, or one numbered try",
    "!ticket reconcile <number>: Check a close, reopen or opening that was not confirmed",
    "!ticket abandon <number>: Free the member's ticket slot when an opening was not confirmed",
    "!ticket delete <number> confirm [anyway]: Delete a closed ticket's channel, also when its transcript could not be saved",
    "!ticket erase <number> confirm: Erase its stored answers, notes and transcripts",
]

/** A question's place in its category */
const questionIndex = { type: "integer", min: 1, max: TICKET_QUESTIONS } as const
const name = (value: string | undefined) => (value && isName(value.toLowerCase()) ? value.toLowerCase() : undefined)
/** A ticket, request, note or transcript number, which people also write as #12 */
const number = (value: string | undefined) => commands.parseArgument(value?.replace(/^#/, ""), argument.positive)
const text = (value: string | undefined, max = 2000) =>
    value !== undefined && value.length <= max && hasText(value) ? value : undefined
const visibility = (value: string | undefined): TicketVisibility | undefined =>
    value === "private" || value === "public" ? value : undefined
const priorities = ["low", "normal", "high", "urgent"] as const
const priority = (value: string | undefined) => priorities.find((known) => known === value)
const roleIds = (input: readonly string[]) => {
    if (input.length === 1 && input[0]!.toLowerCase() === "none") return []
    const ids = input.map((value) => commands.parseArgument(value, argument.role))
    return ids.length > 0 && ids.length <= TICKET_SUPPORT_ROLES && ids.every((id) => id !== undefined)
        ? [...new Set(ids as string[])]
        : undefined
}

// The forms of the help texts, such as "category create <name> private|public #parent|none @roles|none"
const forms = [...ticketHelp.split("\n"), ...ticketHelpAll]
    .filter((line) => line.startsWith("!ticket "))
    .flatMap((line) => line.slice(0, line.indexOf(": ")).split(" | !ticket "))
    .map((form) => form.replace(/^!ticket /, ""))
/** Names the form of the command someone started, or up to three when it could be several */
function formError(words: readonly string[]) {
    const scored = forms.flatMap((form) => {
        const [verb, ...rest] = form.split(" ")
        return verb!.split("|").includes(words[0] ?? "")
            ? [{ form, score: rest.filter((word, index) => word.split("|").includes(words[index + 1] ?? "")).length }]
            : []
    })
    const best = Math.max(...scored.map(({ score }) => score)),
        close = scored.filter(({ score }) => score === best).map(({ form }) => `\`!ticket ${form}\``)
    return {
        error: !close.length
            ? "NeonFlux has no such ticket command. Use !ticket help for examples"
            : close.length > 3
              ? "Check the command. Use !ticket help all to see every form"
              : `Write it as ${close.join(" or ")}`,
    }
}

/** source is the command after the prefix, so text at the end of a command needs no quotes and keeps its line breaks */
export function parseTicketCommand(input: readonly string[], source?: string): TicketCommand | { error: string } {
    // args leaves the first word out, which the source still holds
    const ending = (from: number) => typedText(input, from + 1, source)
    const args = [...input],
        verb = args.shift()?.toLowerCase() ?? "help"
    // Fixed words such as on or next count in any case, while names, numbers and text are read as typed
    const words = args.map((value) => value.toLowerCase()),
        only = (count: number, word: string) => args.length === count + 1 && words[count] === word
    // Text at the end of a command that is too long says so, since the form of the command was right
    const long = (from: number, max: number, what: string) =>
        args.length > from && ending(from).length > max
            ? { error: `${what} allows at most ${max} characters, and this one has ${ending(from).length}` }
            : undefined
    const error = formError([verb, ...words])
    if ((verb === "help" || verb === "settings") && args.length === 0) return { type: verb }
    if (verb === "categories" && (!args.length || only(0, "next")))
        return { type: "categories", ...(args[0] ? { next: true } : {}) }
    const module = verb === "module" && args.length === 1 ? switchedOn(args[0]) : undefined
    if (module !== undefined) return { type: "module", enabled: module }
    const days =
        verb === "retention" && args.length === 1
            ? commands.parseArgument(args[0], { type: "integer", min: 1, max: 365 })
            : undefined
    if (days) return { type: "retention", days }
    if (verb === "category") {
        const operation = words[0],
            category = name(args[1])
        if (!category) return error
        if ((operation === "show" || operation === "delete") && args.length === 2)
            return { type: operation === "show" ? "category-show" : "category-delete", name: category }
        if (operation === "create" && args.length >= 5 && visibility(words[2])) {
            const parentId = words[3] === "none" ? null : commands.parseArgument(args[3], argument.channel),
                supportRoleIds = roleIds(args.slice(4))
            if (parentId !== undefined && supportRoleIds)
                return {
                    type: "category-create",
                    name: category,
                    visibility: visibility(words[2])!,
                    supportRoleIds,
                    ...(parentId ? { parentId } : {}),
                }
        }
        if (operation === "set") {
            const field = words[2]
            if (field === "visibility" && args.length === 4 && visibility(words[3]))
                return { type: "category-set", name: category, field, value: visibility(words[3])! }
            const parentId =
                field === "parent" && args.length === 4
                    ? words[3] === "none"
                        ? null
                        : commands.parseArgument(args[3], argument.channel)
                    : undefined
            if (parentId !== undefined)
                return { type: "category-set", name: category, field: "parent", value: parentId }
            const on = args.length === 4 ? switchedOn(args[3]) : undefined
            if ((field === "enabled" || field === "mention") && on !== undefined)
                return { type: "category-set", name: category, field, value: on }
            if (field === "description" && args.length >= 4)
                return (
                    long(3, 1000, "A description") ?? { type: "category-set", name: category, field, value: ending(3) }
                )
            const staff = field === "staff" ? roleIds(args.slice(3)) : undefined
            if (staff) return { type: "category-set", name: category, field: "staff", value: staff }
        }
    }
    if (verb === "question" && name(args[0])) {
        const category = name(args[0])!,
            operation = words[1]
        if (operation === "clear" && args.length === 2) return { type: "question", name: category, operation }
        if (operation === "add" && text(ending(2), 200))
            return { type: "question", name: category, operation, text: ending(2) }
        const index = commands.parseArgument(args[2], questionIndex)
        if (operation === "set" && index && text(ending(3), 200))
            return { type: "question", name: category, operation, index, text: ending(3) }
        if (operation === "remove" && args.length === 3 && index)
            return { type: "question", name: category, operation, index }
        const tooLong =
            operation === "add"
                ? long(2, 200, "A question")
                : operation === "set" && index
                  ? long(3, 200, "A question")
                  : undefined
        if (tooLong) return tooLong
    }
    if (verb === "canned" && name(args[0])) {
        const category = name(args[0])!,
            operation = words[1]
        if (operation === "list" && (args.length === 2 || only(2, "next")))
            return { type: "canned", category, operation, ...(args[2] ? { next: true } : {}) }
        if (operation === "remove" && args.length === 3 && name(args[2]))
            return { type: "canned", category, operation, name: name(args[2])! }
        if (operation === "set" && args.length === 4 && name(args[2]) && name(args[3]))
            return { type: "canned", category, operation, name: name(args[2])!, templateName: name(args[3])! }
    }
    if (verb === "open" && args.length === 0) return { type: "open" }
    if (verb === "open" && args.length === 1 && name(args[0])) return { type: "open", category: name(args[0])! }
    if (verb === "panels" && (!args.length || only(0, "next")))
        return { type: "panels", ...(args[0] ? { next: true } : {}) }
    if (verb === "panel" && args.length === 2 && name(args[0])) {
        if (words[1] === "remove") return { type: "panel-remove", category: name(args[0])! }
        const channelId = commands.parseArgument(args[1], argument.channel)
        if (channelId) return { type: "panel", category: name(args[0])!, channelId }
    }
    // In a ticket's own channel the number may be left out
    if (["show", "claim", "unclaim", "close", "reopen"].includes(verb) && args.length === 0)
        return { type: verb as "show" }
    if (verb === "priority" && args.length === 1 && priority(words[0]))
        return { type: "priority", priority: priority(words[0])! }
    // canned keeps its small letters here, since a reply may start with the word
    if (verb === "reply" && args.length === 2 && args[0] === "canned" && name(args[1]))
        return { type: "reply-canned", name: name(args[1])! }
    if (verb === "reply" && args.length === 1 && text(args[0])) return { type: "reply", text: args[0]! }
    if (verb === "reply" && args.length > 1 && args[0] !== "canned" && !/^#?\d/.test(args[0]!))
        return text(ending(0)) ? { type: "reply", text: ending(0) } : (long(0, 2000, "A reply") ?? error)
    if ((verb === "add" || verb === "remove") && args.length && args.length <= 2) {
        const userId = commands.parseArgument(args.at(-1), argument.user),
            ticketNo = args.length === 2 ? number(args[0]) : undefined
        if (userId && (args.length === 1 || ticketNo)) return { type: verb, userId, ...(ticketNo ? { ticketNo } : {}) }
    }
    const no = number(args[0])
    const answerIndex = verb === "answer" ? commands.parseArgument(args[1], questionIndex) : undefined
    if (verb === "answer" && no && answerIndex)
        return text(ending(2))
            ? { type: "answer", intakeNo: no, index: answerIndex, text: ending(2) }
            : (long(2, 2000, "An answer") ?? error)
    if ((verb === "review" || verb === "cancel") && args.length === 1 && no) return { type: verb, intakeNo: no }
    if (verb === "submit" && args.length === 2 && no && visibility(words[1]))
        return { type: "submit", intakeNo: no, visibility: visibility(words[1])! }
    if (
        verb === "list" &&
        (!args.length || only(0, "next") || only(0, "closed") || (words[0] === "closed" && only(1, "next")))
    )
        return {
            type: "list",
            ...(words[0] === "closed" ? { closed: true } : {}),
            ...(words.at(-1) === "next" ? { next: true } : {}),
        }
    if (
        ["show", "intake", "claim", "unclaim", "close", "reopen", "reconcile", "abandon"].includes(verb) &&
        args.length === 1 &&
        no
    )
        return { type: verb as "show", ticketNo: no }
    const attemptNo = verb === "attempt" ? number(args[1]) : undefined
    if (verb === "attempt" && args.length === 1 && no) return { type: "attempt", ticketNo: no }
    if (verb === "attempt" && args.length === 2 && no && attemptNo) return { type: "attempt", ticketNo: no, attemptNo }
    if ((verb === "delete" || verb === "erase") && no && only(1, "confirm"))
        return { type: verb, ticketNo: no, confirmed: true }
    if (verb === "delete" && no && words[1] === "confirm" && only(2, "anyway"))
        return { type: verb, ticketNo: no, confirmed: true, withoutTranscript: true }
    if (verb === "priority" && args.length === 2 && no && priority(words[1]))
        return { type: "priority", ticketNo: no, priority: priority(words[1])! }
    if (verb === "reply" && no) {
        if (args.length === 3 && args[1] === "canned" && name(args[2]))
            return { type: "reply-canned", ticketNo: no, name: name(args[2])! }
        if (args.length === 2 && text(args[1])) return { type: "reply", ticketNo: no, text: args[1]! }
        // Without quotes the number could belong to the text, and the reply would go to another ticket
        if (args.length > 2 && args[1] !== "canned")
            return {
                error: `The number could be part of the text, so use quotes. \`!ticket reply "${args[0]} ..."\` answers in this ticket, and \`!ticket reply ${no} "..."\` in ticket #${no}`,
            }
    }
    if (verb === "note" && no) {
        if (words[1] === "add" && args.length > 2)
            return text(ending(2))
                ? { type: "note", ticketNo: no, text: ending(2) }
                : (long(2, 2000, "A note") ?? error)
        if (words[1] === "list" && (args.length === 2 || only(2, "next")))
            return { type: "notes", ticketNo: no, ...(args[2] ? { next: true } : {}) }
        const noteNo = number(args[2])
        if (words[1] === "show" && args.length === 3 && noteNo) return { type: "note-show", ticketNo: no, noteNo }
    }
    if (verb === "transcript" && no) {
        const transcriptNo = number(args[2])
        if (words[1] === "capture" && args.length === 2) return { type: "transcript-capture", ticketNo: no }
        if (words[1] === "file" && args.length === 2) return { type: "transcript-file", ticketNo: no }
        if (words[1] === "file" && args.length === 3 && transcriptNo)
            return { type: "transcript-file", ticketNo: no, transcriptNo }
        if (words[1] === "list" && (args.length === 2 || only(2, "next")))
            return { type: "transcript-list", ticketNo: no, ...(args[2] ? { next: true } : {}) }
        if (words[1] === "show" && transcriptNo && (args.length === 3 || only(3, "next")))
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
