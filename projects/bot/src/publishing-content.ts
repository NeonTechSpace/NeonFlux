import { EmbedBuilder, type Message } from "@neontechspace/fluxerly/effect"
import { Schema } from "effect"
import {
    PublishingContent,
    canonicalPublishingContent,
    type PublishingEmbed,
} from "@neonflux/contracts/publishing-base"

export function publishingMessageContent(message: Message): PublishingContent | undefined {
    const embeds = message.embeds.filter((embed) => embed.type === "rich")
    if (embeds.length > 1) return undefined
    const rich = embeds[0]
    try {
        let embed: PublishingEmbed | undefined
        if (rich) {
            const { fields, ...rest } = EmbedBuilder.from(rich).build()
            embed = fields ? { ...rest, fields: [...fields] } : rest
        }
        const content: PublishingContent = { content: message.content, ...(embed ? { embed } : {}) }
        return canonicalPublishingContent(Schema.decodeSync(PublishingContent, { onExcessProperty: "error" })(content))
    } catch {
        return undefined
    }
}
