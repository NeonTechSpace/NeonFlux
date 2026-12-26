const BAN_NAME_TTL_MS = 7 * 86400000,
    BAN_NAMES_PER_SERVER = 200,
    MEMBER_NAMES_PER_SERVER = 500,
    SECURITY_MEMORY_SERVERS = 5000

/** Why a member's names are kept. A member can be banned while they are jailed, and the end of one says nothing about the other */
type Held = "ban" | "jail"
type RecentBanEntry = {
    readonly userId: string
    readonly names: readonly string[]
    readonly at: number
    readonly held: readonly Held[]
}

// Strictly server-local bounded caches for zero-REST ban-evasion lookalike checks
const recentMemberNames = new Map<string, Map<string, string[]>>()
const recentBanNames = new Map<string, Map<string, RecentBanEntry>>()

function serverMap<V>(outer: Map<string, Map<string, V>>, serverId: string) {
    let inner = outer.get(serverId)
    if (inner) {
        outer.delete(serverId)
        outer.set(serverId, inner)
        return inner
    }
    inner = new Map<string, V>()
    outer.set(serverId, inner)
    while (outer.size > SECURITY_MEMORY_SERVERS) outer.delete(outer.keys().next().value!)
    return inner
}

function cleanNames(names: readonly (string | null | undefined)[] | undefined) {
    if (!names?.length) return []
    const unique: string[] = []
    for (const raw of names) {
        const trimmed = raw?.trim().slice(0, 100)
        if (trimmed && !unique.includes(trimmed)) unique.push(trimmed)
        if (unique.length >= 6) break
    }
    return unique
}

/** Remembers a member's recent names for this server only, so a later ban event knows their name without REST calls */
export function rememberMemberName(serverId: string, userId: string, names: readonly (string | null | undefined)[]) {
    const cleaned = cleanNames(names)
    if (!cleaned.length) return
    const map = serverMap(recentMemberNames, serverId)
    map.delete(userId)
    map.set(userId, cleaned)
    while (map.size > MEMBER_NAMES_PER_SERVER) map.delete(map.keys().next().value!)
}

/** Records a banned or jailed member's names into this server's bounded 7-day ring buffer. Answers whether any name was known */
export function recordRecentBanName(
    serverId: string,
    userId: string,
    fallbackNames?: readonly (string | null | undefined)[],
    now = Date.now(),
    held: Held = "ban",
) {
    const known = recentMemberNames.get(serverId)?.get(userId) ?? []
    // A ban while jailed names the account alone, so the names of the jail stay
    const earlier = recentBanNames.get(serverId)?.get(userId)
    const merged = cleanNames([...known, ...(fallbackNames ?? []), ...(earlier?.names ?? [])])
    if (!merged.length) return false
    const map = serverMap(recentBanNames, serverId)
    for (const [id, entry] of map) if (now - entry.at > BAN_NAME_TTL_MS) map.delete(id)
    map.delete(userId)
    map.set(userId, { userId, names: merged, at: now, held: [...new Set([...(earlier?.held ?? []), held])] })
    while (map.size > BAN_NAMES_PER_SERVER) map.delete(map.keys().next().value!)
    return true
}

/** Forgets a member's names once their ban or jail ended, unless the other one still runs */
export function forgetRecentBanName(serverId: string, userId: string, ended: Held = "ban") {
    const map = recentBanNames.get(serverId),
        entry = map?.get(userId)
    if (!map || !entry) return
    const held = entry.held.filter((reason) => reason !== ended)
    if (held.length) {
        map.set(userId, { ...entry, held })
        return
    }
    map.delete(userId)
    if (!map.size) recentBanNames.delete(serverId)
}

/** Returns unexpired recently banned or jailed names for one server only, without those of the member who is compared with them */
export function recentBanNamesForServer(serverId: string, now = Date.now(), exceptUserId?: string): string[] {
    const map = recentBanNames.get(serverId)
    if (!map) return []
    const names: string[] = []
    for (const [id, entry] of map) {
        if (now - entry.at > BAN_NAME_TTL_MS) {
            map.delete(id)
            continue
        }
        if (id === exceptUserId) continue
        for (const name of entry.names) if (!names.includes(name)) names.push(name)
    }
    if (!map.size) recentBanNames.delete(serverId)
    return names
}

/** Clears this server's in-memory recent member and ban name caches */
export function forgetServerSecurityMemory(serverId: string) {
    recentMemberNames.delete(serverId)
    recentBanNames.delete(serverId)
}
