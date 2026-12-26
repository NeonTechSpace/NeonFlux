import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import type { AutomodRule, ModerationEvaluateRequest, ModerationJoinRequest } from "@neonflux/contracts/moderation"
import { USER_FLAG_SPAMMER } from "@neonflux/contracts/security-guards"
import { Permissions, type Message } from "@neontechspace/fluxerly/effect"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { createBotOptions } from "../src/bot.ts"
import { parseSafetyCommand } from "../src/moderation-command.ts"
import { manageConfirmation, queryCard, settingsCard, settingsChange } from "../src/moderation-format.ts"
import {
    forgetRecentBanName,
    forgetServerSecurityMemory,
    messageFacts,
    recentBanNamesForServer,
    recordRecentBanName,
    rememberMemberName,
} from "../src/protections.ts"
import type { GreetingsStore } from "../src/welcome-store.ts"
import { boundary, platform, token } from "./moderation-fixture.ts"

const FLUXER_EPOCH = 1420070400000n
const snowflakeAt = (ms: number, seq = 1n) => String(((BigInt(ms) - FLUXER_EPOCH) << 22n) | seq)
const commandText = (feature: string, rest: string) => `!${feature} ${rest}`

test("messageFacts extracts forwarded snapshots, @here, attachments, attachment contentHash and joinedAt", async () => {
    const config = { token, serverId: "100" }
    const joinedAtIso = "2026-10-01T10:00:00.000Z"
    const base = {
        id: "500",
        channelId: "200",
        guildId: "100",
        createdAt: "2026-10-01T10:05:00.000Z",
        author: { id: "300", username: "member", isBot: false, isSystem: false },
        member: { joinedAt: joinedAtIso },
        content: "Look at this",
        mentions: [{ id: "401" }],
        mentionRoleIds: ["701"],
        mentionedEveryone: false,
        mentionedHere: true,
        attachments: [{ filename: "drop.exe", contentType: "application/octet-stream", contentHash: "hash-a" }],
        messageSnapshots: [
            {
                content: "Claim free gift here",
                mentionUserIds: ["402", "401"],
                mentionRoleIds: ["702"],
                attachments: [{ filename: "invoice.pdf", contentType: "application/pdf", contentHash: "hash-b" }],
            },
        ],
    } as unknown as Message

    const facts = await Effect.runPromise(messageFacts(config, "create", base))
    assert.equal(facts.content, "Look at this\nClaim free gift here")
    assert.deepEqual(facts.mentionedUserIds, ["401", "402"])
    assert.deepEqual(facts.mentionedRoleIds, ["701", "702"])
    assert.equal(facts.mentionedHere, true)
    assert.equal(facts.hasForward, true)
    assert.equal(facts.joinedAt, Date.parse(joinedAtIso))
    assert.deepEqual(facts.attachments, [
        { filename: "drop.exe", contentType: "application/octet-stream", contentHash: "hash-a" },
        { filename: "invoice.pdf", contentType: "application/pdf", contentHash: "hash-b" },
    ])

    // Image-only scam repeats share the exact same contentHash even with empty text and swapped attachment order
    const imageOne = await Effect.runPromise(
        messageFacts(config, "create", {
            ...base,
            content: "",
            messageSnapshots: [],
            attachments: [
                { filename: "scam1.png", contentHash: "img-hash-2" },
                { filename: "scam2.png", contentHash: "img-hash-1" },
            ],
        } as unknown as Message),
    )
    const imageTwo = await Effect.runPromise(
        messageFacts(config, "create", {
            ...base,
            id: "501",
            content: "   ",
            messageSnapshots: [],
            attachments: [
                { filename: "renamed-a.png", contentHash: "img-hash-1" },
                { filename: "renamed-b.png", contentHash: "img-hash-2" },
            ],
        } as unknown as Message),
    )
    assert.equal(imageOne.hasForward, false)
    assert.equal(imageOne.contentHash, imageTwo.contentHash)

    // Invisible zero-width characters do not evade contentHash matching
    const cleanText = await Effect.runPromise(
        messageFacts(config, "create", {
            ...base,
            content: "Free Nitro Drop",
            attachments: [],
            messageSnapshots: [],
        } as unknown as Message),
    )
    const spoofedText = await Effect.runPromise(
        messageFacts(config, "create", {
            ...base,
            content: "free\u200B   NITRO\u200C drop",
            attachments: [],
            messageSnapshots: [],
        } as unknown as Message),
    )
    assert.equal(cleanText.contentHash, spoofedText.contentHash)
    // Two different stickers are two different messages, and nothing at all has the hash of nothing
    const hashOf = (stickers: { id: string }[]) =>
        Effect.runPromise(
            messageFacts(config, "create", {
                ...base,
                content: "",
                attachments: [],
                messageSnapshots: [],
                stickers,
            } as unknown as Message),
        ).then((facts) => facts.contentHash)
    assert.notEqual(await hashOf([{ id: "1" }]), await hashOf([{ id: "2" }]))
    assert.equal(await hashOf([{ id: "1" }]), await hashOf([{ id: "1" }]))
    assert.equal(await hashOf([]), createHash("sha256").update("").digest("hex"))
})

