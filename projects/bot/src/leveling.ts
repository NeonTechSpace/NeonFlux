import type { LevelingCandidate, LevelingFence } from "@neonflux/contracts/leveling"
import { MessageType, type Client, type Message } from "@neontechspace/fluxerly/effect"
import { Cause, Clock, Data, Effect, Redacted } from "effect"
import { createHmac } from "node:crypto"
import type { LevelingStore } from "./level-store.ts"
import { createLevelQueue, levelMaxAgeMs } from "./level-queue.ts"
import { memberFacts, readNativeMember } from "./member-evidence.ts"
import { readChannelParent } from "./channel-parents.ts"
import { warnFailure } from "./contained.ts"
import { announceLevel } from "./level-announce.ts"
import { remember } from "./optional-work.ts"
import { startSignalledWorker } from "./signalled-worker.ts"
import { voiceXpRechecks } from "./voice-xp.ts"

export class LevelingHandlingError extends Data.TaggedError("LevelingHandlingError")<{
    readonly stage: "membership" | "work" | "response"
}> {}

export function levelCandidate(
    message: Message,
    serverId: string,
    secret: Redacted.Redacted<string>,
): LevelingCandidate | undefined {
    if (
        message.guildId !== serverId ||
        message.author.isSystem ||
        message.webhookId ||
        (message.type !== MessageType.Default && message.type !== MessageType.Reply)
    )
        return
    // Bound both input to normalization and its expansion. Text never crosses this function's return boundary.
    const normalized = message.content
        .slice(0, 4096)
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[\p{Cf}]/gu, "")
        .replace(/\s+/gu, " ")
        .trim()
        .slice(0, 4096)
    const createdAt = Date.parse(message.createdAt ?? "")
    if (!normalized || !Number.isSafeInteger(createdAt) || createdAt < 0) return
    const digest = createHmac("sha256", Redacted.value(secret))
        .update(`neonflux:leveling\u0000${serverId}\u0000${message.author.id}\u0000`)
        .update(normalized)
        .digest("hex")
    return { messageId: message.id, createdAt, userId: message.author.id, channelId: message.channelId, digest }
}

/** The settings revision and score state a credit is bound to. The backend refuses a credit bound to any other */
interface LevelCreditBasis {
    readonly policyRevision: number
    readonly fence: LevelingFence
}
/** Each member's basis of their last credit */
type LevelCreditBases = Map<string, LevelCreditBasis>

/**
 * Credits one message. The backend checks every rule again as it credits, so a member whose last credit left a basis needs only that
 * one call. A basis the backend refuses, because the settings or the member's score changed, is read again first
 */
export function processLevelCandidate(
    store: LevelingStore,
    serverId: string,
    client: Client,
    candidate: LevelingCandidate,
    bases: LevelCreditBases = new Map(),
) {
    return Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        if (candidate.createdAt < now - levelMaxAgeMs || candidate.createdAt > now + 60000) return
        // Excluded channels cover their threads, so a candidate from a thread carries its parent
        const parentChannelId = yield* readChannelParent(client, candidate.channelId)
        if (parentChannelId) candidate = { ...candidate, parentChannelId }
        const credit = ({ policyRevision, fence }: LevelCreditBasis) =>
            Effect.gen(function* () {
                // The message's own member, member events and the message's other handlers usually leave the author cached
                const native = (yield* readNativeMember(client, serverId, candidate.userId, { cached: true })).member
                if (!native) return undefined
                const member = memberFacts(native, serverId, candidate.userId)
                if (!member || member.isBot || Date.parse(member.joinedAt) > candidate.createdAt) return undefined
                const observedAt = yield* Clock.currentTimeMillis
                const result = yield* store.award({ serverId, candidate, policyRevision, fence, member, observedAt })
                if (result.awarded) remember(bases, candidate.userId, { policyRevision, fence })
                return result
            })
        const known = bases.get(candidate.userId)
        if (known) {
            const result = yield* credit(known)
            if (!result || result.awarded || result.reason !== "fence") return result
            bases.delete(candidate.userId)
        }
        const preflight = yield* store.preflight({ serverId, candidate })
        if (!preflight.eligible)
            return {
                awarded: false as const,
                reason: preflight.reason,
                ...(preflight.nextAt !== undefined ? { nextAt: preflight.nextAt } : {}),
            }
        return yield* credit(preflight)
    })
}

