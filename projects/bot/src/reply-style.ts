import {
    AllowedMentions,
    EmbedLimits,
    errors,
    format,
    MessageLimits,
    text,
    TimestampStyles,
    type BotEventContext,
    type Client,
    type EmbedFieldInput,
    type EmbedInput,
} from "@neontechspace/fluxerly/effect"
import { Effect } from "effect"
import { CARD_COLOR } from "@neonflux/contracts/member-notices"
import { serverReplyStyle, withPrefix, type ReplyStyle } from "./general-settings.ts"
import { namedRoles, serverLabel, serverReply, type DeploymentScope } from "./server-scope.ts"

/**
 * One status, detail or list reply, built once and rendered in the server's reply style.
 * Fields are label and value pairs. A note closes the description and may hold commands, mentions and times. Titles and the
 * footer hold plain words only, because embeds show markdown, mentions and timestamps there as raw text. Short confirmations
 * and errors are plain lines instead, sent with replyText
 */
export type Card = {
    readonly title: string
    readonly description?: string
    readonly fields?: readonly (readonly [label: string, value: string])[]
    readonly note?: string
    readonly footer?: string
}
export type RenderedReply = { readonly content: string } | { readonly embeds: readonly [EmbedInput] }

/** The dashboard's accent colour */
export const ACCENT = CARD_COLOR
/** Notifies the members and roles a text mentions, and never everyone. The text must hold only mentions that staff wrote or NeonFlux put there */
export const mentionedIn = (text: string) => ({
    users: [...new Set([...text.matchAll(/<@!?(\d{1,20})>/g)].map((match) => match[1]!))],
    roles: [...new Set([...text.matchAll(/<@&(\d{1,20})>/g)].map((match) => match[1]!))],
    everyone: false,
})
/** Explicit zero-ping allowedMentions payload accepted by Fluxerly (Fluxerly rejects { parse: [] }) */
export const NO_MENTIONS = AllowedMentions.none
// Fluxerly checks each embed part against these lengths and 25 fields. All embeds of one message may hold 6000 characters together and its
// text up to MessageLimits.content. Both keep room for the server name a private reply adds, and footers stay at 1024 so a title, a full
// description piece and the footer always fit one embed
const LIMIT = {
    title: EmbedLimits.title,
    description: EmbedLimits.description,
    fields: EmbedLimits.fields,
    label: EmbedLimits.fieldName,
    value: EmbedLimits.fieldValue,
    footer: 1024,
    embed: EmbedLimits.totalCharacters - 200,
    content: Math.min(1900, MessageLimits.content),
} as const

/**
 * Cut text to a limit, ending with an ellipsis unless suffix says otherwise, and never splitting an emoji such as a flag or
 * skin tone. The SDK turns a lone surrogate into U+FFFD
 */
export const clip = (value: string, max: number, suffix?: string) =>
    text.truncate(value, { maxLength: max, ...(suffix === undefined ? {} : { suffix }) })
// An embed field holds 1024 characters, so a longer value continues in further fields. Message text has no such limit and splits as a whole
const normal = (card: Card, embedded: boolean) => ({
    title: clip(card.title, LIMIT.title),
    description: [card.description, card.note].filter(Boolean).join("\n") || undefined,
    fields: (card.fields ?? []).flatMap(([label, value]): EmbedFieldInput[] => {
        const name = clip(label, LIMIT.label),
            whole = value.toWellFormed()
        if (!embedded || whole.length <= LIMIT.value) return [{ name, value: whole }]
        return text
            .split(whole, { maxLength: LIMIT.value })
            .map((piece, index) => ({ name: index ? clip(`${label} (continued)`, LIMIT.label) : name, value: piece }))
    }),
    footer: card.footer ? clip(card.footer, LIMIT.footer) : undefined,
})

/**
 * Render a card as embeds, one per message. The title opens the first and the footer closes the last. A long description
 * splits at line breaks and fields continue in further embeds when one would pass 25 fields or 6000 characters
 */
