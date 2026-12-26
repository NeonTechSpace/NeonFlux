import { issuePath } from "@neonflux/contracts/common"
import { PublishingContent, deliverablePublishingContent } from "@neonflux/contracts/publishing-base"
import { RESPONSE_PLACEHOLDER, RESPONSE_PLACEHOLDERS, ResponseReplyInput } from "@neonflux/contracts/responses"
import type { ResponseReply } from "@neonflux/contracts/responses"
import { EmbedLimits } from "@neontechspace/fluxerly/core"
import { FormInputError } from "./settings-form"

/** A name NeonFlux fills in when it sends a message, such as the member's. sample is what a preview shows in its place */
export interface MessagePlaceholder {
    token: string
    label: string
    sample: string
    /** Names that only work in some messages are kept together under what they work in */
    group?: string
}
/** The names in the answers of custom commands and automatic replies. Member, channel and server IDs work too when typed */
export const responsePlaceholders: readonly MessagePlaceholder[] = [
    { token: "user.name", label: "Member name", sample: "Alex" },
    { token: "user.mention", label: "Mention", sample: "@Alex" },
]
/** What a member typed after a custom command */
export const argsPlaceholder: MessagePlaceholder = {
    token: "args",
    label: "Words after the command",
    sample: "everyone",
}
/** The names in a greeting */
export const greetingPlaceholders: readonly MessagePlaceholder[] = [
    { token: "user.name", label: "Member name", sample: "Alex" },
    { token: "user.mention", label: "Mention", sample: "@Alex" },
    { token: "server.name", label: "Server name", sample: "your server" },
]
/** The names in a saved message. Greetings and birthday posts fill in names of their own */
export const templatePlaceholders: readonly MessagePlaceholder[] = [
    ...greetingPlaceholders.map((item) => ({ ...item, group: "In greetings" })),
    { token: "user", label: "Member name", sample: "Alex", group: "In birthdays and anniversaries" },
    { token: "server", label: "Server name", sample: "your server", group: "In birthdays and anniversaries" },
    { token: "years", label: "Years", sample: "2", group: "In birthdays and anniversaries" },
]

