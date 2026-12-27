import type { StickyMessage, StickyProblem } from "@neonflux/contracts/sticky"
import { errors, format, ignoreNotFound, type Client } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Context, Effect, Scope, Semaphore } from "effect"
import { contained, createLastingRead, forkContained, warnFailure } from "./contained.ts"
import { replyPrefix } from "./general-settings.ts"
import { postServerNote } from "./install-note.ts"
import { code } from "./reply-style.ts"
import type { StickyStore } from "./sticky-store.ts"
import { readAuthenticatedBotId } from "./safety-permissions.ts"

/** What became of a repost. Paused means that the bill guard holds sticky messages back for now */
type StickyRepost = "posted" | "paused" | StickyProblem
const loadRetryMs = 60000
/** How many of a channel's newest messages one sweep for unconfirmed sticky copies reads */
const sweepMessages = 50
/** How many copies per channel that could not be deleted are kept for another try. The oldest are given up first */
const keptCopies = 10

export type StickyRuntime = ReturnType<typeof createStickyRuntime>
/** Each running server's sticky runtime, so dashboard changes applied by the bot reach it */
export const stickyRuntimes = new Map<string, StickyRuntime>()
/** Moves a channel's sticky message below what NeonFlux just posted there. Its own messages reach no handler that could notice them */
export const belowPost = (serverId: string, channelId: string) =>
    Effect.suspend(() => stickyRuntimes.get(serverId)?.posted(channelId) ?? Effect.void)

/**
 * Sticky messages for one server. The list is read once at startup and kept in memory, and the bot's own chat and
 * dashboard changes update it, so ordinary messages cost no backend call. A message in a sticky channel reposts
 * the sticky at once when its interval has passed since the last repost, and otherwise once when it ends. Reposts of
 * one channel run one at a time, and the backend keeps exactly one of two racing copies. Only copies this bot posted are deleted
 */