export function renderEmbeds(card: Card): RenderedReply[] {
    const { title, description, fields, footer } = normal(card, true),
        room = LIMIT.embed - (footer?.length ?? 0)
    const embeds: { title?: string; description?: string; fields: EmbedFieldInput[] }[] = [{ title, fields: [] }]
    let size = title.length
    const fit = (length: number, field: boolean) => {
        const last = embeds.at(-1)!
        if (
            size + length > room ||
            (field ? last.fields.length === LIMIT.fields : last.description !== undefined || last.fields.length > 0)
        ) {
            embeds.push({ fields: [] })
            size = 0
        }
        size += length
        return embeds.at(-1)!
    }
    for (const piece of description ? text.split(description, { maxLength: LIMIT.description }) : [])
        fit(piece.length, false).description = piece
    for (const field of fields) fit(field.name.length + field.value.length, true).fields.push(field)
    return embeds.map((embed, index) => ({
        embeds: [
            {
                color: ACCENT,
                ...(embed.title ? { title: embed.title } : {}),
                ...(embed.description ? { description: embed.description } : {}),
                ...(embed.fields.length ? { fields: embed.fields } : {}),
                ...(footer && index === embeds.length - 1 ? { footer: { text: footer } } : {}),
            },
        ],
    }))
}

/** Render a card as message text: A bold title, the description and its note, one bold label line per field and the footer, split to fit message text limits */
export function renderText(card: Card): RenderedReply[] {
    const { title, description, fields, footer } = normal(card, false)
    const lines = [
        `**${title}**`,
        ...(description ? [description] : []),
        ...fields.map((field) => `**${field.name}:** ${field.value}`),
        ...(footer ? [footer] : []),
    ]
    return text.split(lines.join("\n"), { maxLength: LIMIT.content }).map((content) => ({ content }))
}

export const renderCard = (card: Card, style: ReplyStyle) => (style === "text" ? renderText(card) : renderEmbeds(card))

type Replier = Pick<BotEventContext<"messageCreate">, "reply">
// A command that worked always gets its answer, as text where NeonFlux may not post embeds
const answerCard = (context: Replier, serverId: string, card: Card) =>
    inPostableStyle(serverReplyStyle(serverId), (style) =>
        Effect.forEach(renderCard(card, style), (body) => context.reply(body)),
    )
/** Reply with a card in the server's chosen style, never notifying anyone */
export const replyCard = (context: Replier, serverId: string, card: Card) =>
    Effect.asVoid(answerCard(context, serverId, card))
/** The same, returning the IDs of the messages it sent */
export const replyCardIds = (context: Replier, serverId: string, card: Card) =>
    Effect.map(answerCard(context, serverId, card), (sent) => sent.map((message) => message.id))
/** Reply with plain text, split to fit message text limits, never notifying anyone */
export const replyText = (context: Replier, content: string) =>
    Effect.forEach(text.split(content, { maxLength: LIMIT.content }), (piece) => context.reply({ content: piece }), {
        discard: true,
    })
/** The same, returning the IDs of the messages it sent */
export const replyTextIds = (context: Replier, content: string) =>
    Effect.forEach(text.split(content, { maxLength: LIMIT.content }), (piece) =>
        Effect.map(context.reply({ content: piece }), (sent) => sent.id),
    )

/** A past moment, shown relative to each reader's clock, such as 2 minutes ago */
export const ago = (ms: number) => format.timestamp(new Date(ms), TimestampStyles.RelativeTime)
/** A scheduled moment, shown as date and time in each reader's timezone */
export const at = (ms: number) => format.timestamp(new Date(ms), TimestampStyles.ShortDateTime)
/** Command text staff copy, shown as inline code */
export const code = (value: string) => format.inlineCode(value)
/** Command text that may hold backticks or line breaks, in a code block whose fence is longer than any run of backticks inside */
export const codeBlock = (value: string, language?: string) => format.codeBlock(value, language)
export const onOff = (value: boolean) => (value ? "On" : "Off")
/** A count that names its limit only once at least 80% of it is used, such as 3 or 45 of 50 */
export const usage = (count: number, limit: number) => (count >= limit * 0.8 ? `${count} of ${limit}` : String(count))
/** Free text on one line, cut to about max characters, such as a note or reason inside a list */
export const snippet = (value: string, max: number) => clip(value.replace(/\s+/g, " ").trim(), max)
/** The reply when a feature's storage was never set up for this bot, naming the feature as !setup does, such as Custom commands */
export function notSetUp(feature: string) {
    return `${feature} isn't available on this NeonFlux yet. The bot operator needs to finish setting it up`
}
const units = [
    ["week", 604800],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
    ["second", 1],
] as const
/** A duration in its largest whole unit, such as 10 minutes or 1 day */
export function duration(seconds: number) {
    const [unit, size] = units.find(([, size]) => seconds % size === 0)!
    return `${seconds / size} ${unit}${seconds === size ? "" : "s"}`
}

