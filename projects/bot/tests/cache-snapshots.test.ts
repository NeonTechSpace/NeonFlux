import assert from "node:assert/strict"
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { Permissions, deserializeCacheSnapshot, serializeCacheSnapshot } from "@neontechspace/fluxerly/effect"
import { createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Redacted } from "effect"
import { createBotOptions } from "../src/bot.ts"
import {
    STRUCTURAL_CACHE_KINDS,
    createCacheSnapshotSync,
    createStructuralCacheSnapshotStore,
} from "../src/cache-snapshots.ts"

const token = "synthetic-neonflux-snapshot-token"

const allCaches = {
    guilds: true,
    channels: true,
    roles: true,
    members: true,
    users: true,
    directMessages: true,
    messages: true,
    emojis: true,
    stickers: true,
    voiceStates: true,
} as const

test("SDK cache.snapshotStore sync strips PII on shutdown save and strips tampered PII on startup load", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "neonflux-cache-sync-"))
    t.after(() => rm(dir, { recursive: true, force: true }))

    let guildId = ""
    let channelId = ""
    let roleId = ""
    let userId = ""

    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({
                    token,
                    cache: { ...allCaches, snapshotStore: createCacheSnapshotSync(dir)! },
                    logging: { level: "silent" },
                })
                const f = bot.fixtures
                guildId = f.ids.guild
                channelId = f.ids.channel
                roleId = f.nextId()
                userId = f.ids.user
                bot.rest.respond(`GET /guilds/${guildId}`, { body: f.guild({ id: guildId, name: "Warm Guild" }) })
                bot.rest.respond(`GET /guilds/${guildId}/channels`, {
                    body: [f.channel({ id: channelId, guild_id: guildId, name: "warm-channel" })],
                })
                bot.rest.respond(`GET /guilds/${guildId}/roles`, {
                    body: [
                        f.role({ id: roleId, name: "Warm Role", permissions: Permissions.ManageMessages.toString() }),
                    ],
                })
                bot.rest.respond(`GET /guilds/${guildId}/members/${userId}`, {
                    body: f.member({ user: f.user({ id: userId, username: "SensitiveMember" }), roles: [roleId] }),
                })
                yield* bot.ready()
                yield* bot.client.guilds.fetch(guildId)
                yield* bot.client.channels.fetchAll(guildId)
                yield* bot.client.roles.fetchAll(guildId)
                yield* bot.client.members.fetch({ guildId, userId })
                yield* bot.shutdown()
            }),
        ),
    )

    const files = await readdir(dir)
    assert.equal(files.length, 1)
    const savedText = await readFile(join(dir, files[0]!), "utf8")
    assert.equal(savedText.includes("SensitiveMember"), false)
    const saved = deserializeCacheSnapshot(savedText)
    assert.deepEqual(Object.keys(saved.entries).sort(), ["channels", "guilds", "roles"])

    // Tamper with the snapshot file to inject a member entry and verify the store strips it before hydration
    const tampered = {
        ...saved,
        entries: {
            ...saved.entries,
            members: [
                {
                    key: `${guildId}:${userId}`,
                    value: { guildId, userId, roleIds: [roleId] },
                    expiresAt: null,
                },
            ],
        },
    }
    await writeFile(join(dir, files[0]!), serializeCacheSnapshot(tampered as never), "utf8")

    const sync = createCacheSnapshotSync(dir)!
    const scope = { totalShards: 1, shardIds: [0], clientFingerprint: saved.clientFingerprint! }
    const loaded = await sync.store.load(scope)
    assert.ok(loaded)
    assert.deepEqual(Object.keys(loaded.entries).sort(), ["channels", "guilds", "roles"])
    assert.equal(loaded.entries.members, undefined)
})

test("an unset snapshot directory leaves the cache sync off", () => {
    assert.equal(createCacheSnapshotSync(undefined), undefined)
    assert.equal(createCacheSnapshotSync(""), undefined)
})

