import {
    LEVELING_VOICE_MEMBERS,
    LEVELING_VOICE_STEP_SECONDS,
    type LevelingVoiceMember,
    type LevelingVoiceRequest,
} from "@neonflux/contracts/leveling"
import type { Client, GuildMember, GuildVoiceState } from "@neontechspace/fluxerly/effect"
import { Clock, Effect, Semaphore } from "effect"
import { randomUUID } from "node:crypto"
import { contained } from "./contained.ts"
import { announceLevel } from "./level-announce.ts"
import type { LevelingStore } from "./level-store.ts"
import { memberFacts, readNativeMembers } from "./member-evidence.ts"
import { startSignalledWorker } from "./signalled-worker.ts"

const stepMs = LEVELING_VOICE_STEP_SECONDS * 1000,
    // Steps one request may credit a member, far more than one timer round holds
    maxSteps = 12,
    memberReadMs = 10000
/** Each server's recheck after a leveling change, since counting stops while voice XP is off */
export const voiceXpRechecks = new Map<string, () => Effect.Effect<void>>()

/** Someone who can talk and listen. Muted or deafened by themselves or the server, or kept from speaking on a stage, counts as away */
const active = (state: GuildVoiceState) =>
    !state.isMuted && !state.isDeafened && !state.isSelfMuted && !state.isSelfDeafened && !state.isSuppressed

/**
 * Voice XP of one server. It counts in memory how long each member is in a call that at least two active people share, from the voice
 * states and members Fluxerly keeps current, and sends the whole 5 minute steps in one backend request every 5 minutes while anyone
 * counts. The backend owns the settings, so counting starts without a read and stops at its first answer that voice XP is off, until a
 * leveling change. A server nobody talks in runs no timer and sends nothing. A restart forgets steps that were not sent, and never
 * sends one again
 */