test("recent-ban name buffer is strictly server-local, expires after 7 days and stays bounded at 200 entries", () => {
    const serverA = "90001",
        serverB = "90002"
    forgetServerSecurityMemory(serverA)
    forgetServerSecurityMemory(serverB)
    const t0 = 1_700_000_000_000
    rememberMemberName(serverA, "10", ["BadRaider", "Raider Display"])
    recordRecentBanName(serverA, "10", undefined, t0)
    assert.deepEqual(recentBanNamesForServer(serverA, t0), ["BadRaider", "Raider Display"])
    assert.deepEqual(recentBanNamesForServer(serverB, t0), [])

    // Unban removes the entry
    forgetRecentBanName(serverA, "10")
    assert.deepEqual(recentBanNamesForServer(serverA, t0), [])

    // The end of a jail forgets the name only while no ban keeps it, and nobody resembles themselves
    recordRecentBanName(serverA, "12", ["Jailed"], t0, "jail")
    assert.deepEqual(recentBanNamesForServer(serverA, t0, "12"), [])
    forgetRecentBanName(serverA, "12", "jail")
    assert.deepEqual(recentBanNamesForServer(serverA, t0), [])
    recordRecentBanName(serverA, "12", ["Jailed"], t0, "jail")
    recordRecentBanName(serverA, "12", undefined, t0)
    forgetRecentBanName(serverA, "12", "jail")
    assert.deepEqual(recentBanNamesForServer(serverA, t0), ["Jailed"])
    forgetRecentBanName(serverA, "12")

    // 7-day TTL expires old entries
    recordRecentBanName(serverA, "11", ["ExpiredRaider"], t0)
    assert.deepEqual(recentBanNamesForServer(serverA, t0 + 7 * 86400000), ["ExpiredRaider"])
    assert.deepEqual(recentBanNamesForServer(serverA, t0 + 7 * 86400000 + 1), [])

    // Cap at 200 entries per server evicts oldest first
    for (let i = 1; i <= 210; i++) recordRecentBanName(serverA, String(1000 + i), [`Raider${i}`], t0 + i)
    const kept = recentBanNamesForServer(serverA, t0 + 300)
    assert.equal(kept.length, 200)
    assert.equal(kept.includes("Raider1"), false)
    assert.equal(kept.includes("Raider10"), false)
    assert.equal(kept.includes("Raider11"), true)
    assert.equal(kept.includes("Raider210"), true)
    forgetServerSecurityMemory(serverA)
    forgetServerSecurityMemory(serverB)
})

