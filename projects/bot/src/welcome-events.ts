import type { GreetingsPolicyResult } from "@neonflux/contracts/greetings"
import type { Client, GuildMember } from "@neontechspace/fluxerly/effect"
import { Clock, Effect } from "effect"
import { memberName, shownName } from "./member-evidence.ts"
import type { GreetingsStore } from "./welcome-store.ts"
import { readWelcomeMember } from "./welcome-permissions.ts"

/** Settings changes made while the bot runs are learned at once, so this only bounds one it missed */
const POLICY_MS = 600000
/** Each running server's greeting gate, so a change of the greetings from chat, the website or a backup reaches it */
export const greetingRechecks = new Map<string, () => void>()
/**
 * Keeps in memory which greetings are on, so joins, leaves and changes of a member cost nothing while no greeting could come of them. A policy
 * that cannot be read counts as every greeting on, so a lost connection never drops one
 */
export function createGreetingGate(store: GreetingsStore, serverId: string) {
    let policy: GreetingsPolicyResult | undefined,
        learnedAt = 0,
        generation = 0
    const current = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis,
            started = generation
        if (policy && now - learnedAt < POLICY_MS) return policy
        const read = yield* store.policy({ serverId }).pipe(Effect.catch(() => Effect.succeed(undefined)))
        if (read && started === generation) {
            policy = read
            learnedAt = now
        }
        return read
    })
    const when = (matters: (value: GreetingsPolicyResult) => boolean) =>
        Effect.map(current, (value) => !value || matters(value))
    return {
        /** Whether any greeting is on */
        any: when((value) => value.welcome || value.dm || value.goodbye),
        /** Whether a greeting waits until the rules are accepted, which only role changes can end */
        verified: when((value) => value.verified),
        forget: () => {
            policy = undefined
            generation++
        },
    }
}
export type GreetingGate = ReturnType<typeof createGreetingGate>
/** Whether a member update can matter to a greeting: A new name for the goodbye, or new roles for one that waits for the rules */
export function greetingUpdate(
    gate: GreetingGate,
    member: GuildMember,
    previous: GuildMember | undefined,
): Effect.Effect<boolean> {
    if (!previous || memberName(previous) !== memberName(member)) return gate.any
    const same =
        previous.roleIds.length === member.roleIds.length &&
        previous.roleIds.every((id) => member.roleIds.includes(id)) &&
        previous.communicationDisabledUntil === member.communicationDisabledUntil
    return same ? Effect.succeed(false) : gate.verified
}

export function observeGreetingJoin(
    store: GreetingsStore,
    serverId: string,
    client: Client,
    userId: string,
    eventJoinedAt: string,
) {
    return Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const joined = Date.parse(eventJoinedAt)
        if (!Number.isFinite(joined) || joined < now - 900000 || joined > now + 60000) return false
        const facts = yield* readWelcomeMember(client, serverId, userId, { expectedJoinedAt: eventJoinedAt })
        if (!facts.context || facts.context.isBot || facts.botId === userId) return false
        const result = yield* store.observe({
            serverId,
            operation: { type: "join", eventJoinedAt, observedAt: facts.observedAt, member: facts.context },
        })
        return result.recorded
    })
}

export function observeGreetingMembership(
    store: GreetingsStore,
    serverId: string,
    client: Client,
    userId: string,
    departed = false,
) {
    return Effect.gen(function* () {
        const current = yield* store.member({ serverId, userId })
        if (!current.member && !departed) return false
        const facts = yield* readWelcomeMember(client, serverId, userId, { allowAbsent: true })
        if (!current.member) {
            // Members who joined before greetings recorded them still get a goodbye once their absence is confirmed
            if (!facts.memberAbsent) return false
            const user = yield* client.users.fetch(userId, { timeoutMs: 5000 })
            // Greetings are for human members, so a bot or system account that leaves gets no goodbye
            if (user.isBot || user.isSystem) return false
            return (yield* store.observe({
                serverId,
                operation: {
                    type: "departed",
                    originServerId: facts.memberOriginServerId,
                    userId,
                    userName: shownName(user),
                    serverName: facts.guild.name,
                    observedAt: facts.observedAt,
                    memberAbsent: true,
                },
            })).recorded
        }
        const operation = facts.memberAbsent
            ? {
                  type: "absent" as const,
                  originServerId: facts.memberOriginServerId,
                  userId,
                  expectedGeneration: current.member.generation,
                  joinedAt: current.member.joinedAt,
                  observedAt: facts.observedAt,
                  memberAbsent: true as const,
              }
            : facts.context
              ? {
                    type: "present" as const,
                    expectedGeneration: current.member.generation,
                    observedAt: facts.observedAt,
                    member: facts.context,
                }
              : undefined
        if (!operation) return false
        return (yield* store.observe({ serverId, operation })).recorded
    })
}