export function createStickyRuntime(store: StickyStore, serverId: string, allowed: Effect.Effect<boolean>) {
    const stickies = new Map<string, StickyMessage>(),
        locks = new Map<string, Semaphore.Semaphore>()
    // A channel's pending repost timer. A save or dashboard change posts at once and drops it, so it never posts early
    const lastPostAt = new Map<string, number>(),
        scheduled = new Map<string, { readonly own: boolean }>()
    let loaded = false,
        lastLoadAt = Number.NEGATIVE_INFINITY
    let client: Client | undefined, scope: Scope.Scope | undefined, services: Context.Context<never> | undefined

    const fork = <E, R>(effect: Effect.Effect<void, E, R>, warning: string) =>
        forkContained(effect, warning, scope, services)
    const lock = (channelId: string) => {
        let found = locks.get(channelId)
        if (!found) {
            found = Semaphore.makeUnsafe(1)
            locks.set(channelId, found)
        }
        return found
    }
    // A copy that could not be deleted is kept and tried again before the channel's next repost or removal, until it is
    // deleted or Fluxer says it is gone
    const kept = new Map<string, Set<string>>()
    // A message that is already gone counts as deleted
    const deleteCopy = (channelId: string, messageId: string) =>
        client!.messages.delete({ channelId, id: messageId }, { timeoutMs: 5000 }).pipe(
            ignoreNotFound(),
            Effect.andThen(
                Effect.sync(() => {
                    kept.get(channelId)?.delete(messageId)
                    if (!kept.get(channelId)?.size) kept.delete(channelId)
                }),
            ),
            Effect.catchCause((cause) =>
                Cause.hasInterrupts(cause)
                    ? Effect.failCause(cause)
                    : warnFailure("A previous sticky copy could not be deleted", cause).pipe(
                          Effect.andThen(
                              Effect.sync(() => {
                                  const copies = (kept.get(channelId) ?? new Set<string>()).add(messageId)
                                  if (copies.size > keptCopies) copies.delete(copies.values().next().value!)
                                  kept.set(channelId, copies)
                              }),
                          ),
                      ),
            ),
        )
    const retryKept = (channelId: string) =>
        Effect.forEach([...(kept.get(channelId) ?? [])], (messageId) => deleteCopy(channelId, messageId), {
            discard: true,
        })

    // A send or record that failed may still have left a copy in the channel whose ID NeonFlux never learned, so its text is
    // kept until a sweep reads the channel's newest messages and deletes the bot's own messages with exactly that text
    const unsettled = new Map<string, Set<string>>()
    const unsure = (channelId: string, content: string) =>
        Effect.sync(() => {
            // Fluxer trims a message's text
            unsettled.set(channelId, (unsettled.get(channelId) ?? new Set<string>()).add(content.trim()))
        })
    const sweep = (channelId: string) =>
        Effect.gen(function* () {
            const texts = unsettled.get(channelId)
            if (!texts) return new Set<string>()
            const botId = yield* readAuthenticatedBotId(client!)
            const history = yield* client!.messages.fetchHistory(
                channelId,
                { limit: sweepMessages },
                { timeoutMs: 5000 },
            )
            unsettled.delete(channelId)
            const copies = history
                .filter((message) => message.author.id === botId && texts.has(message.content))
                .map((message) => message.id)
            for (const id of copies) yield* deleteCopy(channelId, id)
            return new Set(copies)
        }).pipe(
            Effect.catchCause((cause) =>
                Cause.hasInterrupts(cause)
                    ? Effect.failCause(cause)
                    : warnFailure(
                          "Unconfirmed sticky copies could not be checked. They are checked again before the next repost",
                          cause,
                      ).pipe(Effect.as(new Set<string>())),
            ),
        )
    // Deletes a sticky's last recorded copy and any unconfirmed or kept ones. Afterwards a channel without a sticky
    // keeps no lock or repost time. Answers whether a copy could still not be deleted
    const retire = (channelId: string, messageId: string | null) =>
        lock(channelId)
            .withPermit(
                Effect.gen(function* () {
                    const swept = yield* sweep(channelId)
                    yield* retryKept(channelId)
                    if (messageId && !swept.has(messageId)) yield* deleteCopy(channelId, messageId)
                }),
            )
            .pipe(
                Effect.ensuring(
                    Effect.sync(() => {
                        if (!stickies.has(channelId)) {
                            locks.delete(channelId)
                            lastPostAt.delete(channelId)
                        }
                    }),
                ),
                Effect.andThen(Effect.sync(() => kept.has(channelId))),
            )

    const load = Effect.gen(function* () {
        lastLoadAt = yield* Clock.currentTimeMillis
        const list = yield* store.list({ serverId })
        stickies.clear()
        for (const sticky of list.stickies) stickies.set(sticky.channelId, sticky)
        loaded = true
    })

    const lastingRead = createLastingRead()

    /** What Fluxer refused for a reason that stays until staff change something. It gives a hidden channel the answer of a deleted one */
    const lastingProblem = (error: unknown): StickyProblem | undefined =>
        errors.isNotFound(error) ? "channel" : errors.status(error) === 403 ? "permission" : undefined
    // Another try would be refused the same way, so the sticky stops until it is saved again, and staff are told once
    const stop = (sticky: StickyMessage, problem: StickyProblem) =>
        Effect.gen(function* () {
            const { channelId, revision, messageId } = sticky
            const result = yield* store.posted({ serverId, channelId, revision, previousMessageId: messageId, problem })
            if (!result.accepted || !stickies.has(channelId)) return
            stickies.set(channelId, result.sticky)
            const where = format.channelMention(channelId)
            const prefix = replyPrefix(serverId, serverId)
            yield* postServerNote(client!, serverId, {
                title: "A sticky message stopped",
                ...(problem === "channel"
                    ? {
                          description: `Its channel ${where} (${channelId}) is gone, or NeonFlux may not see it`,
                          note: `Remove it with ${code(`${prefix}sticky remove ${channelId}`)}`,
                      }
                    : {
                          description: `NeonFlux cannot post in ${where}. It needs View channel and Send messages there`,
                          note: `Then start it again with ${code(`${prefix}sticky interval`)} ${where} ${code(String(sticky.intervalSeconds))}`,
                      }),
            })
        }).pipe(Effect.ignore)
    // Whether the sticky already is the channel's newest message with its current text, as when the message that came after it was deleted or
    // the same text was saved again. A read that fails leaves the repost to say what is wrong
    const stillLast = ({ channelId, messageId, content }: StickyMessage) =>
        messageId
            ? client!.messages.fetchHistory(channelId, { limit: 1 }, { timeoutMs: 5000 }).pipe(
                  // Fluxer trims a message's text
                  Effect.map(([newest]) => newest?.id === messageId && newest.content === content.trim()),
                  Effect.catch(() => Effect.succeed(false)),
              )
            : Effect.succeed(false)
    // Removes unconfirmed copies, posts a fresh copy, records it and then deletes the copy before it. Answers what became of the post
    const repost = (channelId: string): Effect.Effect<StickyRepost, unknown> =>
        lock(channelId).withPermit(
            Effect.gen(function* () {
                const sticky = stickies.get(channelId)
                if (!sticky || !client || sticky.problem) return "posted" as const
                if (!(yield* allowed)) return "paused" as const
                if (!unsettled.has(channelId) && !kept.has(channelId) && (yield* stillLast(sticky)))
                    return "posted" as const
                lastPostAt.set(channelId, yield* Clock.currentTimeMillis)
                const swept = yield* sweep(channelId)
                yield* retryKept(channelId)
                const sending = yield* Effect.result(
                    client.messages.send(channelId, { content: sticky.content }, { timeoutMs: 5000 }),
                )
                if (sending._tag === "Failure") {
                    const problem = lastingProblem(sending.failure)
                    if (!problem) {
                        yield* unsure(channelId, sticky.content)
                        return yield* Effect.fail(sending.failure)
                    }
                    yield* stop(sticky, problem)
                    return problem
                }
                const sent = sending.success
                // An unknown record may have kept the new copy, so the copy before it stays unconfirmed too
                const recorded = yield* store
                    .posted({
                        serverId,
                        channelId,
                        revision: sticky.revision,
                        previousMessageId: sticky.messageId,
                        messageId: sent.id,
                    })
                    .pipe(
                        Effect.tapError(() =>
                            unsure(channelId, sticky.content).pipe(Effect.andThen(deleteCopy(channelId, sent.id))),
                        ),
                    )
                if (!recorded.accepted) {
                    // Another repost or a change came first, so this copy goes and the recorded state is kept
                    yield* deleteCopy(channelId, sent.id)
                    if (recorded.sticky && stickies.has(channelId)) stickies.set(channelId, recorded.sticky)
                    else stickies.delete(channelId)
                    return "posted" as const
                }
                if (stickies.has(channelId)) stickies.set(channelId, recorded.sticky)
                if (sticky.messageId && !swept.has(sticky.messageId)) yield* deleteCopy(channelId, sticky.messageId)
                return "posted" as const
            }),
        )

    const later = (channelId: string, own: boolean) =>
        Effect.gen(function* () {
            if (!loaded && (yield* Clock.currentTimeMillis) - lastLoadAt >= loadRetryMs)
                yield* fork(load, "Sticky messages could not be loaded. They pause until the backend answers")
            const sticky = stickies.get(channelId),
                waiting = scheduled.get(channelId)
            // A member's message never waits for what NeonFlux posted before it
            if (!sticky || sticky.problem || (waiting && (own || !waiting.own))) return
            const timer = { own },
                now = yield* Clock.currentTimeMillis,
                from = own ? now : (lastPostAt.get(channelId) ?? Number.NEGATIVE_INFINITY)
            scheduled.set(channelId, timer)
            yield* fork(
                Effect.sleep(Math.max(0, from + sticky.intervalSeconds * 1000 - now)).pipe(
                    Effect.andThen(
                        Effect.suspend(() => {
                            if (scheduled.get(channelId) !== timer) return Effect.void
                            scheduled.delete(channelId)
                            return Effect.asVoid(repost(channelId))
                        }),
                    ),
                ),
                "A sticky message could not be reposted",
            )
        })

    const runtime = {
        serverId,
        start: (native: Client) =>
            Effect.gen(function* () {
                client = native
                scope = yield* Effect.scope
                services = yield* Effect.context<never>()
                stickyRuntimes.set(serverId, runtime)
                yield* Effect.addFinalizer(() =>
                    Effect.sync(() => {
                        if (stickyRuntimes.get(serverId) === runtime) stickyRuntimes.delete(serverId)
                    }),
                )
                yield* contained(load, "Sticky messages could not be loaded. They pause until the backend answers")
            }),
        /** A member's message in a channel. Reposts wait for the interval, so a busy channel gets at most one per interval */
        message: (channelId: string) => later(channelId, false),
        /** A post NeonFlux made itself, such as a role panel. It always waits the whole interval, so several posts in a row lead to one repost */
        posted: (channelId: string) => later(channelId, true),
        /** A saved sticky is posted at once, so a new text shows without waiting for the next message. Answers what became of that post */
        saved: (sticky: StickyMessage) =>
            Effect.suspend(() => {
                stickies.set(sticky.channelId, sticky)
                scheduled.delete(sticky.channelId)
                return repost(sticky.channelId).pipe(
                    Effect.catchCause((cause) =>
                        Cause.hasInterrupts(cause) ? Effect.interrupt : Effect.succeed("failed" as const),
                    ),
                )
            }),
        /** Answers whether a copy of the removed sticky could not be deleted */
        removed: (sticky: StickyMessage) =>
            Effect.gen(function* () {
                stickies.delete(sticky.channelId)
                return client ? yield* retire(sticky.channelId, sticky.messageId) : false
            }),
        /** After a dashboard change: removed stickies lose their last copy and changed ones are posted again */
        reload: () =>
            lastingRead(
                Effect.gen(function* () {
                    const before = new Map(stickies)
                    yield* load
                    for (const [channelId, old] of before)
                        if (!stickies.has(channelId)) yield* retire(channelId, old.messageId)
                    for (const [channelId, sticky] of stickies)
                        if (before.get(channelId)?.revision !== sticky.revision) {
                            scheduled.delete(channelId)
                            yield* contained(repost(channelId), "A sticky message could not be posted")
                        }
                }),
                "Sticky messages could not be refreshed. They are read again",
                scope,
            ),
        stickies: () => [...stickies.values()],
        /** The stickies for a member, or undefined when the backend has not answered since the start, also not to one more read now */
        listed: () =>
            Effect.gen(function* () {
                if (!loaded)
                    yield* contained(load, "Sticky messages could not be loaded. They pause until the backend answers")
                return loaded ? [...stickies.values()] : undefined
            }),
    }
    return runtime
}
