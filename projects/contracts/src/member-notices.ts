import type { AutomodRule } from "./moderation.ts"
import type { PublishingContent } from "./publishing-base.ts"
import type { TicketVisibility } from "./tickets.ts"

// What members read from NeonFlux when it lets them in, helps them or acts on them. The bot and the backend send these messages, and the
// dashboard shows the same ones beside the settings, so a preview never says anything else than what arrives

/** One message before the server's reply style is applied. A note closes the description */
export interface MemberCard {
    readonly title: string
    readonly description?: string
    readonly fields?: readonly (readonly [label: string, value: string])[]
    readonly note?: string
    readonly footer?: string
}
/** The color of NeonFlux's own cards */
export const CARD_COLOR = 0x5560e6
const code = (text: string) => `\`${text}\``
const capital = (text: string) => `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`

/** A card as the one message it becomes in the server's reply style. The bot splits longer cards, which none of these are */
export function cardContent(card: MemberCard, style: "embed" | "text" = "embed"): PublishingContent {
    const { title, fields = [], footer } = card,
        description = [card.description, card.note].filter(Boolean).join("\n")
    return style === "text"
        ? {
              content: [
                  `**${title}**`,
                  description,
                  ...fields.map(([label, value]) => `**${label}:** ${value}`),
                  footer ?? "",
              ]
                  .filter(Boolean)
                  .join("\n"),
          }
        : {
              content: "",
              embed: {
                  color: CARD_COLOR,
                  title,
                  ...(description ? { description } : {}),
                  ...(fields.length ? { fields: fields.map(([name, value]) => ({ name, value })) } : {}),
                  ...(footer ? { footer: { text: footer } } : {}),
              },
          }
}

/** What happened to a member, of the actions that tell them */
export type NoticeAction = "warn" | "timeout" | "kick" | "ban" | "jail" | "unjail" | "delete"
const noticeTitles: Record<NoticeAction, string> = {
    warn: "Warning in",
    timeout: "Timed out in",
    kick: "Kicked from",
    ban: "Banned from",
    jail: "Jailed in",
    unjail: "Released from jail in",
    delete: "Your message was removed in",
}
/** What a filter caught, in words for the member it caught. Its name is for staff and says little to anyone else */
export const caughtBy: Record<AutomodRule["type"] | "probation", string> = {
    spam: "Too many messages in a short time",
    repeat: "The same message several times",
    "channel-burst": "Messages in many channels at once",
    "raid-wave": "The same message from many accounts",
    mentions: "Too many mentions in one message",
    "mention-rate": "Too many mentions in a short time",
    "link-rate": "Too many links in a short time",
    "deceptive-links": "A link that looks like a fake",
    invites: "An invite to another server",
    domains: "A link to a website that is not allowed here",
    words: "A word that is not allowed here",
    attachments: "A file type that is not allowed here",
    probation: "New members cannot post links, invites or files right away",
}
/** The direct message to a member NeonFlux or its staff acted on */
export function noticeCard(notice: {
    action: NoticeAction
    server: string
    reason: string
    caseNo: number
    /** The mention of the channel a message was removed from */
    channel?: string | undefined
    /** When a timeout ends, as a timestamp */
    until?: string | undefined
    /** How long a ban or jail lasts, in words */
    length?: string | undefined
    /** Whether the server takes appeals for this action */
    appeals: boolean
    /** Names the server in the commands, where one bot serves several */
    option?: string
}): MemberCard {
    const { action, server, reason, caseNo, channel, until, length, appeals, option = "" } = notice
    return {
        title: `${noticeTitles[action]} ${server}`,
        fields: [
            ["Reason", reason],
            ...(action === "delete" && channel ? [["Channel", channel] as const] : []),
            ...(until ? [["Until", until] as const] : length ? [["Length", length] as const] : []),
            ["Case", `#${caseNo}`],
            // Members are offered the appeal commands only while the server takes appeals
            ...(appeals
                ? [
                      ["Appeal", `Reply here with ${code(`!appeal${option} submit ${caseNo} <your reason>`)}`] as const,
                      ["Your cases", `Reply here with ${code(`!appeal${option} cases`)}`] as const,
                  ]
                : []),
        ],
    }
}