/**
 * A command's help as a card. Each form shows as code with what it does, and closing lines without a form, such as the hint to the other
 * forms, stand on their own below them. more titles the page of those other forms
 */
export function commandHelp(prefix: string, command: string, help: string, more = false): Card {
    const lines = withPrefix(help, prefix).split("\n"),
        isForm = (line: string) => (line.startsWith("!") || line.startsWith(prefix)) && line.includes(": ")
    const forms = lines.findLastIndex(isForm) + 1 || lines.length,
        closing = lines.slice(forms)
    return {
        title: `${more ? "More " : ""}${prefix}${command} commands`,
        description: lines
            .slice(0, forms)
            .map((line) => {
                const end = line.indexOf(": ")
                return isForm(line) ? `${code(line.slice(0, end))}${line.slice(end)}` : line
            })
            .join("\n"),
        ...(closing.length ? { note: `\n${closing.join("\n")}` } : {}),
    }
}

/** A rendered card as an edit, which also clears what the message held in the other style */
export const wholeBody = (body: RenderedReply) => ({ content: "", embeds: [] as readonly EmbedInput[], ...body })
/** Runs a post or an edit of a card. In a channel where NeonFlux may not post embeds, it goes out as text instead */
export const inPostableStyle = <A, E, R>(style: ReplyStyle, write: (style: ReplyStyle) => Effect.Effect<A, E, R>) =>
    write(style).pipe(
        Effect.catchIf(
            (error) => style !== "text" && errors.apiCode(error) === "missingPermissions",
            () => write("text"),
        ),
    )
/**
 * Post a card in a server channel, in the server's style. It notifies nobody but a member it calls, whose mention stands in the message
 * text, since Fluxer notifies nobody for a mention inside an embed
 */
export const postCard = (client: Client, serverId: string, channelId: string, card: Card, callId?: string) =>
    inPostableStyle(serverReplyStyle(serverId), (style) => {
        const body = renderCard(card, style)[0]!,
            call = callId ? format.userMention(callId) : undefined
        return client.messages.send(
            channelId,
            {
                ...body,
                ...(call ? { content: "content" in body ? `${call}\n${body.content}` : call } : {}),
                allowedMentions: callId
                    ? { users: [callId], roles: [], everyone: false, repliedUser: false }
                    : NO_MENTIONS,
            },
            { timeoutMs: 5000 },
        )
    })

/** Send a member a card by DM, in the server's style and under the server's name. It notifies nobody it names */
export const sendMemberCard = (client: Client, serverId: string, userId: string, card: Card) =>
    Effect.gen(function* () {
        const label = yield* serverLabel(client, serverId)
        for (const body of renderCard(card, serverReplyStyle(serverId)))
            yield* client.directMessages.send(
                userId,
                {
                    ...(yield* namedRoles(client, serverId, serverReply(body, label))),
                    allowedMentions: NO_MENTIONS,
                },
                { timeoutMs: 5000 },
            )
    })

/** Send a card to an opened DM in the server's style, with the names of roles. In multi mode it names its server */
export const sendCard = (
    client: Client,
    channelId: string,
    config: { readonly serverId: string; readonly scope?: DeploymentScope },
    card: Card,
) =>
    Effect.gen(function* () {
        const label = config.scope?.mode === "multi" ? yield* serverLabel(client, config.serverId) : undefined
        for (const body of renderCard(card, serverReplyStyle(config.serverId)))
            yield* client.messages.send(
                channelId,
                { ...(yield* namedRoles(client, config.serverId, label ? serverReply(body, label) : body)) },
                { timeoutMs: 5000 },
            )
    })
