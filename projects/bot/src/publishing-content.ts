import { EmbedBuilder, type Message } from "@neontechspace/fluxerly/effect"
import { Schema } from "effect"
import { PublishingContent, canonicalPublishingContent } from "@neonflux/contracts/publishing-base"

// The builder accepts decimal strings for sending. Validate readback against the numeric stored format.
const decodePublishedContent = Schema.decodeUnknownSync(PublishingContent, { onExcessProperty: "error" })

export function publishingMessageContent(message: Message): PublishingContent | undefined {
    const embeds = message.embeds.filter((embed) => embed.type === "rich")
    if (embeds.length > 1) return undefined
    const rich = embeds[0]
    try {
        const content = decodePublishedContent({
            content: message.content,
            ...(rich ? { embed: EmbedBuilder.from(rich).build() } : {}),
        })
        return canonicalPublishingContent(content)
    } catch {
        return undefined
    }
}