/** The direct message with a newcomer's verification link. Staff look the member up by the reference when the link does not work for them */
export const verificationLinkCard = (server: string, link: string, reference: string): MemberCard => ({
    title: `Get access to ${server}`,
    description:
        "Open the link and sign in with this account. Then hold a glowing spark inside a ring of moving dots until it is full of light",
    fields: [
        ["Your link", link],
        ["Time", "10 minutes to open the link, then 2 minutes and three tries. After that, a new link takes 5 minutes"],
        ["If it does not work", `Send server staff this reference: ${code(reference)}`],
    ],
})
/** The hours a newcomer has to verify, in words */
export const waitedHours = (hours: number) =>
    hours % 24 === 0 && hours > 24 ? `${hours / 24} days` : hours === 1 ? "an hour" : `${hours} hours`
/** The direct message to someone who is kicked because they did not verify in time. It is their only way to learn why the server is gone */
export const notVerifiedCard = (server: string, hours: number): MemberCard => ({
    title: `You were removed from ${server}`,
    description: `New members have ${waitedHours(hours)} to verify there, and that time is up`,
    note: "This is not a ban. Join again whenever you like and verify to stay",
})

/** The emoji members react with on a ticket panel */
export const TICKET_PANEL_EMOJI = "🎫"
/** The message that members open a ticket from */
export const ticketPanelCard = (category: string, description: string): MemberCard => ({
    title: `${capital(category)} tickets`,
    description: `${description ? `${description}\n\n` : ""}React with ${TICKET_PANEL_EMOJI} to open a ticket\nThe questions come as a direct message, so allow those from this server`,
})
/** Who reads the ticket, before the member writes the first answer */
export const ticketReaders = (visibility: TicketVisibility) =>
    visibility === "public"
        ? "Everyone in the server can read this ticket, but only the support team sees your answers here"
        : "Only you and the support team can read this ticket"
/** What a request asks for next: The open question, or the answers to look over before the ticket opens. before stands above it */
export function ticketStepCard(step: {
    category: string
    questions: readonly string[]
    answers: readonly (string | null | undefined)[]
    before?: string | undefined
    server?: string | undefined
}): MemberCard {
    const { category, questions, answers, before, server } = step,
        current = questions.findIndex((_, index) => !answers[index]),
        subject = [server, `${capital(category)} ticket`].filter(Boolean).join(" · "),
        say = (text: string) => [before, text].filter(Boolean).join("\n\n")
    if (current >= 0)
        return {
            title: questions[current]!,
            description: say(
                `Reply here with your answer${current > 0 ? `, ${code("back")} to change the one before` : ""} or ${code("cancel")} to stop`,
            ),
            footer: `${subject} · Question ${current + 1} of ${questions.length}`,
        }
    return {
        title: "Ready to send",
        description: say(
            `Reply ${code("send")} to open your ticket${questions.length ? `, ${code("back")} to change the last answer` : ""} or ${code("cancel")} to stop`,
        ),
        fields: questions.map((question, index) => [question, answers[index] ?? ""] as const),
        footer: subject,
    }
}
/** Support roles that the first message of a ticket mentions at most, so it stays one readable message */
const MENTIONED_ROLES = 20
/** The first message in a ticket's channel. Only a mention in the message's own text notifies anyone, so the team's stand above the card */
export function ticketIntroduction(ticket: {
    category: string
    ticketNo: number
    /** The mention of the member who asked */
    requester: string
    /** The mention of the ticket this one grew out of */
    escalatedFrom?: string | undefined
    questions: boolean
    visibility: TicketVisibility
    /** The support roles, when a new ticket mentions them */
    teamRoleIds: readonly string[]
    prefix: string
    style: "embed" | "text"
}): PublishingContent {
    const { ticketNo, requester, escalatedFrom, prefix, style } = ticket,
        mentions = ticket.teamRoleIds
            .slice(0, MENTIONED_ROLES)
            .map((id) => `<@&${id}>`)
            .join(" ")
    const card = cardContent(
        {
            title: `${capital(ticket.category)} ticket #${ticketNo}`,
            description: [
                `${requester} needs help${escalatedFrom ? ` with ${escalatedFrom}` : ""}`,
                ...(ticket.questions && !escalatedFrom
                    ? [
                          `Support team: ${code(`${prefix}ticket intake ${ticketNo}`)} in a staff channel shows what they wrote`,
                      ]
                    : []),
            ].join("\n\n"),
            footer: `${ticket.visibility === "public" ? "Everyone in the server" : "Only the member and the support team"} can read this. A copy is kept when the ticket closes`,
        },
        style,
    )
    return { ...card, content: [mentions, card.content].filter(Boolean).join("\n") }
}
