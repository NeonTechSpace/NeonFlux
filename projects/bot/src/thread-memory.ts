import {
    isThreadChannel,
    type Client,
    type GuildChannel,
    type GuildThreadChannel,
} from "@neontechspace/fluxerly/effect"

// Which known threads belong to each parent channel and server, so deleting a parent channel can report the threads
// Fluxer deletes with it without sending threadDelete events. Fluxerly's EventContext.previous supplies earlier thread
// snapshots for threadUpdate, so this keeps only IDs with indexed parent and server lookups.
// Doubt forgets them: a lost gateway connection of the server's shard, a server becoming available or unavailable, or a
// category or bulk channel change
const THREAD_LIMIT = 20000
interface ThreadEntry {
    readonly id: string
    readonly guildId: string
    readonly parentId: string
}
interface Memory {
    readonly threads: Map<string, ThreadEntry>
    readonly byParent: Map<string, Set<string>>
    readonly byServer: Map<string, Set<string>>
    /** Counts every forget, so a read that overlapped one is not kept */
    forgets: number
}
const memories = new WeakMap<Client, Memory>()
const memoryOf = (client: Client) => {
    let memory = memories.get(client)
    if (!memory)
        memories.set(client, (memory = { threads: new Map(), byParent: new Map(), byServer: new Map(), forgets: 0 }))
    return memory
}

function addIndex(index: Map<string, Set<string>>, key: string, id: string) {
    let ids = index.get(key)
    if (!ids) index.set(key, (ids = new Set()))
    ids.add(id)
}

function dropIndex(index: Map<string, Set<string>>, key: string, id: string) {
    const ids = index.get(key)
    if (!ids) return
    ids.delete(id)
    if (!ids.size) index.delete(key)
}

function remove(memory: Memory, id: string) {
    const existing = memory.threads.get(id)
    if (!existing) return
    memory.threads.delete(id)
    dropIndex(memory.byParent, existing.parentId, id)
    dropIndex(memory.byServer, existing.guildId, id)
}

// An insertion moves an entry last, and one past the limit drops the oldest
function keep(memory: Memory, thread: GuildThreadChannel) {
    remove(memory, thread.id)
    const entry: ThreadEntry = { id: thread.id, guildId: thread.guildId, parentId: thread.parentId }
    memory.threads.set(thread.id, entry)
    addIndex(memory.byParent, entry.parentId, entry.id)
    addIndex(memory.byServer, entry.guildId, entry.id)
    if (memory.threads.size > THREAD_LIMIT) remove(memory, memory.threads.keys().next().value!)
}

/** Record a thread's parent channel from an event */
export function rememberThread(client: Client, thread: GuildThreadChannel) {
    keep(memoryOf(client), thread)
}

/** The forget count to take before a read, which noticeThread compares */
export const threadForgets = (client: Client) => memoryOf(client).forgets

/** Record a thread the bot read, unless it is already known or something was forgotten since the read began */
export function noticeThread(client: Client, channel: GuildChannel, forgetsBefore: number) {
    const memory = memoryOf(client)
    if (isThreadChannel(channel) && memory.forgets === forgetsBefore && !memory.threads.has(channel.id))
        keep(memory, channel)
}

export function forgetThread(client: Client, threadId: string) {
    const memory = memoryOf(client)
    memory.forgets++
    remove(memory, threadId)
}

/** Forget the threads Fluxer deletes with their parent channel without thread events, and return their IDs */
export function forgetThreadsOf(client: Client, parentId: string) {
    const memory = memoryOf(client)
    memory.forgets++
    const ids = memory.byParent.get(parentId)
    if (!ids) return []
    const threadIds = [...ids]
    for (const id of threadIds) remove(memory, id)
    return threadIds
}

/** Forget a server's threads, as after a category or bulk channel change or when the server became available or unavailable */
export function forgetServerThreads(client: Client, guildId: string) {
    const memory = memoryOf(client)
    memory.forgets++
    const ids = memory.byServer.get(guildId)
    if (!ids) return
    for (const id of [...ids]) remove(memory, id)
}

/** Forget the threads of the servers on a shard that lost its connection, since a new session or a resume does not replay its thread lists */
export function forgetShardThreads(client: Client, shardId: number) {
    const memory = memoryOf(client)
    memory.forgets++
    for (const guildId of [...memory.byServer.keys()]) {
        if (client.shardIdForGuild(guildId) !== shardId) continue
        const ids = memory.byServer.get(guildId)
        if (!ids) continue
        for (const id of [...ids]) remove(memory, id)
    }
}
