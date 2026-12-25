import { issuePath } from "@neonflux/contracts/common"
import { PublishingContent, deliverablePublishingContent } from "@neonflux/contracts/publishing-base"
import { RESPONSE_PLACEHOLDERS, ResponseReplyInput } from "@neonflux/contracts/responses"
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
const urlRule = "Use an HTTP or HTTPS URL without credentials"
const embedRules: Record<string, string> = {
    title: `Embed title supports up to ${EmbedLimits.title} characters`,
    description: `Embed description supports up to ${EmbedLimits.description} characters`,
    url: urlRule,
    color: `Embed color must be an integer between 0 and ${EmbedLimits.colorMax}`,
    timestamp: "Use a valid calendar timestamp in ISO format with a timezone",
    fields: "An embed supports up to twenty-five fields",
}
const partRules: Record<string, string> = {
    "author.name": `Use author name text of up to ${EmbedLimits.authorName} characters, with a nonempty value`,
    "footer.text": `Use footer text of up to ${EmbedLimits.footerText} characters, with a nonempty value`,
    "image.description": `Use an image description of up to ${EmbedLimits.mediaDescription} characters, with a nonempty value`,
    "thumbnail.description": `Use a thumbnail description of up to ${EmbedLimits.mediaDescription} characters, with a nonempty value`,
}
const unsupported = "Message JSON contains unsupported or missing properties"
function messageIssue(path: ReadonlyArray<PropertyKey>, value: unknown): string {
    const [first, second, third, fourth] = path.map(String)
    if (first === undefined) return "Message JSON must use objects"
    if (first === "content") return "Message text supports up to 2000 characters"
    if (first !== "embed") return unsupported
    if (second === undefined)
        return value && typeof value === "object" && typeof (value as { embed?: unknown }).embed === "object"
            ? "Embed text exceeds six thousand characters"
            : "Message JSON must use objects"
    if (third === undefined) return embedRules[second] ?? unsupported
    if (second === "fields") {
        const field = Number(third) + 1
        return fourth === "name"
            ? `Use field ${field} name text of up to ${EmbedLimits.fieldName} characters, with a nonempty value`
            : fourth === "value"
              ? `Field ${field} value supports up to ${EmbedLimits.fieldValue} characters`
              : fourth === "inline"
                ? "Field inline must be true or false"
                : unsupported
    }
    return third === "url" || third === "iconUrl" ? urlRule : (partRules[`${second}.${third}`] ?? unsupported)
}
function replyIssue(path: ReadonlyArray<PropertyKey>): string {
    const field = path.map(String).join(".")
    if (!field) return `Use only these placeholders: ${RESPONSE_PLACEHOLDERS.map((name) => `{${name}}`).join(", ")}`
    if (field === "text") return "Add response message text of up to 2000 characters"
    if (field === "embed.title") return `Response embed title supports up to ${EmbedLimits.title} characters`
    if (field === "embed.description") return "Add a response embed description of up to 4000 characters"
    return embedRules[field.replace("embed.", "")] ?? unsupported
}
/** Checks message content with the shared publishing schema. A deliverable message also needs text or meaningful embed content */
export function validateMessage(value: unknown, deliverable = true): PublishingContent {
    const path = issuePath(PublishingContent, value)
    if (path) fail(messageIssue(path, value))
    const message = value as PublishingContent
    if (deliverable && !deliverablePublishingContent(message)) fail("Add message text or meaningful embed content")
    return message
}
export function importMessage(json: string): PublishingContent {
    let value: unknown
    try {
        value = JSON.parse(json)
    } catch {
        fail("Message JSON is invalid")
    }
    return validateMessage(value, false)
}
// The builder edits a response as message content, which maps to the reply the backend stores
function responseReply(message: PublishingContent): ResponseReply {
    const embed = message.embed
    if (!embed) return { type: "text", text: message.content }
    if (Object.keys(embed).some((key) => !["title", "description", "color"].includes(key)))
        fail("Response embeds support title, description and color only")
    if (message.content)
        fail("Choose message text or an embed for this response. Clear the message text to use an embed")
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
        ?.replace(/\{([a-z.]+)\}/g, (token, name: string) => sampleNames[name] ?? token)
        .replace(/\s+/g, " ")
    if (!text) return embed?.image || embed?.thumbnail ? "A picture" : "Empty"
    return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text
}
export function responseReplyMessage(reply: ResponseReply): PublishingContent {
    return reply.type === "text" ? { content: reply.text } : { content: "", embed: { ...reply.embed } }
}
