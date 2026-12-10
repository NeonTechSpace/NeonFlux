import assert from "node:assert/strict"
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import {
    ChannelType,
    Permissions,
    deserializeCacheSnapshot,
    serializeCacheSnapshot,
} from "@neontechspace/fluxerly/effect"
import { createTestBot, createTestClient } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Logger, Redacted, References } from "effect"
import { createBotOptions } from "../src/bot.ts"
import {
    STRUCTURAL_CACHE_KINDS,
    createCacheSnapshotSync,
    createStructuralCacheSnapshotStore,
    persistCacheSnapshot,
    restoreCacheSnapshot,
} from "../src/cache-snapshots.ts"

const token = "synthetic-neonflux-snapshot-token"
const otherToken = "synthetic-neonflux-other-token"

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

interface LoggedWarning {
    readonly level: string
    readonly message: unknown
    readonly annotations: Record<string, unknown>
}

function captureLogs() {
    const entries: LoggedWarning[] = []
    const layer = Logger.layer([
        Logger.make(({ logLevel, message, fiber }) => {
            entries.push({
                level: logLevel,
                message: Array.isArray(message) ? message[0] : message,
                annotations: { ...fiber.getRef(References.CurrentLogAnnotations) },
            })
        }),
    ])
    return { entries, layer }
}