test("createStructuralCacheSnapshotStore persists only STRUCTURAL_CACHE_KINDS and scrubs read and write errors", async (t) => {
    assert.deepEqual(STRUCTURAL_CACHE_KINDS, ["guilds", "channels", "roles"])

    const dir = await mkdtemp(join(tmpdir(), "neonflux-structural-store-secret-"))
    t.after(() => rm(dir, { recursive: true, force: true }))

    const store = createStructuralCacheSnapshotStore(dir)
    const scope = { totalShards: 1, shardIds: [0] }
    const secret = "PRIVATE_STRUCTURAL_STORE_MARKER"
    const snapshot = {
        version: 1 as const,
        exportedAt: 1000,
        totalShards: 1,
        shardIds: [0],
        messageFields: null,
        completeRoleGuildIds: ["1"],
        completeChannelGuildIds: ["1"],
        entries: {
            guilds: [{ key: "1", value: { id: "1", name: "Community" }, expiresAt: null }],
            channels: [{ key: "2", value: { id: "2", guildId: "1", name: "general" }, expiresAt: null }],
            roles: [{ key: "3", value: { id: "3", guildId: "1", name: "Mods", permissions: 8n }, expiresAt: null }],
            members: [{ key: "1:4", value: { guildId: "1", userId: "4", nickname: secret }, expiresAt: null }],
            users: [{ key: "4", value: { id: "4", username: secret }, expiresAt: null }],
            directMessages: [{ key: "5", value: { id: "5", name: secret }, expiresAt: null }],
            messages: [{ key: "6", value: { id: "6", content: secret }, expiresAt: null }],
            emojis: [{ key: "7", value: { id: "7", name: secret }, expiresAt: null }],
            stickers: [{ key: "8", value: { id: "8", name: secret }, expiresAt: null }],
            voiceStates: [{ key: "1:c", value: { guildId: "1", userId: "4", sessionId: secret }, expiresAt: null }],
        },
    }

    await store.save(scope, snapshot as never)

    const files = await readdir(dir)
    assert.equal(files.length, 1)
    const snapshotPath = join(dir, files[0]!)
    const savedText = await readFile(snapshotPath, "utf8")
    assert.equal(savedText.includes(secret), false)
    const saved = deserializeCacheSnapshot(savedText)
    assert.deepEqual(Object.keys(saved.entries).sort(), ["channels", "guilds", "roles"])

    // Injecting sensitive kinds directly into the file is stripped on load
    await writeFile(
        snapshotPath,
        serializeCacheSnapshot({
            ...saved,
            entries: {
                ...saved.entries,
                members: snapshot.entries.members,
                messages: snapshot.entries.messages,
            },
        } as never),
        "utf8",
    )
    const loaded = await store.load(scope)
    assert.ok(loaded)
    assert.deepEqual(Object.keys(loaded.entries).sort(), ["channels", "guilds", "roles"])
    assert.equal(loaded.entries.members, undefined)
    assert.equal(loaded.entries.messages, undefined)

    // Corrupt file errors are scrubbed so neither the path nor file contents leak
    const corruptSecret = "PRIVATE_CORRUPT_STORE_PAYLOAD"
    await writeFile(snapshotPath, `{broken ${corruptSecret}`, "utf8")
    await assert.rejects(
        () => store.load(scope),
        (error: unknown) => {
            assert(error instanceof Error)
            assert.equal(error.message, "The warm cache snapshot could not be read")
            assert.equal(error.message.includes(dir), false)
            assert.equal(error.message.includes(corruptSecret), false)
            return true
        },
    )

    // Write failures are scrubbed so the filesystem path never leaks
    const blockerFile = join(dir, "blocked-store-path")
    await writeFile(blockerFile, "occupied", "utf8")
    const blockedStore = createStructuralCacheSnapshotStore(blockerFile)
    await assert.rejects(
        () => blockedStore.save(scope, snapshot as never),
        (error: unknown) => {
            assert(error instanceof Error)
            assert.equal(error.message, "The warm cache snapshot could not be written")
            assert.equal(error.message.includes(blockerFile), false)
            return true
        },
    )
})

test("createBotOptions attaches structural cache snapshotSync only when cacheSnapshotDir is configured", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "neonflux-bot-snap-"))
    t.after(() => rm(dir, { recursive: true, force: true }))

    const withoutDir = createBotOptions({ token: Redacted.make(token), serverId: "1456074443980800001" })
    assert.equal("snapshotStore" in withoutDir.cache, false)

    const withDir = createBotOptions({
        token: Redacted.make(token),
        serverId: "1456074443980800001",
        cacheSnapshotDir: dir,
    })
    assert.equal("snapshotStore" in withDir.cache && Boolean(withDir.cache.snapshotStore), true)
})
