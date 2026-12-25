import type { YieldingCommand } from "@neonflux/contracts/responses"
import { Effect } from "effect"
import type { BotStores } from "../src/bot.ts"

/**
 * A server whose custom commands answer any name, while the settings read names only those that took a built-in command's place. Each
 * answers with its own name
 */
export function ownCommands(ownWords: readonly YieldingCommand[]) {
    let reads = 0
    const stores: BotStores = {
        general: {
            get: () =>
                Effect.sync(() => {
                    reads++
                    return { prefix: "!", replyStyle: "embed" as const, revision: 1, ownWords: [...ownWords] }
                }),
            set: () => Effect.die("The prefix is never set here"),
        } as never,
        responses: {
            manage: () => Effect.die("No custom command is managed here"),
            evaluate: (input) => {
                const name = /^!([a-z]+)/.exec(input.content ?? "")?.[1]
                return Effect.succeed(
                    name
                        ? {
                              send: true as const,
                              messageId: input.messageId,
                              reply: { type: "text" as const, text: `Our own ${name}` },
                          }
                        : { send: false as const },
                ) as never
            },
        },
    }
    return { stores, reads: () => reads }
}
