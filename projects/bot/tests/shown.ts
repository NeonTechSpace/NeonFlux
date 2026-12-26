import type { EmbedInput } from "@neontechspace/fluxerly/effect"

/** A sent message as its reader sees it: Its text, then each embed's title, description, one "name: value" line per field and its footer */
export function shown(body: unknown): string {
    const { content, embeds } = body as { content?: string; embeds?: readonly EmbedInput[] }
    return [
        content,
        ...(embeds ?? []).flatMap((embed) => [
            embed.title,
            embed.description,
            ...(embed.fields ?? []).map((field) => `${field.name}: ${field.value}`),
            embed.footer?.text,
        ]),
    ]
        .filter(Boolean)
        .join("\n")
}