test("join protection runs zero user fetches, evaluates alt-guard and ban-evader names, pauses invites and suppresses burst greetings", async () => {
    const f = createFixtures()
    const now = Date.parse("2026-10-01T12:00:00.000Z")
    const joins: ModerationJoinRequest[] = []
    let pauseNextJoin = false
    let burstNextJoin = false
    const b = boundary({
        join: (input) => {
            joins.push(input)
            return Effect.succeed({
                duplicate: false,
                settings: b.current,
                ...(pauseNextJoin ? { pauseInvites: true as const } : {}),
                ...(burstNextJoin ? { burstActive: true as const } : {}),
            })
        },
    })
    Object.assign(b.current, {
        securityEnabled: true,
        securityMode: "enforce",
        joinEnabled: true,
        joinPauseInvites: true,
        altGuardEnabled: true,
        altMinAccountAgeHours: 24,
        altRequireAvatar: true,
        altFlagSpammer: true,
        altBanEvaderNames: true,
        altSuspiciousNames: true,
        altAction: "quarantine",
    })

    let greetingObserves = 0
    const greetings: GreetingsStore = {
        manage: () => Effect.die("unused"),
        query: () => Effect.die("unused"),
        observe: () =>
            Effect.sync(() => {
                greetingObserves++
                return { recorded: false, member: null, admitted: 0 }
            }),
        pending: () => Effect.succeed({ scanAt: now, candidates: [], nextClaimAt: now + 60000 }),
        member: () => Effect.succeed({ member: null }),
        discover: () => Effect.succeed({ scanAt: now, examined: 0, queued: 0 }),
        reserve: () => Effect.die("unused"),
        dispatch: () => Effect.die("unused"),
        outcome: () => Effect.die("unused"),
        defer: () => Effect.die("unused"),
        policy: () => Effect.succeed({ welcome: true, dm: true, goodbye: false, verified: false, rulesOpen: false }),
    }

    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.adjust(`${now} millis`)
                const bot = yield* createTestBot(
                    createBotOptions({ token, serverId: f.ids.guild }, { moderation: b.store, greetings }),
                )
                platform(bot, {
                    botPermissions: Permissions.ManageRoles | Permissions.ModerateMembers | Permissions.ManageGuild,
                })
                let guildFeatures: string[] = ["VERIFIED", "HIDE_OWNER_CROWN"]
                bot.rest.respond(`GET /guilds/${f.ids.guild}`, () => ({
                    body: bot.fixtures.guild({ id: f.ids.guild, features: guildFeatures }),
                }))
                const guildEdits = bot.rest.respond(`PATCH /guilds/${f.ids.guild}`, (request) => {
                    const body = request.body as { features?: string[] }
                    if (body.features) guildFeatures = ["VERIFIED", ...body.features]
                    return { body: bot.fixtures.guild({ id: f.ids.guild, features: guildFeatures }) }
                })
                const userFetches = bot.rest.respond("GET /users/:id", { body: bot.fixtures.user() })
                const banListFetches = bot.rest.respond("GET /guilds/:id/bans", { body: [] })
                yield* bot.ready()
                yield* bot.idle()

                // Member speaks, gets banned -> recorded with 0 REST calls
                const bannedId = snowflakeAt(now - 30 * 86400000, 10n)
                yield* bot.emit(
                    "MESSAGE_CREATE",
                    bot.fixtures.message({
                        author: bot.fixtures.user({ id: bannedId, username: "ShadowRaider" }),
                        content: "hello",
                    }),
                )
                yield* bot.emit("GUILD_BAN_ADD", { guild_id: f.ids.guild, user: bot.fixtures.user({ id: bannedId }) })
                yield* bot.idle()
                assert.equal(banListFetches.requests().length, 0)

                // New suspicious alt joins with lookalike username, young account (2h old), default avatar and spammer flag
                const altId = snowflakeAt(now - 2 * 3600000, 11n)
                bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${altId}`, {
                    body: bot.fixtures.member({
                        user: bot.fixtures.user({
                            id: altId,
                            username: "Shad0wRaider",
                            avatar: null,
                            flags: USER_FLAG_SPAMMER,
                        }),
                        joined_at: new Date(now).toISOString(),
                    }),
                })
                pauseNextJoin = true
                burstNextJoin = true
                yield* bot.emit("GUILD_MEMBER_ADD", {
                    ...bot.fixtures.member({
                        user: bot.fixtures.user({
                            id: altId,
                            username: "Shad0wRaider",
                            avatar: null,
                            flags: USER_FLAG_SPAMMER,
                        }),
                        joined_at: new Date(now).toISOString(),
                    }),
                    guild_id: f.ids.guild,
                })
                yield* bot.idle()

                // Zero user fetches, exact altReasons reported, pauseInvites edits guild preserving HIDE_OWNER_CROWN, greetings suppressed!
                assert.equal(userFetches.requests().length, 0)
                assert.equal(joins.length, 1)
                assert.equal(joins[0]!.pauseInvitesAuthorized, true)
                assert.ok(joins[0]!.altReasons?.includes("Fluxer spammer flag"))
                assert.ok(joins[0]!.altReasons?.includes("Account younger than 24h"))
                assert.ok(joins[0]!.altReasons?.includes("Default avatar"))
                assert.ok(joins[0]!.altReasons?.includes("Name resembles a recently banned or jailed account"))
                assert.equal(guildEdits.requests().length, 1)
                assert.deepEqual((guildEdits.requests()[0]!.body as { features: string[] }).features, [
                    "HIDE_OWNER_CROWN",
                    "INVITES_DISABLED",
                ])
                assert.equal(greetingObserves, 0)

                // Unban forgets the banned name, and a normal non-burst join DOES trigger observeGreetingJoin
                yield* bot.emit("GUILD_BAN_REMOVE", {
                    guild_id: f.ids.guild,
                    user: bot.fixtures.user({ id: bannedId }),
                })
                const cleanId = snowflakeAt(now - 90 * 86400000, 12n)
                bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${cleanId}`, {
                    body: bot.fixtures.member({
                        user: bot.fixtures.user({
                            id: cleanId,
                            username: "Shad0wRaider",
                            avatar: "abc123",
                            flags: 0,
                        }),
                        joined_at: new Date(now + 1000).toISOString(),
                    }),
                })
                pauseNextJoin = false
                burstNextJoin = false
                yield* bot.emit("GUILD_MEMBER_ADD", {
                    ...bot.fixtures.member({
                        user: bot.fixtures.user({
                            id: cleanId,
                            username: "Shad0wRaider",
                            avatar: "abc123",
                            flags: 0,
                        }),
                        joined_at: new Date(now + 1000).toISOString(),
                    }),
                    guild_id: f.ids.guild,
                })
                yield* bot.idle()
                assert.equal(joins.length, 2)
                assert.equal(joins[1]!.altReasons, undefined)
                assert.equal(greetingObserves, 1)
                assert.equal(bot.failures().length, 0)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

for (const altGuardEnabled of [true, false])
    test(`the name of a banned member who was quiet is ${altGuardEnabled ? "read once" : "not read"} while the lookalike check is ${altGuardEnabled ? "on" : "off"}`, async () => {
        const f = createFixtures(),
            moderation = boundary()
        moderation.current.altGuardEnabled = altGuardEnabled
        forgetServerSecurityMemory(f.ids.guild)
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const bot = yield* createTestBot(
                        createBotOptions({ token, serverId: f.ids.guild }, { moderation: moderation.store }),
                    )
                    const reads = bot.rest.respond("GET /users/:id", (request) => ({
                        body: f.user({
                            id: request.path.split("/")[2]!,
                            username: "raidking",
                            global_name: "Raid King",
                        }),
                    }))
                    yield* bot.ready()
                    yield* bot.idle()
                    // Fluxer's ban names the account alone, and it can arrive before the member leaves
                    const ban = (id: string) =>
                        bot
                            .emit("GUILD_BAN_ADD", { guild_id: f.ids.guild, user: { id } } as never)
                            .pipe(Effect.andThen(bot.idle()))
                    yield* ban(f.nextId())
                    assert.equal(reads.requests().length, altGuardEnabled ? 1 : 0)
                    assert.deepEqual(
                        recentBanNamesForServer(f.ids.guild),
                        altGuardEnabled ? ["raidking", "Raid King"] : [],
                    )
                    // A mass ban causes no flood of reads
                    for (let index = 0; index < 60; index++) yield* ban(f.nextId())
                    assert.ok(reads.requests().length <= 30)
                    assert.deepEqual(bot.failures(), [])
                }),
            ),
        )
        forgetServerSecurityMemory(f.ids.guild)
    })

