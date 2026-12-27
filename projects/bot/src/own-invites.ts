import { fluxerInviteCodes } from "@neonflux/contracts/security-guards"
import type { Client } from "@neontechspace/fluxerly/effect"
import { Clock, Effect, Exit } from "effect"

// Filters for invites leave links to the server itself alone. Only Fluxer knows where a code leads, so the bot asks it and remembers the answer

/** A message with more different codes than this is an advert, and none of them is looked up */
const CODES_PER_MESSAGE = 3
/** Lookups all servers of this process share per minute, so a wave of made-up codes never uses up Fluxer's limits */
const LOOKUPS_PER_MINUTE = 60
const REMEMBERED = 1000
const KNOWN_MS = 3600000,
    // A code that led nowhere may be taken later, and a lookup that failed may work then
    UNKNOWN_MS = 60000

const answers = new Map<string, { serverId: string | undefined; until: number }>()
let minute = 0,
    lookups = 0

export function forgetInvites() {
    answers.clear()
    minute = lookups = 0
}

const leadsTo = (client: Client, code: string) =>
    Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis,
            known = answers.get(code)
        if (known && known.until > now) return known.serverId
        if (now - minute >= 60000) {
            minute = now
            lookups = 0
        }
        if (lookups >= LOOKUPS_PER_MINUTE) return undefined
        lookups++
        const found = yield* Effect.exit(client.invites.fetch(code, { timeoutMs: 2000 }))
        const serverId = Exit.isSuccess(found) ? found.value.guild?.id : undefined
        answers.delete(code)
        if (answers.size >= REMEMBERED) answers.delete(answers.keys().next().value!)
        answers.set(code, { serverId, until: now + (serverId ? KNOWN_MS : UNKNOWN_MS) })
        return serverId
    })

/** The codes in a message that lead to this server, for its evaluation. A lookup that fails counts as an invite to elsewhere */
export const ownInvites = (client: Client, serverId: string, content: string) =>
    Effect.gen(function* () {
        const codes = fluxerInviteCodes(content)
        if (!codes.length || codes.length > CODES_PER_MESSAGE) return {}
        const found = yield* Effect.forEach(codes, (code) => leadsTo(client, code), { concurrency: "unbounded" })
        const own = codes.filter((_, index) => found[index] === serverId)
        return own.length ? { ownInvites: own } : {}
    })