export function startVoiceXp(
    store: LevelingStore,
    serverId: string,
    client: Client,
    allowed: Effect.Effect<boolean>,
    rewardNotify: Effect.Effect<void> = Effect.void,
) {
    return Effect.gen(function* () {
        const scope = yield* Effect.scope,
            lock = Semaphore.makeUnsafe(1)
        const counting = new Map<string, string>(),
            earned = new Map<string, { ms: number; channelId: string }>()
        let countedAt = 0,
            off = false,
            running = false,
            generation = 0
        // A request whose answer was lost goes out once more with the same ID, so it is credited at most once
        let unsent: LevelingVoiceRequest[] = []

        const members = (userIds: readonly string[]) =>
            Effect.gen(function* () {
                const found = new Map<string, GuildMember>(),
                    missing: string[] = []
                for (const userId of userIds) {
                    const cached = yield* client.members.get({ guildId: serverId, userId })
                    if (cached) found.set(userId, cached)
                    else missing.push(userId)
                }
                if (missing.length)
                    for (const [userId, { member }] of yield* readNativeMembers(
                        client,
                        serverId,
                        missing,
                        memberReadMs,
                    ))
                        if (member) found.set(userId, member)
                return found
            })
        // Credits the time since the last count to whoever counted then, and finds who counts now
        const count = Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis
            for (const [userId, channelId] of counting) {
                const entry = earned.get(userId) ?? { ms: 0, channelId }
                entry.ms += Math.max(0, now - countedAt)
                entry.channelId = channelId
                earned.set(userId, entry)
            }
            countedAt = now
            const states = (yield* client.voice.isGuildSynced(serverId))
                    ? yield* client.voice.getGuildStates(serverId)
                    : [],
                afkChannelId = (yield* client.guilds.get(serverId))?.afkChannelId
            const channels = new Map<string, Set<string>>()
            for (const state of states)
                if (state.channelId !== null && state.channelId !== afkChannelId && active(state))
                    channels.set(state.channelId, (channels.get(state.channelId) ?? new Set()).add(state.userId))
            counting.clear()
            // Only a call of two needs to know who is a bot, so someone alone never costs a member read
            const calls = [...channels].filter(([, userIds]) => userIds.size > 1),
                read = yield* members([...new Set(calls.flatMap(([, userIds]) => [...userIds]))])
            for (const [channelId, userIds] of calls) {
                // An account Fluxer did not name is no proof of a second person
                const people = [...userIds].filter((userId) => read.get(userId)?.isBot === false)
                if (people.length > 1) for (const userId of people) counting.set(userId, channelId)
            }
            return new Set(states.filter((state) => state.channelId !== null).map((state) => state.userId))
        })
        const send = (request: LevelingVoiceRequest) =>
            Effect.gen(function* () {
                const asked = generation
                const result = yield* store.voice(request)
                if (!result.enabled) {
                    if (asked === generation) off = true
                    return
                }
                for (const levelUp of result.levelUps)
                    yield* announceLevel(client, levelUp.channelId, levelUp.userId, levelUp.level).pipe(
                        Effect.forkIn(scope),
                    )
                if (result.rewardQueued) yield* rewardNotify
            })
        const tick = Effect.gen(function* () {
            const inVoice = yield* count,
                endedAt = countedAt
            const due = [...earned].filter(([, entry]) => entry.ms >= stepMs)
            const steps = new Map(due.map(([userId, entry]) => [userId, Math.floor(entry.ms / stepMs)] as const))
            for (const [, entry] of due) entry.ms %= stepMs
            // The rest of a step waits only for a member who is still in a call
            for (const userId of earned.keys()) if (!inVoice.has(userId)) earned.delete(userId)
            const again = unsent
            unsent = []
            // The bill guard pauses voice XP, and what was counted meanwhile is dropped
            if (off || !(yield* allowed)) return
            for (const request of again)
                yield* contained(send(request), "Voice XP could not be confirmed after a second try, so it is dropped")
            if (!due.length || off) return
            const read = yield* members(due.map(([userId]) => userId))
            const credited = due.flatMap(([userId, entry]): LevelingVoiceMember[] => {
                const native = read.get(userId),
                    facts = native && memberFacts(native, serverId, userId)
                return facts && !facts.isBot
                    ? [
                          {
                              userId,
                              joinedAt: facts.joinedAt,
                              roleIds: facts.roleIds,
                              timeoutUntil: facts.timeoutUntil,
                              channelId: entry.channelId,
                              steps: Math.min(maxSteps, steps.get(userId)!),
                          },
                      ]
                    : []
            })
            for (let start = 0; start < credited.length && !off; start += LEVELING_VOICE_MEMBERS) {
                const request: LevelingVoiceRequest = {
                    originServerId: serverId,
                    serverId,
                    batchId: randomUUID(),
                    endedAt,
                    members: credited.slice(start, start + LEVELING_VOICE_MEMBERS),
                }
                yield* contained(
                    send(request).pipe(Effect.tapError(() => Effect.sync(() => void unsent.push(request)))),
                    "Voice XP could not be confirmed. The next request repeats it once",
                )
            }
        })
        const forget = () => {
            counting.clear()
            earned.clear()
            unsent = []
        }
        const loop = Effect.gen(function* () {
            for (;;) {
                yield* Effect.sleep(`${stepMs} millis`)
                yield* contained(lock.withPermit(tick), "Voice XP could not be counted")
                if (off) forget()
                if (!counting.size && !unsent.length) {
                    running = false
                    return
                }
            }
        }).pipe(
            Effect.ensuring(
                Effect.sync(() => {
                    running = false
                }),
            ),
        )
        const counter = yield* startSignalledWorker(
            Effect.gen(function* () {
                if (off) return
                yield* lock.withPermit(count)
                if (!counting.size || running) return
                running = true
                yield* Effect.forkIn(loop, scope)
            }),
            Effect.logWarning("Voice XP could not read who is in a call. The next voice change reads it again"),
        )
        const recheck = () =>
            Effect.suspend(() => {
                generation++
                off = false
                return counter.wake
            })
        voiceXpRechecks.set(serverId, recheck)
        yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
                if (voiceXpRechecks.get(serverId) === recheck) voiceXpRechecks.delete(serverId)
            }),
        )
        // A snapshot received before this started is already in the SDK's cache
        yield* counter.wake
        return {
            /** Someone's voice state changed. Costs nothing while voice XP is off */
            changed: Effect.suspend(() => (off ? Effect.void : counter.wake)),
        }
    })
}
