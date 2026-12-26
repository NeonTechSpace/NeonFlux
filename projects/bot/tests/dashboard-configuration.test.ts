import assert from "node:assert/strict"
import { EVENTS_DESCRIPTION_LIMIT } from "@neonflux/contracts/events"
import test from "node:test"
import type * as D from "@neonflux/contracts/dashboard"
import type { EventsContext, EventsDeliveryGrant } from "@neonflux/contracts/events"
import type { PublishingOutcomeRequest } from "@neonflux/contracts/publishing"
import { Permissions } from "@neontechspace/fluxerly/effect"
import { createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Effect, Redacted } from "effect"
import { TestClock } from "effect/testing"
import { analyticsRuntimes } from "../src/analytics-worker.ts"
import { processDashboardConfigurationPass } from "../src/dashboard-configuration.ts"
import { createPrefixReader, forgetPrefix } from "../src/general-settings.ts"
import { helpDeskRuntimes } from "../src/helpdesk-worker.ts"
import { handleEventCardReaction, rememberEventCard } from "../src/event-reactions.ts"
import { processRuntimeReloadPass, reloadServerRuntime } from "../src/runtime-reload.ts"
import { mockBackend } from "./backend-fake.ts"
import { platform, token } from "./moderation-fixture.ts"
import { publishingBoundary } from "./publishing-fixture.ts"
import { shown } from "./shown.ts"

const now = Date.parse("2026-10-05T10:00:00Z")
const scalar: D.DashboardConfigurationOperation[] = [
    { family: "responses", operation: { kind: "custom", operation: { type: "module", enabled: true } } },
    {
        family: "moderation",
        operation: { type: "settings", patch: { manualModerationEnabled: true, staffRoleIds: { cases: [] } } },
    },
    {
        family: "publishing",
        operation: {
            type: "draft-set",
            kind: "template",
            name: "welcome",
            expectedRevision: 1,
            content: { content: "Welcome", embed: { title: "Hello" } },
        },
    },
    { family: "greetings", operation: { type: "settings", claimsPerMinute: 10, retentionDays: 180 } },
    { family: "tickets", operation: { type: "settings", enabled: true, retentionDays: 30 } },
    {
        family: "leveling",
        operation: { type: "settings", expectedRevision: 1, patch: { enabled: true, excludedChannelIds: [] } },
    },
    { family: "milestones", operation: { type: "settings", expectedRevision: 1, enabled: true } },
    { family: "suggestions", operation: { type: "settings", expectedRevision: 1, enabled: true } },
    { family: "cleanup", operation: { type: "module", expectedRevision: 1, enabled: true } },
    { family: "events", operation: { type: "settings", expectedRevision: 1, enabled: true } },
    { family: "schedules", operation: { type: "settings", expectedRevision: 1, enabled: true } },
]

async function run(
    t: test.TestContext,
    input: (
        ids: { user: string; channel: string; role: string; listed: string[] },
        owner: string,
        above: string,
    ) => { operation: D.DashboardConfigurationOperation; native?: D.DashboardConfigurationNativeTarget },
    scenario:
        "valid" | "revoked" | "malformed" | "foreign" | "paused" | "missing-embed" | "public" | "hidden" = "valid",
    channelType?: number,
    listedChannels = 0,
) {
    let listRequests = 0
    const executions: D.DashboardConfigurationExecuteRequest[] = [],
        failures: unknown[] = []
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: Redacted.value(token) }),
                    f = bot.fixtures
                const above = f.nextId()
                const p = platform(bot, {
                    moreRoles: [{ id: above, position: 30 }],
                    actorOwner: false,
                    actorPermissions:
                        scenario === "revoked"
                            ? Permissions.ViewChannel
                            : Permissions.ManageGuild |
                              Permissions.ViewChannel |
                              Permissions.ReadMessageHistory |
                              Permissions.SendMessages,
                    botPermissions:
                        Permissions.ViewChannel |
                        Permissions.SendMessages |
                        Permissions.ReadMessageHistory |
                        Permissions.EmbedLinks |
                        Permissions.ManageRoles |
                        Permissions.ManageMessages,
                    ...(scenario === "missing-embed" ? { channelDeny: Permissions.EmbedLinks } : {}),
                    ...(scenario === "public" ? { everyonePermissions: Permissions.ViewChannel } : {}),
                })
                p.guildRoute.remove()
                bot.rest.respond("GET /guilds/:id", { body: f.guild({ owner_id: p.targetId }) })
                bot.rest.respond(`GET /users/${f.ids.user}`, {
                    body: {
                        ...f.user({ bot: undefined, system: undefined }),
                        bot: scenario === "malformed" ? "false" : undefined,
                    },
                })
                bot.rest.respond(`GET /users/${p.targetId}`, {
                    body: f.user({ id: p.targetId, bot: undefined, system: undefined }),
                })
                if (scenario === "foreign")
                    bot.rest.respond(`GET /channels/${f.ids.channel}`, { body: f.channel({ guild_id: f.nextId() }) })
                if (scenario === "hidden") {
                    const gone = { status: 404, body: { code: "UNKNOWN_CHANNEL", message: "Unknown Channel" } }
                    bot.rest.respond(`GET /channels/${f.ids.channel}`, gone)
                    bot.rest.respond(`GET /guilds/${f.ids.guild}/channels`, { body: [] })
                }
                if (scenario === "paused")
                    bot.rest.respond(`GET /channels/${f.ids.channel}`, {
                        status: 429,
                        headers: { "Retry-After": "300" },
                        body: { retry_after: 300, global: false },
                    })
                if (channelType !== undefined)
                    bot.rest.respond(`GET /channels/${f.ids.channel}`, { body: f.channel({ type: channelType }) })
                // Channels only the server's channel list answers for, as a long list is read
                const listed = Array.from({ length: listedChannels }, () => f.nextId())
                if (listedChannels)
                    bot.rest.respond(`GET /guilds/${f.ids.guild}/channels`, () => {
                        listRequests += 1
                        return { body: listed.map((id) => f.channel({ id })) }
                    })
                const selected = input({ ...f.ids, role: p.targetRole.id, listed }, p.targetId, above)
                const job: D.DashboardConfigurationReadyJob = {
                    ...selected.operation,
                    native: selected.native ?? {},
                    id: "synthetic_configuration_job",
                    actorId: f.ids.user,
                    expectedConfigRevision: 0,
                    state: "queued",
                    createdAt: now,
                    expiresAt: now + 120000,
                }
                mockBackend(t, (call) => {
                    if (call.path === "/dashboard-configuration/ready") return { jobs: [job] }
                    if (call.path === "/dashboard-configuration/fail") {
                        failures.push(call.body)
                        return null
                    }
                    assert.equal(call.path, "/dashboard-configuration/execute")
                    executions.push(call.body as D.DashboardConfigurationExecuteRequest)
                    const { native: _native, ...stored } = job
                    return { job: { ...stored, state: "applied" } }
                })
                yield* processDashboardConfigurationPass(
                    {
                        token,
                        serverId: f.ids.guild,
                        backend: { url: "https://synthetic.invalid", secret: Redacted.make("synthetic") },
                    },
                    bot.client,
                )
                assert.equal(p.replies.requests().length, 0)
                for (const execution of executions) {
                    assert.equal(execution.actor.userId, f.ids.user)
                    assert.equal(execution.actor.isAdministrator, false)
                    assert.equal(execution.actor.isOwner, false)
                    assert.equal(execution.managerAuthorized, true)
                    assert.equal(execution.originServerId, f.ids.guild)
                    assert.equal("messageId" in execution, false)
                    if (selected.native?.ownerId) {
                        assert.equal(execution.context!.actor.userId, p.targetId)
                        assert.equal(execution.context!.actor.isOwner, true)
                        assert.notEqual(execution.context!.actor.userId, execution.actor.userId)
                    }
                }
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
    return { executions, failures, listRequests }
}

