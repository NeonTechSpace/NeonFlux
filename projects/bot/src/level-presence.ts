import { LEVELING_PRESENCE_BATCH } from "@neonflux/contracts/leveling"
import type { Client } from "@neontechspace/fluxerly/effect"
import { Clock, Effect } from "effect"
import { contained } from "./contained.ts"
import type { LevelingStore } from "./level-store.ts"
import { readNativeMembers } from "./member-evidence.ts"

/** Joins and leaves of this long go out together, so a raid or a busy server costs one request a minute */
const COLLECT_MS = 60000
/** How long joins and leaves are not reported after the backend answered that leveling is off */
const OFF_MS = 600000
/** Members kept until the next request at most. Past that, the leaderboard still finds who left when it is shown */
const KEPT = 1000

/**
 * Reports who left and who came back, so the leaderboard and ranks hold only members of the server. on says whether leveling is on as far as
 * the bot knows, and a server without it keeps and sends nothing
 */
export function startLevelPresence(store: LevelingStore, serverId: string, on: Effect.Effect<boolean>) {
    return Effect.gen(function* () {
        const scope = yield* Effect.scope
        let changed = new Map<string, boolean>(),
            waiting = false,
            offUntil = 0
        const send = Effect.gen(function* () {
            const found = [...changed]
            changed = new Map()
            waiting = false
            const ids = (left: boolean) => found.filter(([, gone]) => gone === left).map(([userId]) => userId),
                left = ids(true),
                back = ids(false)
            for (let at = 0; at < Math.max(left.length, back.length); at += LEVELING_PRESENCE_BATCH) {
                const result = yield* store.work({
                    serverId,
                    operation: {
                        type: "presence",
                        left: left.slice(at, at + LEVELING_PRESENCE_BATCH),
                        back: back.slice(at, at + LEVELING_PRESENCE_BATCH),
                    },
                })
                if (result.type === "progress" && result.recorded) continue
                offUntil = (yield* Clock.currentTimeMillis) + OFF_MS
                return
            }
        })
        /** Remembers a leave or a return until the next request */
        return (userId: string, left: boolean) =>
            Effect.gen(function* () {
                if ((yield* Clock.currentTimeMillis) < offUntil || changed.size >= KEPT || !(yield* on)) return
                changed.set(userId, left)
                if (waiting) return
                waiting = true
                yield* Effect.sleep(COLLECT_MS).pipe(
                    Effect.andThen(contained(send, "Members who left could not be taken off the leaderboard")),
                    Effect.forkIn(scope),
                )
            })
    })
}

/** Which of these members Fluxer no longer has in the server. Someone it did not answer for counts as there */
export function membersGone(client: Client, serverId: string, userIds: readonly string[]) {
    return Effect.gen(function* () {
        const unknown: string[] = []
        for (const userId of userIds)
            if (!(yield* client.members.get({ guildId: serverId, userId }))) unknown.push(userId)
        if (!unknown.length) return []
        const read = yield* readNativeMembers(client, serverId, unknown, 5000)
        return unknown.filter((userId) => read.has(userId) && !read.get(userId)!.member)
    }).pipe(Effect.timeout("5 seconds"))
}