test("warm cache snapshots roundtrip guilds, channels and roles while stripping all personal data on disk", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "neonflux-cache-snapshot-"))
    t.after(() => rm(dir, { recursive: true, force: true }))

    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const source = yield* createTestClient({
                    token,
                    cache: allCaches,
                    logging: { level: "silent" },
                })
                const f = source.fixtures
                const guildId = f.ids.guild
                const channelId = f.ids.channel
                const roleId = f.nextId()
                const userId = f.ids.user
                const dmWire = f.dmChannel({
                    recipients: [f.user({ id: userId, username: "PrivateDmUser" })],
                })
                const dmId = dmWire.id
                const messageId = f.nextId()
                const rolePermissions = Permissions.ManageChannels | Permissions.ManageRoles | (1n << 50n)
                const overwriteAllow = Permissions.ViewChannel | Permissions.SendMessages
                const overwriteDeny = Permissions.MentionEveryone

                const guildWire = f.guild({ id: guildId, name: "Synthetic Community" })
                const channelWire = f.channel({
                    id: channelId,
                    guild_id: guildId,
                    type: ChannelType.Text,
                    name: "general",
                    permission_overwrites: [
                        f.overwrite({
                            id: roleId,
                            type: 0,
                            allow: overwriteAllow.toString(),
                            deny: overwriteDeny.toString(),
                        }),
                    ],
                })
                const roleWire = f.role({
                    id: roleId,
                    name: "Moderators",
                    permissions: rolePermissions.toString(),
                })
                const memberWire = f.member({
                    user: f.user({ id: userId, username: "PrivateMemberUsername" }),
                    nick: "PrivateMemberNickname",
                    roles: [roleId],
                })
                const messageWire = f.message({
                    id: messageId,
                    channel_id: channelId,
                    guild_id: guildId,
                    content: "Private message body that must never reach disk",
                })

                source.rest.respond(`GET /guilds/${guildId}`, { body: guildWire })
                source.rest.respond(`GET /guilds/${guildId}/channels`, { body: [channelWire] })
                source.rest.respond(`GET /guilds/${guildId}/roles`, { body: [roleWire] })
                source.rest.respond(`GET /guilds/${guildId}/members/${userId}`, { body: memberWire })
                source.rest.respond(`GET /users/${userId}`, { body: memberWire.user })
                source.rest.respond(`GET /channels/${dmId}`, { body: dmWire })
                source.rest.respond(`GET /channels/${channelId}/messages/${messageId}`, { body: messageWire })

                yield* source.ready()
                yield* source.client.guilds.fetch(guildId)
                yield* source.client.channels.fetchAll(guildId)
                yield* source.client.roles.fetchAll(guildId)
                yield* source.client.members.fetch({ guildId, userId })
                yield* source.client.users.fetch(userId)
                yield* source.client.directMessages.fetch(dmId)
                yield* source.client.messages.fetch({ channelId, id: messageId })
                yield* source.emit(
                    "VOICE_STATE_UPDATE",
                    f.voiceState({
                        guild_id: guildId,
                        channel_id: channelId,
                        user_id: userId,
                        connection_id: "private-voice-connection-id",
                        session_id: "private-voice-session-id",
                        member: memberWire,
                    }),
                )
                yield* source.idle()

                // Verify the live client actually populated PII categories before persistence
                const rawExport = source.client.cache.exportSnapshot()
                assert.equal(rawExport.entries.guilds?.length, 1)
                assert.equal(rawExport.entries.channels?.length, 1)
                assert.equal(rawExport.entries.roles?.length, 1)
                assert.equal(rawExport.entries.members?.length, 1)
                assert.equal(rawExport.entries.users?.length, 1)
                assert.equal(rawExport.entries.directMessages?.length, 1)
                assert.equal(rawExport.entries.messages?.length, 1)
                assert.equal(rawExport.entries.voiceStates?.length, 1)

                const { entries: saveLogs, layer: saveLayer } = captureLogs()
                yield* persistCacheSnapshot(source.client, dir).pipe(Effect.provide(saveLayer))
                assert.deepEqual(saveLogs, [])

                // Inspect the file written to disk directly to enforce the privacy boundary
                const files = yield* Effect.promise(() => readdir(dir))
                assert.equal(files.length, 1)
                const rawText = yield* Effect.promise(() => readFile(join(dir, files[0]!), "utf8"))
                for (const secret of [
                    "PrivateMemberUsername",
                    "PrivateMemberNickname",
                    "PrivateDmUser",
                    "Private message body",
                    "private-voice-connection-id",
                    "private-voice-session-id",
                ])
                    assert.equal(rawText.includes(secret), false, `Snapshot file must not contain ${secret}`)

                const parsed = deserializeCacheSnapshot(rawText)
                assert.deepEqual(Object.keys(parsed.entries).sort(), ["channels", "guilds", "roles"])
                assert.equal(parsed.entries.members, undefined)
                assert.equal(parsed.entries.users, undefined)
                assert.equal(parsed.entries.directMessages, undefined)
                assert.equal(parsed.entries.messages, undefined)
                assert.equal(parsed.entries.voiceStates, undefined)
                assert.equal(parsed.entries.emojis, undefined)
                assert.equal(parsed.entries.stickers, undefined)
                assert.deepEqual(parsed.completeRoleGuildIds, [guildId])
                assert.deepEqual(parsed.completeChannelGuildIds, [guildId])

                // Restore into a fresh client with the same token and verify structural data and BigInt fidelity
                const target = yield* createTestClient({
                    token,
                    cache: allCaches,
                    logging: { level: "silent" },
                })
                const { entries: loadLogs, layer: loadLayer } = captureLogs()
                yield* restoreCacheSnapshot(target.client, dir).pipe(Effect.provide(loadLayer))
                assert.deepEqual(loadLogs, [])

                const cachedGuild = yield* target.client.guilds.get(guildId)
                assert.equal(cachedGuild?.id, guildId)
                assert.equal(cachedGuild?.name, "Synthetic Community")

                const cachedChannel = yield* target.client.channels.get(channelId)
                assert.equal(cachedChannel?.id, channelId)
                assert.equal(cachedChannel?.name, "general")
                assert.deepEqual(cachedChannel?.permissionOverwrites, [
                    { id: roleId, type: "role", allow: overwriteAllow, deny: overwriteDeny },
                ])

                const cachedRoles = yield* target.client.roles.getAll(guildId)
                assert.equal(cachedRoles?.length, 1)
                assert.equal(cachedRoles?.[0]?.id, roleId)
                assert.equal(cachedRoles?.[0]?.permissions, rolePermissions)

                assert.equal(yield* target.client.members.get({ guildId, userId }), undefined)
                assert.equal(yield* target.client.users.get(userId), undefined)
                assert.equal(yield* target.client.directMessages.get(dmId), undefined)
                assert.equal(yield* target.client.messages.get({ channelId, id: messageId }), undefined)
                assert.deepEqual(yield* target.client.cache.entries("voiceStates"), [])
            }),
        ),
    )
})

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