test("Dashboard configuration applies all eleven finite families using real Manage community authority", async (t) => {
    for (const operation of scalar)
        await t.test(operation.family, async (st) => {
            const result = await run(st, () => ({ operation }))
            assert.equal(result.executions.length, 1)
            assert.equal(result.failures.length, 0)
        })
})

test("A dashboard private data role change carries the bot's proof that the role exists", async (t) => {
    const result = await run(t, (ids) => ({
        operation: { family: "moderation", operation: { type: "private-role", roleId: ids.role } },
        native: { roleIds: [ids.role] },
    }))
    assert.equal(result.failures.length, 0)
    assert.deepEqual(
        result.executions.map((execution) => execution.references?.map(({ type, exists }) => ({ type, exists }))),
        [[{ type: "role", exists: true }]],
    )
})

test("Dashboard destination configuration preserves separate genuine action owners and rejects revoked or foreign facts", async (t) => {
    for (const family of ["cleanup", "suggestions", "schedules", "events", "milestones"] as const)
        await t.test(family, async (st) => {
            const result = await run(st, (ids, ownerId) => {
                const operation: D.DashboardConfigurationOperation =
                    family === "cleanup"
                        ? {
                              family,
                              operation: {
                                  type: "configure",
                                  channelId: ids.channel,
                                  ownerId,
                                  expectedRevision: 0,
                                  ageMs: 86400000,
                              },
                          }
                        : family === "suggestions"
                          ? {
                                family,
                                operation: { type: "configure", channelId: ids.channel, ownerId, expectedRevision: 1 },
                            }
                          : family === "events"
                            ? {
                                  family,
                                  operation: {
                                      type: "create",
                                      name: "meeting",
                                      title: "Meeting",
                                      channelId: ids.channel,
                                      ownerId,
                                  },
                              }
                            : family === "milestones"
                              ? {
                                    family,
                                    operation: {
                                        type: "configure",
                                        kind: "birthday",
                                        channelId: ids.channel,
                                        expectedRevision: 0,
                                        zone: "Europe/Berlin",
                                        time: "10:00",
                                        fold: "reject",
                                        template: { name: "celebrate", revision: 1 },
                                    },
                                }
                              : {
                                    family,
                                    operation: {
                                        type: "destination",
                                        scheduleNo: 1,
                                        expectedRevision: 1,
                                        channelId: ids.channel,
                                    },
                                }
                return {
                    operation,
                    native: {
                        ...(family === "schedules" || family === "milestones" ? {} : { ownerId }),
                        channelId: ids.channel,
                        hasEmbed: true,
                    },
                }
            })
            assert.equal(result.executions.length, 1)
            assert.equal(result.failures.length, 0)
        })
    for (const scenario of ["revoked", "malformed", "foreign"] as const)
        await t.test(scenario, async (st) => {
            const result = await run(
                st,
                (ids) => ({ operation: scalar[1]!, native: { channelIds: [ids.channel] } }),
                scenario,
            )
            assert.equal(result.executions.length, 0)
            assert.equal(result.failures.length, 1)
        })
    await t.test("protected recovery remains Owner/Admin", async (st) => {
        const result = await run(st, () => ({ operation: scalar[9]!, native: { requiresOwnerAdmin: true } }))
        assert.equal(result.executions.length, 0)
        assert.equal(result.failures.length, 1)
        // The failure names the rule, not a connection or permission problem of the bot
        assert.match(
            JSON.stringify(result.failures[0]),
            /Only the server owner or an Administrator can make this change/,
        )
    })
})

test("A dashboard automod rule may name more than 100 channels, checked with one read of the server's channels", async (t) => {
    const result = await run(
        t,
        (ids) => ({
            operation: {
                family: "moderation",
                operation: {
                    type: "rule-update",
                    name: "links",
                    patch: { channelIds: ids.listed.slice(0, 150), exemptChannelIds: ids.listed.slice(150) },
                },
            },
            native: { channelIds: ids.listed },
        }),
        "valid",
        undefined,
        300,
    )
    assert.equal(result.failures.length, 0)
    assert.equal(result.listRequests, 1)
    assert.equal(result.executions[0]?.references?.filter((reference) => reference.exists).length, 300)
})

test("A dashboard level-up channel must take plain messages, while an excluded XP channel may be a forum", async (t) => {
    const leveling = (channelId: string, levelUp: boolean): D.DashboardConfigurationOperation => ({
        family: "leveling",
        operation: {
            type: "settings",
            expectedRevision: 1,
            patch: levelUp ? { levelUp: { channelId, rewardsOnly: false } } : { excludedChannelIds: [channelId] },
        },
    })
    for (const [name, type, levelUp, applies] of [
        ["text", 0, true, true],
        ["announcement", 5, true, true],
        ["forum", 15, true, false],
        ["media", 16, true, false],
        ["category", 4, true, false],
        ["excluded forum", 15, false, true],
    ] as const)
        await t.test(name, async (st) => {
            const result = await run(
                st,
                (ids) => ({ operation: leveling(ids.channel, levelUp), native: { channelIds: [ids.channel] } }),
                "valid",
                type,
            )
            assert.equal(result.executions.length, applies ? 1 : 0)
            assert.equal(result.failures.length, applies ? 0 : 1)
        })
})

test("A dashboard change that meets a pause Fluxer asked for says to wait, whatever feature it changes", async (t) => {
    const result = await run(
        t,
        (ids) => ({
            operation: {
                family: "commandrules",
                operation: { type: "set", command: "leaderboard", channelIds: [ids.channel], roleIds: [] },
            },
            native: { channelIds: [ids.channel] },
        }),
        "paused",
    )
    assert.equal(result.executions.length, 0)
    assert.equal(
        (result.failures[0] as { reason?: string }).reason,
        "Fluxer makes NeonFlux wait after too many requests. Try again in about 5 minutes",
    )
})

