import { AFK_MENTION_LIMIT, AFK_REASON_LIMIT } from "@neonflux/contracts/afk"
import { format, MessageType, type BotEventContext } from "@neontechspace/fluxerly/effect"
import { Clock, Effect } from "effect"
import type { AfkStore } from "./afk-store.ts"
import { remember } from "./optional-work.ts"
import { ago, replyText } from "./reply-style.ts"

/** How long a channel gets no second answer about the same away member, so talk about someone does not fill with one line */
export const AFK_REPEAT_MS = 300000
// Per server, when each channel last heard about each away member and which status that was. Going away again is news
const announced = new WeakMap<AfkStore, Map<string, { at: number; since: number }>>()

export function handleAfk(
    store: AfkStore,
    serverId: string,
    context: BotEventContext<"messageCreate">,
    publicRepliesAllowed = true,
    prefix = "!",
) {
    return Effect.gen(function* () {
        const { message } = context
        if (
            message.guildId !== serverId ||
            message.webhookId ||
            (message.type !== MessageType.Default && message.type !== MessageType.Reply)
        )
            return

        const content = message.content.trimStart()
        const command = content.startsWith(prefix) ? /^afk(?:\s+([\s\S]*))?$/i.exec(content.slice(prefix.length)) : null
        const respond = (content: string) => replyText(context, content)
        if (command) {
            if (!publicRepliesAllowed) return
            const reason = command[1]?.trim() || "Away"
            if (reason.length > AFK_REASON_LIMIT) {
                yield* respond(`Keep your away message within ${AFK_REASON_LIMIT} characters`)
                return
            }
            const saved = yield* store
                .set(message.author.id, reason)
                .pipe(Effect.match({ onFailure: () => false, onSuccess: () => true }))
            yield* respond(
                saved
                    ? "You are now AFK. Send a message to clear your status"
                    : "NeonFlux couldn't confirm your AFK status. Please try again",
            )
            return
        }

        const mentionedUserIds = [...new Set((message.mentions ?? []).map((user) => user.id))]
            .filter((id) => id !== message.author.id)
            .slice(0, AFK_MENTION_LIMIT)
        const result = yield* store.observe(message.author.id, mentionedUserIds)
        const lines: string[] = []
        if (result.cleared) lines.push("Welcome back! Your AFK status has been cleared")
        let told = announced.get(store)
        if (!told) announced.set(store, (told = new Map()))
        const now = yield* Clock.currentTimeMillis
        for (const status of publicRepliesAllowed ? result.statuses : []) {
            const key = `${message.channelId}:${status.userId}`,
                last = told.get(key)
            if (last && last.since === status.since && now - last.at < AFK_REPEAT_MS) continue
            remember(told, key, { at: now, since: status.since })
            lines.push(`${format.userMention(status.userId)} went AFK ${ago(status.since)}: ${status.reason}`)
        }
        if (lines.length && publicRepliesAllowed) yield* respond(lines.join("\n"))
    })
}