/** How long a server whose leveling answered disabled sends no candidates, unless a leveling or preset change rechecks it sooner */
const LEVELING_OFF_RECHECK_MS = 600000
/** Each server's recheck after a change made on the dashboard, which reaches the bot through its dashboard worker */
export const levelingRechecks = new Map<string, () => Effect.Effect<void>>()
/** Each server's way to forget one member's wait, so a member who deleted their data earns again with their next message */
export const levelingForgets = new Map<string, (userId: string) => void>()

export function startLevelCreditWorker(
    store: LevelingStore,
    serverId: string,
    client: Client,
    rewardNotify: Effect.Effect<void> = Effect.void,
) {
    return Effect.gen(function* () {
        const scope = yield* Effect.scope
        const queue = yield* createLevelQueue<LevelingCandidate>()
        // When each member earns again, from the backend's last answer, so a message inside the wait costs no backend call. The wait
        // only repeats the backend's own cooldown, so a skipped message could not have earned, and a leveling change clears it
        const earnsAt = new Map<string, number>()
        // A recheck starts a new map, so a credit that was under way leaves no basis from before it
        let bases: LevelCreditBases = new Map()
        // Backend preflight owns enablement. After it answers disabled the server sends no candidates until a change rechecks it or the interval ends
        // A recheck starts a new generation, so a disabled answer to a preflight sent before it cannot pause the server again
        let offUntil = 0,
            generation = 0
        const recheck = () =>
            Effect.sync(() => {
                offUntil = 0
                generation++
                earnsAt.clear()
                bases = new Map()
            }).pipe(Effect.andThen(Effect.suspend(() => voiceXpRechecks.get(serverId)?.() ?? Effect.void)))
        const forget = (userId: string) => {
            earnsAt.delete(userId)
            bases.delete(userId)
        }
        levelingRechecks.set(serverId, recheck)
        levelingForgets.set(serverId, forget)
        yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
                if (levelingRechecks.get(serverId) === recheck) levelingRechecks.delete(serverId)
                if (levelingForgets.get(serverId) === forget) levelingForgets.delete(serverId)
            }),
        )
        const worker = yield* startSignalledWorker(
            Effect.gen(function* () {
                for (;;) {
                    const candidate = queue.poll()
                    if (!candidate) return
                    const asked = generation
                    yield* processLevelCandidate(store, serverId, client, candidate, bases).pipe(
                        Effect.tap((result) =>
                            Effect.sync(() => {
                                // The wait applies to messages the backend's cooldown would refuse. !level, !preset, a website change
                                // and !mydata delete clear it, so a reset or a deleted profile made through them never delays a credit
                                if (result?.nextAt !== undefined && asked === generation)
                                    remember(earnsAt, candidate.userId, result.nextAt)
                            }),
                        ),
                        Effect.tap((result) =>
                            result && !result.awarded && result.reason === "disabled" && asked === generation
                                ? Clock.currentTimeMillis.pipe(
                                      Effect.map((now) => {
                                          offUntil = now + LEVELING_OFF_RECHECK_MS
                                      }),
                                  )
                                : Effect.void,
                        ),
                        Effect.tap((result) =>
                            result?.awarded && result.levelUp
                                ? Effect.forkIn(
                                      announceLevel(
                                          client,
                                          result.levelUp.channelId ?? candidate.channelId,
                                          candidate.userId,
                                          result.levelUp.level,
                                      ),
                                      scope,
                                  )
                                : Effect.void,
                        ),
                        Effect.flatMap((result) =>
                            result?.awarded && result.rewardQueued ? rewardNotify : Effect.void,
                        ),
                        Effect.ensuring(queue.release(candidate)),
                        Effect.catchCause((cause) =>
                            Cause.hasInterrupts(cause)
                                ? Effect.failCause(cause)
                                : warnFailure(
                                      "Message XP candidate dropped after an unverified credit operation",
                                      cause,
                                  ),
                        ),
                    )
                }
            }),
            Effect.void,
        )
        return {
            offer: (candidate: LevelingCandidate) =>
                Clock.currentTimeMillis.pipe(
                    Effect.flatMap((now) => {
                        const until = earnsAt.get(candidate.userId)
                        if (until !== undefined && candidate.createdAt < until && now < until)
                            return Effect.succeed(false)
                        earnsAt.delete(candidate.userId)
                        return queue
                            .offer(candidate)
                            .pipe(Effect.tap((accepted) => (accepted ? worker.wake : Effect.void)))
                    }),
                ),
            pending: queue.size,
            recheck,
            wanted: Clock.currentTimeMillis.pipe(Effect.map((now) => now >= offUntil)),
        }
    })
}
