import { format, type Client, type EmbedInput, type ReplyInput } from "@neontechspace/fluxerly/effect"
import { isId } from "@neonflux/contracts/common"
import type { ServiceScope } from "@neonflux/contracts/service"
import { Effect } from "effect"

/** Single mode names its one server. Multi mode serves the servers the bot joins, registered through the backend */
export type DeploymentScope = ServiceScope
export const validServerId = isId

/** Remove only the reserved prefix, leaving the original quoted command body intact. The predicate names the servers this process serves now */
export function selectServerCommand(
    content: string,
    scope: DeploymentScope,
    active: (serverId: string) => boolean,
    guildId?: string,
) {
    const invocation = /^(\s*!([a-z0-9][a-z0-9_-]*))(?=\s|$)/i.exec(content)
    if (!invocation) return guildId && active(guildId) ? { serverId: guildId, content } : undefined
    // Only multi-server DMs select a server with --server. Guild channels and single mode keep user text as typed
    if (guildId !== undefined || scope.mode !== "multi") {
        const selected = guildId ?? (scope.mode === "single" ? scope.serverIds[0] : undefined)
        return validServerId(selected) && active(selected) ? { serverId: selected, content } : undefined
    }
    const tail = content.slice(invocation[0].length)
    const selector = /^\s+--server\s+([^\s]+)(?=\s|$)/.exec(tail)
    const remainder = selector ? tail.slice(selector[0].length) : tail
    // This reserved option cannot occur later or be repeated. Quoted user text is preserved.
    if (hasReservedSelector(remainder) || (/^\s+--server(?:\s|$)/.test(tail) && !selector))
        return { error: "Use --server <server ID> once, right after the command name" }
    const selected = selector?.[1]
    if (!validServerId(selected) || !active(selected))
        return { error: "Name a server NeonFlux serves right after the command with --server <server ID>" }
    return { serverId: selected, content: selector ? invocation[0] + remainder : content }
}

function hasReservedSelector(source: string) {
    let quote = "",
        token = "",
        quoted = false,
        escaped = false
    for (const character of source + " ") {
        if (escaped) {
            token += character
            escaped = false
            continue
        }
        if (character === "\\") {
            escaped = true
            quoted = true
            continue
        }
        if (quote) {
            if (character === quote) quote = ""
            else token += character
            continue
        }
        if (character === '"' || character === "'") {
            quote = character
            quoted = true
            continue
        }
        if (/\s/.test(character)) {
            if (!quoted && token === "--server") return true
            token = ""
            quoted = false
        } else token += character
    }
    return false
}

/** The server a private reply is about, by its name when the bot has the server cached */
export const serverLabel = (client: Client, serverId: string) =>
    client.guilds.get(serverId).pipe(Effect.map((guild) => guild?.name || `Server ${serverId}`))
// Label private replies with their server without rewriting echoed user text. Text starts with the server's name and an
// embed names it in its footer. Usage text that needs the selector names --server itself
export const serverText = (text: string, label: string) => `**${label}**: ${text}`
export function serverReply(body: ReplyInput, label: string): ReplyInput {
    const embeds = body.embeds as readonly EmbedInput[] | undefined,
        last = embeds?.at(-1)
    return {
        ...body,
        ...(body.content ? { content: serverText(body.content, label) } : {}),
        ...(embeds && last
            ? {
                  embeds: [
                      ...embeds.slice(0, -1),
                      { ...last, footer: { text: last.footer ? `${last.footer.text} · ${label}` : label } },
                  ],
              }
            : {}),
    }
}

/** Fluxer shows a role mention outside its server as an unknown role, so a private message says the role's name instead */
export function namedRoles(client: Client, serverId: string, body: ReplyInput) {
    const mention = /<@&(\d+)>/g,
        { content, embeds } = body
    if (!JSON.stringify([content, embeds])?.match(mention)) return Effect.succeed(body)
    return client.roles.getAllOrFetch(serverId, { timeoutMs: 5000 }).pipe(
        Effect.catch(() => Effect.succeed([])),
        Effect.map((roles): ReplyInput => {
            const names = new Map(roles.map((role) => [role.id, role.name])),
                named = <T>(value: T): T =>
                    (typeof value === "string"
                        ? value.replace(mention, (_, id: string) =>
                              names.has(id) ? `**${format.escapeMarkdown(names.get(id)!)}**` : "a deleted role",
                          )
                        : Array.isArray(value)
                          ? value.map(named)
                          : value?.constructor === Object
                            ? Object.fromEntries(Object.entries(value).map(([key, part]) => [key, named(part)]))
                            : value) as T
            return {
                ...body,
                ...(content ? { content: named(content) } : {}),
                ...(embeds ? { embeds: named(embeds) } : {}),
            }
        }),
    )
}

// Follow-up commands the bot writes into a multi-server DM reply carry the selector a DM requires. A reply in the server's own
// channels needs none, since the channel names the server. Apply only to bot-authored text, never to echoed user content
export function serverOption(config: { serverId: string; scope?: DeploymentScope }) {
    return config.scope?.mode === "multi" ? ` --server ${config.serverId}` : ""
}
export function serverCommands(text: string, config: { serverId: string; scope?: DeploymentScope }) {
    const option = serverOption(config)
    return option
        ? text.replace(/(^|\s)(![a-z0-9][a-z0-9_-]*)(?![a-z0-9_-])(?!\s+--server(?:\s|$))/gi, `$1$2${option}`)
        : text
}
/** Mixed help pages include both server commands and forms that can only be sent in a DM */
export function scopePrivateHelp(text: string, config: { serverId: string; scope?: DeploymentScope }) {
    return text
        .split("\n")
        .map((line) => (/\bin a DM\b/.test(line) ? serverCommands(line, config) : line))
        .join("\n")
}