test("new automod rule types, alt-guard and probation commands parse, validate and format cleanly", () => {
    // Automod create: channel-burst, raid-wave, attachments (valid/normalized and invalid)
    const burst = parseSafetyCommand("automod", ["create", "xchan", "channel-burst", "timeout"])
    assert.deepEqual(burst, {
        kind: "manage",
        operation: {
            type: "rule-create",
            rule: {
                name: "xchan",
                type: "channel-burst",
                domainMode: "block",
                enabled: true,
                priority: 0,
                action: "timeout",
                threshold: 4,
                windowSeconds: 15,
                durationSeconds: 600,
                patterns: [],
                channelIds: [],
                exemptChannelIds: [],
                exemptRoleIds: [],
            },
        },
    })
    const wave = parseSafetyCommand("automod", ["create", "wave1", "raid-wave", "delete"])
    assert.equal("kind" in wave && wave.kind === "manage" && wave.operation.type === "rule-create", true)
    if ("kind" in wave && wave.kind === "manage" && wave.operation.type === "rule-create") {
        assert.equal(wave.operation.rule.threshold, 4)
        assert.equal(wave.operation.rule.windowSeconds, 20)
    }
    const attach = parseSafetyCommand("automod", ["create", "files", "attachments", "delete", ".ZIP", "tar"])
    assert.equal("kind" in attach && attach.kind === "manage" && attach.operation.type === "rule-create", true)
    if ("kind" in attach && attach.kind === "manage" && attach.operation.type === "rule-create") {
        assert.deepEqual(attach.operation.rule.patterns, ["zip", "tar"])
    }
    assert.ok("error" in parseSafetyCommand("automod", ["create", "badfiles", "attachments", "delete", "bad!ext"]))

    // Security joins pause-invites
    assert.deepEqual(parseSafetyCommand("security", ["joins", "pause-invites", "on"]), {
        kind: "manage",
        operation: { type: "settings", patch: { joinPauseInvites: true } },
    })
    assert.deepEqual(parseSafetyCommand("security", ["joins", "pause-invites", "off"]), {
        kind: "manage",
        operation: { type: "settings", patch: { joinPauseInvites: false } },
    })

    // Security alt subcommands
    assert.deepEqual(parseSafetyCommand("security", ["alt", "module", "on"]), {
        kind: "manage",
        operation: { type: "settings", patch: { altGuardEnabled: true } },
    })
    assert.deepEqual(parseSafetyCommand("security", ["alt", "age", "0"]), {
        kind: "manage",
        operation: { type: "settings", patch: { altMinAccountAgeHours: 0 } },
    })
    assert.deepEqual(parseSafetyCommand("security", ["alt", "age", "48"]), {
        kind: "manage",
        operation: { type: "settings", patch: { altMinAccountAgeHours: 48 } },
    })
    assert.deepEqual(parseSafetyCommand("security", ["alt", "avatar", "on"]), {
        kind: "manage",
        operation: { type: "settings", patch: { altRequireAvatar: true } },
    })
    assert.deepEqual(parseSafetyCommand("security", ["alt", "spammer", "off"]), {
        kind: "manage",
        operation: { type: "settings", patch: { altFlagSpammer: false } },
    })
    assert.deepEqual(parseSafetyCommand("security", ["alt", "evaders", "on"]), {
        kind: "manage",
        operation: { type: "settings", patch: { altBanEvaderNames: true } },
    })
    assert.deepEqual(parseSafetyCommand("security", ["alt", "names", "off"]), {
        kind: "manage",
        operation: { type: "settings", patch: { altSuspiciousNames: false } },
    })
    assert.deepEqual(parseSafetyCommand("security", ["alt", "action", "jail"]), {
        kind: "manage",
        operation: { type: "settings", patch: { altAction: "jail" } },
    })
    assert.deepEqual(parseSafetyCommand("security", ["alt", "duration", "2h"]), {
        kind: "manage",
        operation: { type: "settings", patch: { altQuarantineSeconds: 7200 } },
    })
    assert.ok("error" in parseSafetyCommand("security", ["alt", "age", "9999"]))
    assert.ok("error" in parseSafetyCommand("security", ["alt", "duration", "10s"]))
    assert.ok("error" in parseSafetyCommand("security", ["alt", "action", "ban"]))

    // Security probation subcommands
    assert.deepEqual(parseSafetyCommand("security", ["probation", "module", "on"]), {
        kind: "manage",
        operation: { type: "settings", patch: { probationEnabled: true } },
    })
    assert.deepEqual(parseSafetyCommand("security", ["probation", "window", "45"]), {
        kind: "manage",
        operation: { type: "settings", patch: { probationMinutes: 45 } },
    })
    assert.deepEqual(parseSafetyCommand("security", ["probation", "links", "off"]), {
        kind: "manage",
        operation: { type: "settings", patch: { probationBlockLinks: false } },
    })
    assert.deepEqual(parseSafetyCommand("security", ["probation", "invites", "on"]), {
        kind: "manage",
        operation: { type: "settings", patch: { probationBlockInvites: true } },
    })
    assert.deepEqual(parseSafetyCommand("security", ["probation", "attachments", "off"]), {
        kind: "manage",
        operation: { type: "settings", patch: { probationBlockAttachments: false } },
    })
    assert.deepEqual(parseSafetyCommand("security", ["probation", "forwards", "on"]), {
        kind: "manage",
        operation: { type: "settings", patch: { probationBlockForwards: true } },
    })
    assert.deepEqual(parseSafetyCommand("security", ["probation", "action", "timeout"]), {
        kind: "manage",
        operation: { type: "settings", patch: { probationAction: "timeout" } },
    })
    assert.deepEqual(parseSafetyCommand("security", ["probation", "duration", "15m"]), {
        kind: "manage",
        operation: { type: "settings", patch: { probationDurationSeconds: 900 } },
    })
    assert.deepEqual(parseSafetyCommand("security", ["probation", "exempt-roles", "<@&123>", "<@&456>"]), {
        kind: "manage",
        operation: { type: "settings", patch: { probationExemptRoleIds: ["123", "456"] } },
    })
    assert.deepEqual(parseSafetyCommand("security", ["probation", "exempt-roles", "none"]), {
        kind: "manage",
        operation: { type: "settings", patch: { probationExemptRoleIds: [] } },
    })
    assert.ok("error" in parseSafetyCommand("security", ["probation", "window", "0"]))
    assert.ok("error" in parseSafetyCommand("security", ["probation", "duration", "48h"]))

    // Formatting of new rule cards, rule changes, settings status and settingsChange
    const sampleRule = (rule: Partial<AutomodRule> & Pick<AutomodRule, "name" | "type">): AutomodRule => ({
        enabled: true,
        priority: 0,
        action: "delete",
        threshold: 4,
        windowSeconds: 15,
        durationSeconds: 600,
        patterns: [],
        domainMode: "block",
        channelIds: [],
        exemptChannelIds: [],
        exemptRoleIds: [],
        ...rule,
    })
    assert.match(
        queryCard({ type: "rule", rule: sampleRule({ name: "xchan", type: "channel-burst" }) }, "automod", commandText)
            .description!,
        /Channel burst rule, on: Deletes the message at 4 channels in 15 seconds/,
    )
    assert.match(
        queryCard(
            { type: "rule", rule: sampleRule({ name: "wave", type: "raid-wave", windowSeconds: 20 }) },
            "automod",
            commandText,
        ).description!,
        /Raid wave rule, on: Deletes the message at 4 accounts posting the same content in 20 seconds/,
    )
    assert.match(
        queryCard(
            { type: "rule", rule: sampleRule({ name: "files", type: "attachments", patterns: ["zip"] }) },
            "automod",
            commandText,
        ).description!,
        /Attachments rule, on: Deletes the message when a message attaches a dangerous file type or `zip`/,
    )
    assert.match(
        manageConfirmation(
            {
                duplicate: false,
                type: "rule",
                rule: sampleRule({ name: "files", type: "attachments", domainMode: "allow", patterns: ["png"] }),
            },
            { type: "rule-update", name: "files", patch: { domainMode: "allow" } },
        ),
        /allows only the listed file extensions/,
    )

    const b = boundary()
    Object.assign(b.current, {
        securityEnabled: true,
        joinEnabled: true,
        joinDefcon2: true,
        joinPauseInvites: true,
        altGuardEnabled: true,
        altAction: "quarantine",
        altQuarantineSeconds: 3600,
        probationEnabled: true,
        probationMinutes: 30,
        probationAction: "delete",
    })
    const card = settingsCard(b.current, "security", commandText)
    assert.match(card.description!, /sets DEFCON 2 and pauses invites/)
    assert.match(card.description!, /Alt guard on \(quarantine 1 hour/)
    assert.match(card.description!, /New-member probation on for 30 minutes \(delete/)
    assert.equal(
        settingsChange({ joinPauseInvites: true }, b.current),
        "An enforced join burst now pauses server invites",
    )
    assert.equal(
        settingsChange({ probationExemptRoleIds: ["999"] }, { ...b.current, probationExemptRoleIds: ["999"] }),
        "New-member probation now skips <@&999>",
    )
})

test("evaluate sends probation joinedAt from cached member and validateReferences checks probationExemptRoleIds", async () => {
    const f = createFixtures()
    const evaluations: ModerationEvaluateRequest[] = []
    const b = boundary({
        evaluate: (input) => {
            evaluations.push(input)
            return Effect.succeed({ duplicate: false, blocked: false })
        },
    })
    b.current.securityEnabled = true
    b.current.probationEnabled = true
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                    createBotOptions({ token, serverId: f.ids.guild }, { moderation: b.store }),
                )
                const p = platform(bot)
                const joinedAtIso = "2026-10-01T11:55:00.000Z"
                bot.rest.respond(`GET /guilds/${f.ids.guild}/members/${p.targetId}`, {
                    body: bot.fixtures.member({
                        user: bot.fixtures.user({ id: p.targetId }),
                        roles: [p.targetRole.id],
                        joined_at: joinedAtIso,
                    }),
                })
                yield* bot.ready()
                yield* bot.emit(
                    "MESSAGE_CREATE",
                    bot.fixtures.message({
                        author: bot.fixtures.user({ id: p.targetId }),
                        content: "https://example.com",
                    }),
                )
                yield* bot.idle()
                assert.equal(evaluations.length, 1)
                assert.equal(evaluations[0]!.joinedAt, Date.parse(joinedAtIso))

                // validateReferences rejects an unknown role ID on !security probation exempt-roles before calling backend manage
                const beforeReplies = p.replies.requests().length
                yield* bot.emit(
                    "MESSAGE_CREATE",
                    bot.fixtures.message({ content: "!security probation exempt-roles <@&999999999999999999>" }),
                )
                yield* bot.idle()
                assert.equal(
                    b.calls.some((call) => call.method === "manage"),
                    false,
                )
                const reply = (p.replies.requests()[beforeReplies]!.body as { content: string }).content
                assert.match(reply, /999999999999999999/)
            }),
        ),
    )
})