test("missing files, corrupt JSON, fingerprint mismatches, stale snapshots and disk errors warn cleanly without failing", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "neonflux-cache-resilience-secret-"))
    t.after(() => rm(dir, { recursive: true, force: true }))

    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const clientA = yield* createTestClient({
                    token,
                    cache: allCaches,
                    logging: { level: "silent" },
                })

                // 1. Missing file warns without failing startup
                const missingLogs = captureLogs()
                yield* restoreCacheSnapshot(clientA.client, dir).pipe(Effect.provide(missingLogs.layer))
                assert.equal(missingLogs.entries.length, 1)
                assert.equal(missingLogs.entries[0]?.level, "Warn")
                assert.equal(String(missingLogs.entries[0]?.message).includes(dir), false)

                // Seed a valid snapshot on disk
                yield* persistCacheSnapshot(clientA.client, dir)
                const files = yield* Effect.promise(() => readdir(dir))
                assert.equal(files.length, 1)
                const snapshotPath = join(dir, files[0]!)
                const validSnapshot = deserializeCacheSnapshot(
                    yield* Effect.promise(() => readFile(snapshotPath, "utf8")),
                )

                // 2. Corrupt JSON warns without leaking file path or file contents
                const secretMarker = "PRIVATE_CORRUPT_CONTENT_MARKER"
                yield* Effect.promise(() => writeFile(snapshotPath, `{broken ${secretMarker}`, "utf8"))
                const corruptLogs = captureLogs()
                yield* restoreCacheSnapshot(clientA.client, dir).pipe(Effect.provide(corruptLogs.layer))
                assert.equal(corruptLogs.entries.length, 1)
                assert.equal(corruptLogs.entries[0]?.level, "Warn")
                assert.equal(JSON.stringify(corruptLogs.entries[0]).includes(dir), false)
                assert.equal(JSON.stringify(corruptLogs.entries[0]).includes(secretMarker), false)

                // 3. Invalid JSON shape (non-object entries) warns cleanly
                yield* Effect.promise(() =>
                    writeFile(snapshotPath, JSON.stringify({ version: 1, entries: null }), "utf8"),
                )
                const shapeLogs = captureLogs()
                yield* restoreCacheSnapshot(clientA.client, dir).pipe(Effect.provide(shapeLogs.layer))
                assert.equal(shapeLogs.entries.length, 1)
                assert.equal(shapeLogs.entries[0]?.level, "Warn")

                // 4. Fingerprint mismatch (snapshot tampered with another client's fingerprint) warns cleanly
                yield* Effect.promise(() =>
                    writeFile(
                        snapshotPath,
                        serializeCacheSnapshot({
                            ...validSnapshot,
                            clientFingerprint: "0".repeat(64),
                        }),
                        "utf8",
                    ),
                )
                const fingerprintLogs = captureLogs()
                yield* restoreCacheSnapshot(clientA.client, dir).pipe(Effect.provide(fingerprintLogs.layer))
                assert.equal(fingerprintLogs.entries.length, 1)
                assert.equal(fingerprintLogs.entries[0]?.level, "Warn")
                assert.match(String(fingerprintLogs.entries[0]?.message), /Warm cache snapshot skipped/)

                // 5. Different bot token uses its own isolated scope file and warns missing instead of loading clientA's data
                const clientB = yield* createTestClient({
                    token: otherToken,
                    cache: allCaches,
                    logging: { level: "silent" },
                })
                const otherTokenLogs = captureLogs()
                yield* restoreCacheSnapshot(clientB.client, dir).pipe(Effect.provide(otherTokenLogs.layer))
                assert.equal(otherTokenLogs.entries.length, 1)
                assert.equal(otherTokenLogs.entries[0]?.level, "Warn")

                // 6. Shard-plan mismatch warns cleanly
                yield* Effect.promise(() =>
                    writeFile(
                        snapshotPath,
                        serializeCacheSnapshot({
                            ...validSnapshot,
                            totalShards: 4,
                            shardIds: [0, 1, 2, 3],
                        }),
                        "utf8",
                    ),
                )
                const shardLogs = captureLogs()
                yield* restoreCacheSnapshot(clientA.client, dir).pipe(Effect.provide(shardLogs.layer))
                assert.equal(shardLogs.entries.length, 1)
                assert.equal(shardLogs.entries[0]?.level, "Warn")
                assert.match(String(shardLogs.entries[0]?.message), /totalShards/)

                // 7. Stale snapshot older than maxAgeMs warns cleanly
                yield* Effect.promise(() =>
                    writeFile(
                        snapshotPath,
                        serializeCacheSnapshot({
                            ...validSnapshot,
                            exportedAt: Date.now() - 7_200_000,
                        }),
                        "utf8",
                    ),
                )
                const staleLogs = captureLogs()
                yield* restoreCacheSnapshot(clientA.client, dir, 3_600_000).pipe(Effect.provide(staleLogs.layer))
                assert.equal(staleLogs.entries.length, 1)
                assert.equal(staleLogs.entries[0]?.level, "Warn")
                assert.match(String(staleLogs.entries[0]?.message), /older than maxAgeMs/)

                // 8. Disk I/O failure (directory path points to a regular file) warns cleanly without leaking path
                const blockerFile = join(dir, "not-a-directory")
                yield* Effect.promise(() => writeFile(blockerFile, "occupied", "utf8"))
                const saveErrLogs = captureLogs()
                yield* persistCacheSnapshot(clientA.client, blockerFile).pipe(Effect.provide(saveErrLogs.layer))
                assert.equal(saveErrLogs.entries.length, 1)
                assert.equal(saveErrLogs.entries[0]?.level, "Warn")
                assert.equal(JSON.stringify(saveErrLogs.entries[0]).includes(blockerFile), false)

                // 9. Closed client warns and does not overwrite a warm snapshot on disk
                yield* Effect.promise(() => writeFile(snapshotPath, serializeCacheSnapshot(validSnapshot), "utf8"))
                yield* clientA.shutdown()
                const closedSaveLogs = captureLogs()
                yield* persistCacheSnapshot(clientA.client, dir).pipe(Effect.provide(closedSaveLogs.layer))
                assert.equal(closedSaveLogs.entries.length, 1)
                assert.equal(closedSaveLogs.entries[0]?.level, "Warn")
                const preserved = yield* Effect.promise(() => readFile(snapshotPath, "utf8"))
                assert.equal(preserved, serializeCacheSnapshot(validSnapshot))
            }),
        ),
    )
})

test("unset snapshot directory is a zero-I/O no-op for restore, persist and sync options", async () => {
    assert.equal(createCacheSnapshotSync(undefined), undefined)
    assert.equal(createCacheSnapshotSync(""), undefined)

    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const testClient = yield* createTestClient({
                    token,
                    cache: allCaches,
                    logging: { level: "silent" },
                })
                const logs = captureLogs()
                yield* restoreCacheSnapshot(testClient.client, undefined).pipe(Effect.provide(logs.layer))
                yield* persistCacheSnapshot(testClient.client, undefined).pipe(Effect.provide(logs.layer))
                assert.deepEqual(logs.entries, [])
            }),
        ),
    )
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
