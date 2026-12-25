import { format, type Client } from "@neontechspace/fluxerly/effect"
import { contained } from "./contained.ts"
import { NO_MENTIONS } from "./reply-style.ts"

/** Posts that a member reached a level, notifying nobody. A message that cannot be sent is only logged */
export const announceLevel = (client: Client, channelId: string, userId: string, level: number) =>
    contained(
        client.messages.send(
            channelId,
            { content: `${format.userMention(userId)} reached level ${level}`, allowedMentions: NO_MENTIONS },
            { timeoutMs: 5000 },
        ),
        "A level-up message could not be sent",
    )