// The form adapter for message content. The shared publishing and response schemas decide what is valid, as the backend does,
// and these lines only name the field to fix in the form's words
function fail(message: string): never {
    throw new FormInputError(message)
}
const urlRule = "Links start with https:// or http://"
const embedRules: Record<string, string> = {
    title: `The embed's title has room for ${EmbedLimits.title} characters`,
    description: `The embed's text has room for ${EmbedLimits.description} characters`,
    url: urlRule,
    color: `The embed's color is a number from 0 to ${EmbedLimits.colorMax}`,
    timestamp: "The embed's date needs the ISO form with a time zone",
    fields: `An embed has room for ${EmbedLimits.fields} fields`,
}
const partRules: Record<string, string> = {
    "author.name": `The author needs a name of up to ${EmbedLimits.authorName} characters`,
    "footer.text": `The footer needs a text of up to ${EmbedLimits.footerText} characters`,
    "image.description": `What the picture shows needs 1 to ${EmbedLimits.mediaDescription} characters`,
    "thumbnail.description": `What the small picture shows needs 1 to ${EmbedLimits.mediaDescription} characters`,
}
const unsupported = "This JSON holds something a message cannot have, or misses something it needs"
function messageIssue(path: ReadonlyArray<PropertyKey>, value: unknown): string {
    const [first, second, third, fourth] = path.map(String)
    if (first === undefined) return "This JSON is no message"
    if (first === "content") return "A message has room for 2000 characters"
    if (first !== "embed") return unsupported
    if (second === undefined)
        return value && typeof value === "object" && typeof (value as { embed?: unknown }).embed === "object"
            ? "All texts of the embed together have room for 6000 characters"
            : "This JSON is no message"
    if (third === undefined) return embedRules[second] ?? unsupported
    if (second === "fields") {
        const field = Number(third) + 1
        return fourth === "name"
            ? `Field ${field} needs a name of up to ${EmbedLimits.fieldName} characters`
            : fourth === "value"
              ? `The text of field ${field} has room for ${EmbedLimits.fieldValue} characters`
              : fourth === "inline"
                ? "inline of a field is true or false"
                : unsupported
    }
    return third === "url" || third === "iconUrl" ? urlRule : (partRules[`${second}.${third}`] ?? unsupported)
}
function replyIssue(path: ReadonlyArray<PropertyKey>): string {
    const field = path.map(String).join(".")
    if (!field)
        return `NeonFlux fills in only these names: ${RESPONSE_PLACEHOLDERS.map((name) => `{${name}}`).join(", ")}`
    if (field === "text") return "Write an answer of up to 2000 characters"
    if (field === "embed.title") return `The embed's title has room for ${EmbedLimits.title} characters`
    if (field === "embed.description") return "Write an embed text of up to 4000 characters"
    return embedRules[field.replace("embed.", "")] ?? unsupported
}
/** A field that was added but not written in yet is left out, like every other unused part of an embed */
function withoutEmptyFields(value: unknown): unknown {
    const embed = (value as PublishingContent | null | undefined)?.embed
    if (!Array.isArray(embed?.fields)) return value
    const fields = embed.fields.filter((field) => field?.name !== "" || field.value !== "")
    if (fields.length === embed.fields.length) return value
    const { fields: _fields, ...rest } = embed
    return { ...(value as PublishingContent), embed: fields.length ? { ...rest, fields } : rest }
}
/** Checks message content with the shared publishing schema. A deliverable message also needs text or meaningful embed content */
export function validateMessage(draft: unknown, deliverable = true): PublishingContent {
    const value = withoutEmptyFields(draft)
    const path = issuePath(PublishingContent, value)
    if (path) fail(messageIssue(path, value))
    const message = value as PublishingContent
    if (deliverable && !deliverablePublishingContent(message)) fail("Write a text first")
    return message
}
export function importMessage(json: string): PublishingContent {
    let value: unknown
    try {
        value = JSON.parse(json)
    } catch {
        fail("This is no valid JSON")
    }
    return validateMessage(value, false)
}
// The builder edits a response as message content, which maps to the reply the backend stores
function responseReply(message: PublishingContent): ResponseReply {
    const embed = message.embed
    if (!embed) return { type: "text", text: message.content }
    if (Object.keys(embed).some((key) => !["title", "description", "color"].includes(key)))
        fail("The embed of an answer has only a title, a text and a color")
    if (message.content) fail("An answer is a text or an embed. Empty the text to use the embed")
    return {
        type: "embed",
        embed: {
            title: embed.title ?? "",
            description: embed.description ?? "",
            ...(embed.color !== undefined ? { color: embed.color } : {}),
        },
    }
}
/** Checks response content. A deliverable response also passes the shared reply schema, including its placeholders */
export function validateResponseMessage(value: unknown, deliverable = true): PublishingContent {
    const message = validateMessage(value, false),
        reply = responseReply(message)
    const path = deliverable ? issuePath(ResponseReplyInput, reply) : undefined
    if (path) fail(replyIssue(path))
    return message
}
export function responseMessage(json: string): ResponseReply {
    return responseReply(validateResponseMessage(importMessage(json)))
}
const sampleNames: Readonly<Record<string, string>> = Object.fromEntries(
    [...responsePlaceholders, argsPlaceholder, ...templatePlaceholders].map((item) => [item.token, item.sample]),
)
/** The first words of a message, for a list, without formatting marks and with its names filled in like in its preview */
export function excerpt({ content, embed }: PublishingContent, max = 90): string {
    const text = [content, embed?.title, embed?.description, embed?.fields?.[0]?.name, embed?.footer?.text]
        .map((part) => part?.replace(/[*_~`|]{1,3}|^#{1,3} |^> /gm, "").trim())
        .find(Boolean)
        ?.replace(RESPONSE_PLACEHOLDER, (token, name: string) => sampleNames[name] ?? token)
        .replace(/\s+/g, " ")
    if (!text) return embed?.image || embed?.thumbnail ? "A picture" : "Empty"
    return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text
}
export function responseReplyMessage(reply: ResponseReply): PublishingContent {
    return reply.type === "text" ? { content: reply.text } : { content: "", embed: { ...reply.embed } }
}