test("A refused dashboard change names the role, the channel or the permission that stands in the way", async (t) => {
    const reason = (result: Awaited<ReturnType<typeof run>>) => {
        assert.equal(result.executions.length, 0)
        assert.equal(result.failures.length, 1)
        return (result.failures[0] as { reason?: string }).reason ?? ""
    }
    await t.test("role above NeonFlux", async (st) => {
        let role = ""
        const result = await run(st, (ids, _owner, above) => {
            role = above
            return {
                operation: {
                    family: "rolepicker",
                    operation: { type: "menu-set", name: "colors", mode: "multi", roleIds: [above] },
                },
                native: { roleIds: [above] },
            }
        })
        assert.equal(reason(result), `Move the NeonFlux role above <@&${role}>`)
    })
    await t.test("greeting channel without Embed links", async (st) => {
        const result = await run(
            st,
            (ids) => ({
                operation: {
                    family: "greetings",
                    operation: { type: "module", route: "welcome", enabled: true },
                },
                native: { channelId: ids.channel, hasEmbed: true },
            }),
            "missing-embed",
        )
        assert.match(reason(result), /^Grant Embed links to the NeonFlux role and allow it in <#\d+>$/)
    })
    await t.test("greeting in a voice channel", async (st) => {
        const result = await run(
            st,
            (ids) => ({
                operation: {
                    family: "greetings",
                    operation: { type: "module", route: "welcome", enabled: true },
                },
                native: { channelId: ids.channel, hasEmbed: false },
            }),
            "valid",
            2,
        )
        assert.match(reason(result), /^<#\d+> does not work for this\. Choose a text or announcement channel$/)
    })
    await t.test("channel NeonFlux cannot see", async (st) => {
        const result = await run(
            st,
            (ids) => ({
                operation: {
                    family: "commandrules",
                    operation: { type: "set", command: "leaderboard", channelIds: [ids.channel], roleIds: [] },
                },
                native: { channelIds: [ids.channel] },
            }),
            "hidden",
        )
        assert.match(reason(result), /^NeonFlux cannot see <#\d+>\. If the channel still exists, allow View channel/)
    })
    // The first alert would turn such a follow off again and be lost
    for (const operation of [
        { family: "youtube", operation: { type: "add", youtubeChannelId: `UC${"a".repeat(22)}`, channelId: "" } },
        { family: "twitch", operation: { type: "add", twitchChannelId: "streamer", channelId: "" } },
        {
            family: "feeds",
            operation: { type: "add", provider: "bluesky", accountId: "pending:news.example.test", channelId: "" },
        },
    ] as const)
        await t.test(`${operation.family} without Embed links`, async (st) => {
            const result = await run(
                st,
                (ids) => ({
                    operation: {
                        ...operation,
                        operation: { ...operation.operation, channelId: ids.channel },
                    } as D.DashboardConfigurationOperation,
                    native: { channelIds: [ids.channel] },
                }),
                "missing-embed",
            )
            assert.match(reason(result), /^Grant Embed links to the NeonFlux role and allow it in <#\d+>$/)
        })
})

test("A dashboard report channel must be a text channel that not everyone can read", async (t) => {
    for (const [name, scenario, type, problem] of [
        ["private", "valid", 0, undefined],
        ["public", "public", 0, /Everyone can read #.+Choose a channel only staff can read/],
        ["forum", "valid", 15, /Choose a text channel of this server/],
    ] as const)
        await t.test(name, async (st) => {
            const result = await run(
                st,
                (ids) => ({
                    operation: {
                        family: "moderation",
                        operation: { type: "settings", patch: { reportChannelId: ids.channel } },
                    },
                    native: { channelIds: [ids.channel] },
                }),
                scenario,
                type,
            )
            assert.equal(result.executions.length, problem ? 0 : 1)
            assert.equal(result.failures.length, problem ? 1 : 0)
            if (problem) assert.match(JSON.stringify(result.failures[0]), problem)
        })
    // Every other channel setting of moderation may stay public
    const logs = await run(
        t,
        (ids) => ({
            operation: { family: "moderation", operation: { type: "settings", patch: { logChannelId: ids.channel } } },
            native: { channelIds: [ids.channel] },
        }),
        "public",
    )
    assert.equal(logs.executions.length, 1)
})

test("A dashboard change refuses a channel of a kind its feature cannot use, in the words chat uses", async (t) => {
    type Case = readonly [
        name: string,
        operation: (channelId: string) => D.DashboardConfigurationOperation,
        type: number,
        problem: string | undefined,
    ]
    const rule: Case[1] = (id) => ({
        family: "commandrules",
        operation: { type: "set", command: "rank", channelIds: [id], roleIds: [] },
    })
    const forum: Case[1] = (channelId) => ({ family: "helpdesk", operation: { type: "forum-add", channelId } })
    const cases: readonly Case[] = [
        ["command rule on a category", rule, 4, "A category does not count, so name the channels in it"],
        ["command rule on a voice channel", rule, 2, undefined],
        ["help desk in a text channel", forum, 0, "Choose a forum or media channel of this server"],
        ["help desk in a forum", forum, 15, undefined],
        [
            "sticky message in a forum",
            (channelId) => ({ family: "sticky", operation: { type: "set", channelId, content: "Hi" } }),
            15,
            "Choose a text or announcement channel of this server",
        ],
        [
            "group cards in a forum",
            (channelId) => ({ family: "lfg", operation: { type: "settings", patch: { channelId } } }),
            15,
            "Choose a text or announcement channel of this server",
        ],
        [
            "group rooms from a voice channel",
            (generatorChannelId) => ({
                family: "lfg",
                operation: { type: "settings", patch: { generatorChannelId } },
            }),
            2,
            undefined,
        ],
        [
            "showcases in a forum",
            (channelId) => ({ family: "showcase", operation: { type: "settings", channelId } }),
            15,
            undefined,
        ],
    ]
    for (const [name, operation, type, problem] of cases)
        await t.test(name, async (st) => {
            const result = await run(
                st,
                (ids) => ({ operation: operation(ids.channel), native: { channelIds: [ids.channel] } }),
                "valid",
                type,
            )
            assert.equal(result.executions.length, problem ? 0 : 1)
            assert.equal((result.failures[0] as { reason?: string } | undefined)?.reason, problem)
        })
})

test("Dashboard civil calendars resolve actual DST folds and reject gaps and caller-authored dates", async (t) => {
    for (const fold of ["earlier", "later", "reject"] as const)
        await t.test(fold, async (st) => {
            const result = await run(st, () => ({
                operation: {
                    family: "events",
                    operation: {
                        type: "calendar",
                        eventNo: 1,
                        expectedRevision: 1,
                        calendar: {
                            localMinute: "2026-10-25T02:30",
                            zone: "Europe/Berlin",
                            fold,
                            recurrence: { type: "none" },
                            durationMinutes: 60,
                        },
                    },
                },
            }))
            if (fold === "reject") {
                assert.equal(result.executions.length, 0)
                assert.equal(result.failures.length, 1)
            } else {
                assert.equal(result.failures.length, 0)
                const calendar = result.executions[0]!.calendar as import("@neonflux/contracts/events").EventsCalendar
                assert.equal(
                    calendar.dates[0]!.startsAt,
                    Date.parse(fold === "earlier" ? "2026-10-25T00:30:00Z" : "2026-10-25T01:30:00Z"),
                )
            }
        })
    await t.test("gap", async (st) => {
        const result = await run(st, (ids) => ({
            operation: {
                family: "schedules",
                operation: {
                    type: "create",
                    name: "meeting",
                    channelId: ids.channel,
                    source: { kind: "template", name: "meeting", revision: 1 },
                    calendar: {
                        localMinute: "2027-03-28T02:30",
                        zone: "Europe/Berlin",
                        fold: "earlier",
                        recurrence: { type: "none" },
                    },
                },
            },
        }))
        assert.equal(result.executions.length, 0)
        assert.equal(result.failures.length, 1)
        assert.match((result.failures[0] as { reason: string }).reason, /does not exist in Europe\/Berlin/)
    })
    await t.test("past start", async (st) => {
        const result = await run(st, () => ({
            operation: {
                family: "events",
                operation: {
                    type: "calendar",
                    eventNo: 1,
                    expectedRevision: 1,
                    calendar: {
                        localMinute: "2020-01-01T10:00",
                        zone: "UTC",
                        fold: "earlier",
                        recurrence: { type: "none" },
                        durationMinutes: 60,
                    },
                },
            },
        }))
        assert.equal((result.failures[0] as { reason: string }).reason, "Choose a start in the future")
    })
    await t.test("caller-authored resolved dates", async (st) => {
        await assert.rejects(
            run(st, () => ({
                operation: {
                    family: "events",
                    operation: {
                        type: "calendar",
                        eventNo: 1,
                        expectedRevision: 1,
                        calendar: {
                            localMinute: "2026-10-25T02:30",
                            zone: "Europe/Berlin",
                            fold: "earlier",
                            recurrence: { type: "none" },
                            durationMinutes: 60,
                            dates: [{ startsAt: 1, endsAt: 2 }],
                        } as D.DashboardEventCalendar,
                    },
                },
            })),
        )
    })
})

test("Dashboard event descriptions preserve the complete domain limit and empty edits while rejecting malformed or oversized jobs", async (t) => {
    for (const type of ["create", "content"] as const)
        for (const description of ["", "x".repeat(EVENTS_DESCRIPTION_LIMIT)])
            await t.test(`${type} ${description.length}`, async (st) => {
                const result = await run(st, (ids, ownerId) => ({
                    operation: {
                        family: "events",
                        operation:
                            type === "create"
                                ? {
                                      type,
                                      name: "meeting",
                                      title: "Meeting",
                                      channelId: ids.channel,
                                      ownerId,
                                      description,
                                  }
                                : { type, eventNo: 1, expectedRevision: 1, title: "Meeting", description },
                    },
                    native: { channelId: ids.channel, ownerId, hasEmbed: true },
                }))
                assert.equal(result.executions.length, 1)
                assert.equal(result.failures.length, 0)
                assert.equal("description" in result.executions[0]!, false)
            })
    for (const description of ["x".repeat(EVENTS_DESCRIPTION_LIMIT + 1), 123])
        await t.test(typeof description === "number" ? "Malformed" : "Over limit", async (st) => {
            await assert.rejects(
                run(st, () => ({
                    operation: {
                        family: "events",
                        operation: {
                            type: "content",
                            eventNo: 1,
                            expectedRevision: 1,
                            title: "Meeting",
                            description: description as string,
                        },
                    },
                })),
            )
        })
})

test("Dashboard native mappings and bot destinations validate scoped roles and exact permission requirements", async (t) => {
    await t.test("leveling hierarchy", async (st) => {
        const result = await run(st, (ids) => ({
            operation: {
                family: "leveling",
                operation: { type: "mappings", expectedMappingRevision: 1, mappings: [{ level: 1, roleId: ids.role }] },
            },
            native: { roleIds: [ids.role] },
        }))
        assert.equal(result.executions.length, 1)
        assert.equal(result.failures.length, 0)
        assert.equal(
            result.executions[0]!.roles!.find((role) => role.roleId === result.executions[0]!.references![0]!.id)!
                .botCanManage,
            true,
        )
    })
    await t.test("greetings bot destination", async (st) => {
        const result = await run(st, (ids) => ({
            operation: {
                family: "greetings",
                operation: {
                    type: "configure",
                    route: "welcome",
                    templateName: "welcome",
                    expectedTemplateRevision: 1,
                    channelId: ids.channel,
                },
            },
            native: { channelId: ids.channel, hasEmbed: true },
        }))
        assert.equal(result.executions.length, 1)
        assert.equal(result.failures.length, 0)
        assert.equal(result.executions[0]!.context!.actor.userId, result.executions[0]!.actorId)
        assert.equal(result.executions[0]!.context!.botAuthorized, true)
    })
    await t.test("missing Embed links", async (st) => {
        const result = await run(
            st,
            (ids, ownerId) => ({
                operation: {
                    family: "suggestions",
                    operation: { type: "configure", channelId: ids.channel, ownerId, expectedRevision: 1 },
                },
                native: { ownerId, channelId: ids.channel, hasEmbed: true },
            }),
            "missing-embed",
        )
        assert.equal(result.executions.length, 0)
        assert.equal(result.failures.length, 1)
    })
})

test("Dashboard event publication binds the job and freshly checks manager independently of action owner before one native send", async (t) => {
    for (const scenario of ["valid", "manager-revoked", "wrong-job"] as const)
        await t.test(scenario, async (st) => {
            await Effect.runPromise(
                Effect.scoped(
                    Effect.gen(function* () {
                        yield* TestClock.setTime(now)
                        const bot = yield* createTestBot({ token: Redacted.value(token) }),
                            f = bot.fixtures
                        const p = platform(bot, {
                            actorOwner: false,
                            actorPermissions:
                                Permissions.ManageGuild | Permissions.ViewChannel | Permissions.SendMessages,
                            botPermissions:
                                Permissions.ViewChannel |
                                Permissions.SendMessages |
                                Permissions.EmbedLinks |
                                Permissions.ReadMessageHistory,
                        })
                        p.guildRoute.remove()
                        bot.rest.respond("GET /guilds/:id", { body: f.guild({ owner_id: p.targetId }) })
                        for (const userId of [f.ids.user, p.targetId])
                            bot.rest.respond(`GET /users/${userId}`, {
                                body: f.user({ id: userId, bot: undefined, system: undefined }),
                            })
                        const job: D.DashboardConfigurationReadyJob = {
                            family: "events",
                            operation: { type: "publish", eventNo: 1, expectedRevision: 2 },
                            native: { channelId: f.ids.channel, hasEmbed: true },
                            id: "synthetic_event_job",
                            actorId: f.ids.user,
                            expectedConfigRevision: 0,
                            state: "queued",
                            createdAt: now,
                            expiresAt: now + 120000,
                        }
                        const sourceJob = scenario === "wrong-job" ? "synthetic_wrong_job" : job.id
                        const grant: EventsDeliveryGrant = {
                            attemptId: "synthetic_event_attempt",
                            postNo: 1,
                            generation: 1,
                            sourceId: sourceJob,
                            actorId: p.targetId,
                            botId: f.ids.bot,
                            action: "send",
                            channelId: f.ids.channel,
                            source: {
                                type: "dashboard-configuration",
                                family: "events",
                                jobId: sourceJob,
                                createdAt: now,
                            },
                            provenance: { type: "event", eventNo: 1, revision: 2 },
                            consumer: { type: "event", eventNo: 1, revision: 2, purpose: "card" },
                            content: { content: "Meeting", embed: { title: "Meeting" } },
                            canonicalContent: { content: "Meeting", embed: { title: "Meeting", color: 0 } },
                            dispatchExpiresAt: now + 180000,
                            nativeDeadlineMs: 5000,
                        }
                        const failures: unknown[] = []
                        mockBackend(st, (call) => {
                            if (call.path === "/dashboard-configuration/ready") return { jobs: [job] }
                            if (call.path === "/dashboard-configuration/fail") {
                                failures.push(call.body)
                                return null
                            }
                            assert.equal(call.path, "/dashboard-configuration/execute")
                            if (scenario === "manager-revoked") {
                                p.rolesRoute.remove()
                                bot.rest.respond("GET /guilds/:id/roles", {
                                    body: p.roles.map((role) =>
                                        role.id === p.actorRole.id ? { ...role, permissions: "0" } : role,
                                    ),
                                })
                            }
                            const { native: _native, ...stored } = job
                            return { job: { ...stored, state: "applied" }, grant }
                        })
                        let dispatches = 0
                        const remote = publishingBoundary({
                            dispatch: (input) => {
                                dispatches++
                                assert.equal(input.dashboardContext!.actorId, f.ids.user)
                                assert.equal(input.dashboardContext!.jobId, job.id)
                                assert.equal(input.dashboardContext!.managerAuthorized, true)
                                assert.equal((input.eventContext as EventsContext).actor.userId, p.targetId)
                                assert.equal((input.eventContext as EventsContext).actor.isOwner, true)
                                return Effect.succeed({
                                    claimed: true,
                                    dispatchExpiresAt: grant.dispatchExpiresAt,
                                    nativeDeadlineMs: 5000,
                                })
                            },
                        })
                        p.replies.remove()
                        const send = bot.rest.respond("POST /channels/:id/messages", {
                            body: f.message({
                                author: f.botUser(),
                                content: "Meeting",
                                embeds: [{ type: "rich", title: "Meeting", color: 0 }],
                            }),
                        })
                        yield* processDashboardConfigurationPass(
                            {
                                token,
                                serverId: f.ids.guild,
                                backend: { url: "https://synthetic.invalid", secret: Redacted.make("synthetic") },
                            },
                            bot.client,
                            remote.store,
                        )
                        assert.equal(send.requests().length, scenario === "valid" ? 1 : 0)
                        assert.equal(dispatches, scenario === "valid" ? 1 : 0)
                        assert.equal(failures.length, scenario === "wrong-job" ? 1 : 0)
                        if (scenario !== "wrong-job") {
                            const outcome = remote.calls.find((call) => call.method === "outcome")!
                                .input as PublishingOutcomeRequest
                            assert.equal(outcome.outcome, scenario === "valid" ? "sent" : "failed")
                        }
                    }),
                ).pipe(Effect.provide(TestClock.layer())),
            )
        })
})

test("A jail setup from the website that is refused in the end removes the role and channel it made", async (t) => {
    for (const terminal of ["conflict", "failed"] as const)
        await t.test(terminal, async (st) => {
            await Effect.runPromise(
                Effect.scoped(
                    Effect.gen(function* () {
                        yield* TestClock.setTime(now)
                        const bot = yield* createTestBot({ token: Redacted.value(token) }),
                            f = bot.fixtures
                        const p = platform(bot, {
                            actorOwner: true,
                            botPermissions: Permissions.ManageRoles | Permissions.ManageChannels,
                        })
                        bot.rest.respond(`GET /users/${f.ids.user}`, {
                            body: f.user({ id: f.ids.user, bot: undefined, system: undefined }),
                        })
                        const createdRoleId = "8801",
                            createdChannelId = "8802"
                        const madeRole = f.role({ id: createdRoleId, name: "Jailed", permissions: "0", position: 1 })
                        bot.rest.respond("POST /guilds/:id/roles", () => {
                            p.roles.push(madeRole)
                            return { body: madeRole }
                        })
                        bot.rest.respond("GET /guilds/:id/channels", { body: [] })
                        bot.rest.respond("POST /guilds/:id/channels", {
                            body: f.channel({ id: createdChannelId, name: "jail", type: 0 }),
                        })
                        const deleteRole = bot.rest.respond(`DELETE /guilds/:id/roles/${createdRoleId}`, {
                            status: 204,
                        })
                        const deleteChannel = bot.rest.respond(`DELETE /channels/${createdChannelId}`, {
                            status: 204,
                        })
                        const job: D.DashboardConfigurationReadyJob = {
                            family: "jail",
                            operation: { type: "setup" },
                            native: {},
                            id: `synthetic_jail_${terminal}`,
                            actorId: f.ids.user,
                            expectedConfigRevision: 0,
                            state: "queued",
                            createdAt: now,
                            expiresAt: now + 120000,
                        }
                        const executedTokens: Array<string | undefined> = []
                        const fails: unknown[] = []
                        mockBackend(st, (call) => {
                            if (call.path === "/dashboard-configuration/ready") return { jobs: [job] }
                            if (call.path === "/dashboard-configuration/claim") {
                                const { native: _n, ...stored } = job
                                return { job: stored, claimToken: `claim-token-${terminal}` }
                            }
                            if (call.path === "/dashboard-configuration/fail") {
                                fails.push(call.body)
                                return null
                            }
                            assert.equal(call.path, "/dashboard-configuration/execute")
                            const body = call.body as { claimToken?: string }
                            executedTokens.push(body.claimToken)
                            const { native: _n, ...stored } = job
                            return { job: { ...stored, state: terminal } }
                        })
                        yield* processDashboardConfigurationPass(
                            {
                                token,
                                serverId: f.ids.guild,
                                backend: { url: "https://synthetic.invalid", secret: Redacted.make("synthetic") },
                            },
                            bot.client,
                        )
                        assert.deepEqual(fails, [])
                        assert.deepEqual(executedTokens, [`claim-token-${terminal}`])
                        assert.equal(deleteRole.requests().length, 1)
                        assert.equal(deleteChannel.requests().length, 1)
                    }),
                ).pipe(Effect.provide(TestClock.layer())),
            )
        })
})

test("A new prefix works at once, and an applied preset forgets the remembered event cards", async (t) => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: Redacted.value(token) }),
                    serverId = bot.fixtures.ids.guild
                let remotePrefix = "!"
                let reads = 0
                const readPrefix = createPrefixReader(
                    {
                        get: () =>
                            Effect.sync(() => {
                                reads++
                                return {
                                    prefix: remotePrefix,
                                    replyStyle: "embed" as const,
                                    revision: reads,
                                    nickname: { nickname: null, revision: 0, result: null },
                                }
                            }),
                    } as never,
                    serverId,
                )
                assert.equal(yield* readPrefix, "!")
                assert.equal(reads, 1)
                // Cached within 30s TTL: does not re-read yet
                remotePrefix = "?"
                assert.equal(yield* readPrefix, "!")
                assert.equal(reads, 1)

                const acks: Array<{ serverId: string; seq: number }> = []
                mockBackend(t, (call) => {
                    if (call.path === "/runtime-reload/pending") return { families: ["general"], seq: 7 }
                    if (call.path === "/runtime-reload/ack") {
                        acks.push(call.body as { serverId: string; seq: number })
                        return { cleared: true }
                    }
                    throw new Error(`Unexpected path: ${call.path}`)
                })
                yield* processRuntimeReloadPass(
                    {
                        token,
                        serverId,
                        backend: { url: "https://synthetic.invalid", secret: Redacted.make("synthetic") },
                    },
                    bot.client,
                )
                assert.deepEqual(acks, [{ serverId, seq: 7 }])
                // Immediately re-reads new prefix with 0ms elapsed
                assert.equal(yield* readPrefix, "?")
                assert.equal(reads, 2)
                forgetPrefix(serverId)

                // reloadServerRuntime("presets") forgets remembered event cards and reloads analytics and help desk
                bot.rest.respond("GET /users/@me", { body: bot.fixtures.botUser() })
                let analyticsReloads = 0,
                    helpDeskReloads = 0
                analyticsRuntimes.set(serverId, {
                    reload: () =>
                        Effect.sync(() => {
                            analyticsReloads++
                        }),
                } as never)
                helpDeskRuntimes.set(serverId, {
                    reload: () =>
                        Effect.sync(() => {
                            helpDeskReloads++
                        }),
                } as never)
                yield* Effect.addFinalizer(() =>
                    Effect.sync(() => {
                        analyticsRuntimes.delete(serverId)
                        helpDeskRuntimes.delete(serverId)
                    }),
                )
                rememberEventCard(bot.client, serverId, {
                    eventNo: 1,
                    revision: 1,
                    cardChannelId: bot.fixtures.ids.channel,
                    messageId: "9901",
                } as never)
                yield* reloadServerRuntime(bot.client, serverId, "presets")
                assert.equal(analyticsReloads, 1)
                assert.equal(helpDeskReloads, 1)
                let cardIndexCalls = 0
                yield* handleEventCardReaction(
                    {
                        work: () =>
                            Effect.sync(() => {
                                cardIndexCalls++
                                return { type: "card-index", cards: [] }
                            }),
                    } as never,
                    serverId,
                    bot.client,
                    {
                        guildId: serverId,
                        channelId: bot.fixtures.ids.channel,
                        id: "9901",
                        userId: bot.fixtures.ids.user,
                        emoji: { name: "✅" },
                    },
                    true,
                )
                assert.equal(cardIndexCalls, 1)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("Track C Commit 2 bot hooks: ticket panel-post nativeFirst/undo/replaced cleanup, temproles settle, events move and publishing resolve", async (t) => {
    // 1. Tickets panel-post: posts message + adds reaction, deletes replacedTicketPanel on applied, and undoes posted message if execute fails
    for (const failExecute of [false, true]) {
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    yield* TestClock.setTime(now)
                    const bot = yield* createTestBot({ token: Redacted.value(token) }),
                        f = bot.fixtures
                    platform(bot, {
                        actorOwner: true,
                        botPermissions:
                            Permissions.ViewChannel |
                            Permissions.SendMessages |
                            Permissions.AddReactions |
                            Permissions.ReadMessageHistory,
                    })
                    bot.rest.respond(`GET /users/${f.ids.user}`, {
                        body: f.user({ id: f.ids.user, bot: undefined, system: undefined }),
                    })
                    const postedId = f.nextId(),
                        oldId = f.nextId()
                    const sends = bot.rest.respond(`POST /channels/${f.ids.channel}/messages`, {
                        body: f.message({ id: postedId, channel_id: f.ids.channel }),
                    })
                    const reacts = bot.rest.respond(
                        `PUT /channels/${f.ids.channel}/messages/${postedId}/reactions/:emoji/@me`,
                        { status: 204 },
                    )
                    const deletedIds: string[] = []
                    bot.rest.respond(`DELETE /channels/${f.ids.channel}/messages/${postedId}`, () => {
                        deletedIds.push(postedId)
                        return { status: 204 }
                    })
                    bot.rest.respond(`DELETE /channels/${f.ids.channel}/messages/${oldId}`, () => {
                        deletedIds.push(oldId)
                        return { status: 204 }
                    })
                    const job: D.DashboardConfigurationReadyJob = {
                        id: `ticket_panel_${failExecute ? "undo" : "ok"}`,
                        family: "tickets",
                        actorId: f.ids.user,
                        expectedConfigRevision: 1,
                        state: "queued",
                        createdAt: now,
                        expiresAt: now + 60000,
                        operation: { type: "panel-post", categoryName: "billing", channelId: f.ids.channel },
                        native: { requiresOwnerAdmin: true, channelIds: [f.ids.channel] },
                    }
                    const { native: _n, ...stored } = job
                    let claimCalled = false
                    const executePayloads: unknown[] = []
                    mockBackend(t, (call) => {
                        if (call.path === "/dashboard-configuration/ready") return { jobs: [job] }
                        if (call.path === "/dashboard-configuration/claim") {
                            claimCalled = true
                            return { job: stored, claimToken: "c".repeat(32), categoryDescription: "Billing help" }
                        }
                        if (call.path === "/dashboard-configuration/execute") {
                            executePayloads.push(call.body)
                            if (failExecute) return { job: { ...stored, state: "conflict" } }
                            return {
                                job: { ...stored, state: "applied" },
                                ticketPanel: {
                                    categoryName: "billing",
                                    channelId: f.ids.channel,
                                    messageId: postedId,
                                    createdAt: now,
                                },
                                replacedTicketPanel: {
                                    categoryName: "billing",
                                    channelId: f.ids.channel,
                                    messageId: oldId,
                                    createdAt: now - 1000,
                                },
                            }
                        }
                        if (call.path === "/dashboard-configuration/fail") return null
                        throw new Error(`Unexpected path: ${call.path}`)
                    })
                    yield* processDashboardConfigurationPass(
                        {
                            token,
                            serverId: f.ids.guild,
                            backend: { url: "https://synthetic.invalid", secret: Redacted.make("secret") },
                        },
                        bot.client,
                    )
                    assert.equal(claimCalled, true)
                    assert.equal(sends.requests().length, 1)
                    assert.match(shown(sends.requests()[0]!.body), /Billing help/)
                    assert.equal(reacts.requests().length, 1)
                    assert.deepEqual((executePayloads[0] as { ticketPanelPost?: unknown }).ticketPanelPost, {
                        channelId: f.ids.channel,
                        messageId: postedId,
                    })
                    // Undo deletes newly posted message on failure; success deletes replacedTicketPanel
                    assert.deepEqual(deletedIds, [failExecute ? postedId : oldId])
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        )
    }

    // 2. Temporary roles add sends temporaryMember proof and triggers settleTemporaryRole immediately
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: Redacted.value(token) }),
                    f = bot.fixtures
                const p = platform(bot, {
                    actorOwner: true,
                    actorPermissions: Permissions.ManageRoles,
                    botPermissions: Permissions.ManageRoles,
                })
                bot.rest.respond(`GET /users/${f.ids.user}`, {
                    body: f.user({ id: f.ids.user, bot: undefined, system: undefined }),
                })
                const job: D.DashboardConfigurationReadyJob = {
                    id: "temp_add_1",
                    family: "temproles",
                    actorId: f.ids.user,
                    expectedConfigRevision: 1,
                    state: "queued",
                    createdAt: now,
                    expiresAt: now + 60000,
                    operation: {
                        type: "add",
                        userId: p.targetId,
                        roleId: p.targetRole.id,
                        durationSeconds: 3600,
                    },
                    native: { requiresManageRoles: true, userId: p.targetId, roleIds: [p.targetRole.id] },
                }
                const { native: _n, ...stored } = job
                const executed: unknown[] = []
                let roleEvaluated = false
                mockBackend(t, (call) => {
                    if (call.path === "/dashboard-configuration/ready") return { jobs: [job] }
                    if (call.path === "/dashboard-configuration/execute") {
                        executed.push(call.body)
                        const joinedAt =
                            (call.body as { temporaryMember?: { joinedAt: string } }).temporaryMember?.joinedAt ??
                            "2020-01-01T00:00:00.000Z"
                        return {
                            job: { ...stored, state: "applied" },
                            temporaryGrant: {
                                grantId: "tg1",
                                userId: p.targetId,
                                roleId: p.targetRole.id,
                                joinedAt,
                                endsAt: now + 3600000,
                                grantedBy: f.ids.user,
                                createdAt: now,
                                updatedAt: now,
                                sourceId: "temp_tg1_1",
                            },
                        }
                    }
                    if (call.path === "/roles/evaluate") {
                        roleEvaluated = true
                        return { status: "noop" }
                    }
                    if (call.path === "/temproles/work") return { type: "ok" }
                    throw new Error(`Unexpected path: ${call.path}`)
                })
                yield* processDashboardConfigurationPass(
                    {
                        token,
                        serverId: f.ids.guild,
                        backend: { url: "https://synthetic.invalid", secret: Redacted.make("secret") },
                    },
                    bot.client,
                )
                assert.equal(executed.length, 1)
                assert.equal(
                    (executed[0] as { temporaryMember?: { userId: string } }).temporaryMember?.userId,
                    p.targetId,
                )
                assert.equal(roleEvaluated, true)
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )

    // 3. Events move resolves future civil date into eventDate and Publishing resolve: "sent" verifies live Fluxer message
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                yield* TestClock.setTime(now)
                const bot = yield* createTestBot({ token: Redacted.value(token) }),
                    f = bot.fixtures
                platform(bot, {
                    actorOwner: true,
                    botPermissions: Permissions.ViewChannel | Permissions.ReadMessageHistory | Permissions.SendMessages,
                })
                bot.rest.respond(`GET /users/${f.ids.user}`, {
                    body: f.user({ id: f.ids.user, bot: undefined, system: undefined }),
                })
                const existingMsgId = f.nextId()
                bot.rest.respond(`GET /channels/${f.ids.channel}/messages/${existingMsgId}`, {
                    body: f.message({
                        id: existingMsgId,
                        channel_id: f.ids.channel,
                        author: f.botUser(),
                        content: "Confirmed live post",
                    }),
                })
                const moveJob: D.DashboardConfigurationReadyJob = {
                    id: "event_move_1",
                    family: "events",
                    actorId: f.ids.user,
                    expectedConfigRevision: 1,
                    state: "queued",
                    createdAt: now,
                    expiresAt: now + 60000,
                    operation: {
                        type: "move",
                        eventNo: 1,
                        expectedRevision: 1,
                        occurrenceNo: 1,
                        localMinute: "2026-10-10T15:00",
                        fold: "reject",
                    },
                    native: {
                        requiresOwnerAdmin: true,
                        channelId: f.ids.channel,
                        eventMove: { zone: "UTC", durationMinutes: 60 },
                    },
                }
                const resolveJob: D.DashboardConfigurationReadyJob = {
                    id: "pub_resolve_1",
                    family: "publishing",
                    actorId: f.ids.user,
                    expectedConfigRevision: 1,
                    state: "queued",
                    createdAt: now,
                    expiresAt: now + 60000,
                    operation: {
                        type: "resolve",
                        postNo: 1,
                        expectedGeneration: 1,
                        outcome: "sent",
                        messageId: existingMsgId,
                    },
                    native: {
                        requiresOwnerAdmin: true,
                        publishingPost: { channelId: f.ids.channel, messageId: existingMsgId, botId: f.ids.bot },
                    },
                }
                const { native: _mn, ...storedMove } = moveJob
                const { native: _rn, ...storedResolve } = resolveJob
                const executed: Array<Record<string, unknown>> = []
                mockBackend(t, (call) => {
                    if (call.path === "/dashboard-configuration/ready") return { jobs: [moveJob, resolveJob] }
                    if (call.path === "/dashboard-configuration/execute") {
                        const body = call.body as Record<string, unknown>
                        executed.push(body)
                        const stored = body.jobId === "event_move_1" ? storedMove : storedResolve
                        return { job: { ...stored, state: "applied" } }
                    }
                    throw new Error(`Unexpected path: ${call.path}`)
                })
                yield* processDashboardConfigurationPass(
                    {
                        token,
                        serverId: f.ids.guild,
                        backend: { url: "https://synthetic.invalid", secret: Redacted.make("secret") },
                    },
                    bot.client,
                )
                assert.equal(executed.length, 2)
                assert.equal((executed[0]!.eventDate as { localMinute: string }).localMinute, "2026-10-10T15:00")
                assert.equal((executed[1]!.verifiedPublishing as { messageId: string }).messageId, existingMsgId)
                assert.deepEqual((executed[1]!.verifiedPublishing as { content: unknown }).content, {
                    content: "Confirmed live post",
                })
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("Ticket panel-post fences ambiguous execute timeout with /fail before /claim, preserves applied/queued messages, and deletes on confirmed failed or definite 4xx", async (t) => {
    for (const scenario of [
        "ambiguous-applied",
        "ambiguous-fenced-failed",
        "ambiguous-fail-response-lost",
        "ambiguous-still-queued",
        "definite-4xx",
    ] as const) {
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    yield* TestClock.setTime(now)
                    const bot = yield* createTestBot({ token: Redacted.value(token) }),
                        f = bot.fixtures
                    platform(bot, {
                        actorOwner: true,
                        botPermissions:
                            Permissions.ViewChannel |
                            Permissions.SendMessages |
                            Permissions.AddReactions |
                            Permissions.ReadMessageHistory,
                    })
                    bot.rest.respond(`GET /users/${f.ids.user}`, {
                        body: f.user({ id: f.ids.user, bot: undefined, system: undefined }),
                    })
                    const postedId = f.nextId()
                    bot.rest.respond(`POST /channels/${f.ids.channel}/messages`, {
                        body: f.message({ id: postedId, channel_id: f.ids.channel }),
                    })
                    bot.rest.respond(`PUT /channels/${f.ids.channel}/messages/${postedId}/reactions/:emoji/@me`, {
                        status: 204,
                    })
                    const deletedIds: string[] = []
                    bot.rest.respond(`DELETE /channels/${f.ids.channel}/messages/${postedId}`, () => {
                        deletedIds.push(postedId)
                        return { status: 204 }
                    })
                    const job: D.DashboardConfigurationReadyJob = {
                        id: `ticket_panel_${scenario}`,
                        family: "tickets",
                        actorId: f.ids.user,
                        expectedConfigRevision: 1,
                        state: "queued",
                        createdAt: now,
                        expiresAt: now + 60000,
                        operation: { type: "panel-post", categoryName: "billing", channelId: f.ids.channel },
                        native: { requiresOwnerAdmin: true, channelIds: [f.ids.channel] },
                    }
                    const { native: _n, ...stored } = job
                    let claimCount = 0
                    const callOrder: string[] = []
                    let persistedState: "queued" | "applied" | "failed" = "queued"
                    mockBackend(t, (call) => {
                        callOrder.push(call.path)
                        if (call.path === "/dashboard-configuration/ready") return { jobs: [job] }
                        if (call.path === "/dashboard-configuration/claim") {
                            claimCount++
                            if (claimCount === 1)
                                return { job: stored, claimToken: "c".repeat(32), categoryDescription: "Billing help" }
                            return { job: { ...stored, state: persistedState } }
                        }
                        if (call.path === "/dashboard-configuration/execute") {
                            if (scenario === "definite-4xx")
                                return Response.json({ error: "Conflict" }, { status: 409 })
                            if (scenario === "ambiguous-applied") persistedState = "applied"
                            throw new Error("Synthetic transport timeout after commit")
                        }
                        if (call.path === "/dashboard-configuration/fail") {
                            if (
                                (scenario === "ambiguous-fenced-failed" ||
                                    scenario === "ambiguous-fail-response-lost") &&
                                persistedState === "queued"
                            )
                                persistedState = "failed"
                            if (scenario === "ambiguous-fail-response-lost")
                                throw new Error("Synthetic lost /fail response after commit")
                            return null
                        }
                        throw new Error(`Unexpected path: ${call.path}`)
                    })
                    yield* processDashboardConfigurationPass(
                        {
                            token,
                            serverId: f.ids.guild,
                            backend: { url: "https://synthetic.invalid", secret: Redacted.make("secret") },
                        },
                        bot.client,
                    )
                    if (scenario === "ambiguous-applied") {
                        assert.equal(
                            claimCount,
                            2,
                            "Must check durable state via /claim after single /fail on ambiguous error",
                        )
                        assert.deepEqual(callOrder, [
                            "/dashboard-configuration/ready",
                            "/dashboard-configuration/claim",
                            "/dashboard-configuration/execute",
                            "/dashboard-configuration/fail",
                            "/dashboard-configuration/claim",
                        ])
                        assert.deepEqual(
                            deletedIds,
                            [],
                            "Must NOT delete bound ticket panel message when already applied",
                        )
                    } else if (scenario === "ambiguous-fenced-failed" || scenario === "ambiguous-fail-response-lost") {
                        assert.equal(claimCount, 2)
                        assert.deepEqual(callOrder, [
                            "/dashboard-configuration/ready",
                            "/dashboard-configuration/claim",
                            "/dashboard-configuration/execute",
                            "/dashboard-configuration/fail",
                            "/dashboard-configuration/claim",
                        ])
                        assert.deepEqual(
                            deletedIds,
                            [postedId],
                            "Must delete uncommitted panel message once /claim confirms terminal failed state even if /fail response was lost",
                        )
                    } else if (scenario === "ambiguous-still-queued") {
                        assert.equal(claimCount, 2)
                        assert.deepEqual(
                            callOrder,
                            [
                                "/dashboard-configuration/ready",
                                "/dashboard-configuration/claim",
                                "/dashboard-configuration/execute",
                                "/dashboard-configuration/fail",
                                "/dashboard-configuration/claim",
                            ],
                            "Must NOT issue a second /fail after /claim reports queued",
                        )
                        assert.deepEqual(
                            deletedIds,
                            [],
                            "Must NOT delete panel message if /claim still reports queued (in-flight execute could still commit)",
                        )
                    } else {
                        assert.equal(claimCount, 1, "Definite 4xx runs undo directly without extra /claim")
                        assert.deepEqual(callOrder, [
                            "/dashboard-configuration/ready",
                            "/dashboard-configuration/claim",
                            "/dashboard-configuration/execute",
                            "/dashboard-configuration/fail",
                        ])
                        assert.deepEqual(
                            deletedIds,
                            [postedId],
                            "Definite 4xx deletes uncommitted ticket panel message",
                        )
                    }
                }),
            ).pipe(Effect.provide(TestClock.layer())),
        )
    }
})
