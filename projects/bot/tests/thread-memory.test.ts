import assert from "node:assert/strict"
import test from "node:test"
import type { Client } from "@neontechspace/fluxerly/effect"
import { createModelFixtures } from "@neontechspace/fluxerly/effect/testing"
import {
    forgetServerThreads,
    forgetShardThreads,
    forgetThread,
    forgetThreadsOf,
    noticeThread,
    rememberThread,
    threadForgets,
} from "../src/thread-memory.ts"

// Servers "10" and "12" are on shard 0, server "11" on shard 1
const shardIdForGuild = (guildId: string) => (Number(guildId) % 2 === 0 ? 0 : 1)
const models = createModelFixtures()
const thread = (id: string, guildId: string, parentId = "900") => models.thread({ id, guildId, parentId, name: id })

test("a shard that loses its connection makes the bot forget only the threads of its servers", () => {
    const own = new FakeClient()
    for (const [id, guildId, parentId] of [
        ["1", "10", "900"],
        ["2", "11", "901"],
        ["3", "12", "902"],
    ] as const)
        rememberThread(own.client, thread(id, guildId, parentId))
    forgetShardThreads(own.client, 0)
    assert.deepEqual(forgetThreadsOf(own.client, "900"), [])
    assert.deepEqual(forgetThreadsOf(own.client, "901"), ["2"])
    assert.deepEqual(forgetThreadsOf(own.client, "902"), [])
})

test("a read teaches a thread only when no event did and nothing was forgotten since the read began", () => {
    const own = new FakeClient()
    const before = threadForgets(own.client)
    noticeThread(own.client, thread("1", "10", "900"), before)
    const stale = threadForgets(own.client)
    forgetServerThreads(own.client, "10")
    noticeThread(own.client, thread("2", "10", "900"), stale)
    assert.deepEqual(forgetThreadsOf(own.client, "900"), [])
    // An event keeps its parent even if a later stale read reports a different one
    rememberThread(own.client, thread("3", "10", "900"))
    noticeThread(own.client, thread("3", "10", "999"), threadForgets(own.client))
    assert.deepEqual(forgetThreadsOf(own.client, "999"), [])
    assert.deepEqual(forgetThreadsOf(own.client, "900"), ["3"])
})

test("parent deletion and single-thread forget update indexes without touching other parents", () => {
    const own = new FakeClient()
    rememberThread(own.client, thread("1", "10", "900"))
    rememberThread(own.client, thread("2", "10", "900"))
    rememberThread(own.client, thread("3", "10", "901"))
    forgetThread(own.client, "1")
    assert.deepEqual(forgetThreadsOf(own.client, "900"), ["2"])
    assert.deepEqual(forgetThreadsOf(own.client, "901"), ["3"])
})

// Each test takes its own client, because the memory belongs to the client
class FakeClient {
    readonly client = { shardIdForGuild } as unknown as Client
}
