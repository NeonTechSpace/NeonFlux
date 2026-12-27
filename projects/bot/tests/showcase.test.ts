import assert from "node:assert/strict"
import test from "node:test"
import type { ProfileManageRequest, ProfileShowRequest, ProfileState } from "@neonflux/contracts/profiles"
import {
    canonicalPublishingContent,
    type PublishingContent,
    type PublishingGrant,
} from "@neonflux/contracts/publishing-base"
import type {
    Showcase,
    ShowcaseCompleteRequest,
    ShowcaseJob,
    ShowcaseListRequest,
    ShowcaseManageRequest,
    ShowcaseMemberOperation,
    ShowcaseStartRequest,
    ShowcaseStartResult,
    ShowcaseState,
} from "@neonflux/contracts/showcases"
import { parseServerScope } from "@neonflux/contracts/service"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Permissions } from "@neontechspace/fluxerly/effect"
import { Clock, Effect, Redacted } from "effect"
import { TestClock } from "effect/testing"
import { createBotOptions } from "../src/bot.ts"
import type { ProfileStore } from "../src/profile-store.ts"
import type { ShowcaseStore } from "../src/showcase-store.ts"
import { parseShowcaseCommand } from "../src/showcase-command.ts"
import { parseProfileCommand } from "../src/profile-command.ts"
import { performPublishingGrant } from "../src/publishing.ts"
import { processShowcasePass } from "../src/showcase-worker.ts"
import { fakeClient, quietSignal } from "./backend-fake.ts"
import { platform, token } from "./moderation-fixture.ts"
import { publishingBoundary } from "./publishing-fixture.ts"
import { shown } from "./shown.ts"

const access = { allowRoleIds: [], blockRoleIds: [], allowUserIds: [], blockUserIds: [] }
// An in-memory showcase boundary that answers start with the given result and keeps what the bot sent
function showcaseBoundary(
    jobs: ShowcaseJob[],
    start: (input: ShowcaseStartRequest) => Omit<ShowcaseStartResult, "job">,
    listed: Showcase[] = [],
) {
    const started: ShowcaseStartRequest[] = [],
        completed: ShowcaseCompleteRequest[] = [],
        manages: ShowcaseManageRequest[] = [],
        lists: ShowcaseListRequest[] = []
    const state: Omit<ShowcaseState, "revision"> & { revision: number } = {
        revision: 0,
        settings: { enabled: false, channelId: null, maxPerMember: null, intervalMinutes: null },
        access,
    }
    const store: ShowcaseStore = {
        manage: (input) =>
            Effect.sync(() => {
                manages.push(structuredClone(input))
                if (input.operation.type === "settings") {
                    const { type, ...patch } = input.operation
                    Object.assign(state.settings, patch)
                }
                state.revision++
                return structuredClone(state)
            }),
        settings: () => Effect.sync(() => structuredClone(state)),
        list: (input) =>
            Effect.sync(() => {
                lists.push(input)
                return { showcases: input.beforeNo ? [] : listed, more: listed.length > 0 && !input.beforeNo }
            }),
        ready: () =>
            Effect.sync(() => ({
                jobs: jobs.splice(0),
                ...(state.settings.channelId ? { channelId: state.settings.channelId } : {}),
            })),
        start: (input) =>
            Effect.sync(() => {
                started.push(structuredClone(input))
                return {
                    job: {
                        id: input.jobId,
                        actorId: input.actorId,
                        operation: { type: "delete", showcaseNo: 1 },
                        state: "queued",
                        createdAt: 0,
                        expiresAt: Number.MAX_SAFE_INTEGER,
                    },
                    ...start(input),
                }
            }),
        complete: (input) =>
            Effect.sync(() => {
                completed.push(structuredClone(input))
                return {
                    job: {
                        id: input.jobId,
                        actorId: "1",
                        operation: { type: "delete", showcaseNo: 1 },
                        state: "applied",
                        createdAt: 0,
                        expiresAt: 1,
                    },
                }
            }),
        fail: () => Effect.succeed(null),
    }
    return { store, started, completed, manages, lists, state }
}
const queued = (actorId: string, operation: ShowcaseMemberOperation): ShowcaseJob => ({
    id: "synthetic_showcase_job",
    actorId,
    operation,
    state: "queued",
    createdAt: 0,
    expiresAt: Number.MAX_SAFE_INTEGER,
})

test("Showcase and profile commands parse their settings and keep list and show public", () => {
    assert.deepEqual(parseShowcaseCommand(["interval", "2h"]), {
        type: "change",
        operation: { type: "settings", intervalMinutes: 120 },
    })
    assert.deepEqual(parseShowcaseCommand(["limit", "51"]), {
        error: "Use !showcase limit with 1 to 50 showcases per member, or none",
    })
    assert.deepEqual(parseShowcaseCommand(["access", "block", "role", "<@&123456789012345678>"]), {
        type: "change",
        operation: { type: "access-add", list: "block", kind: "role", ids: ["123456789012345678"] },
    })
    assert.deepEqual(parseProfileCommand(["<@123456789012345678>"]), { type: "show", userId: "123456789012345678" })
    assert.deepEqual(parseProfileCommand(["cooldown", "5m"]), {
        type: "change",
        operation: { type: "settings", cooldownSeconds: 300 },
    })
    assert.deepEqual(parseShowcaseCommand(["interval", "1H30M"]), {
        type: "change",
        operation: { type: "settings", intervalMinutes: 90 },
    })
    assert.ok("error" in parseShowcaseCommand(["interval", "90s"]))
    assert.deepEqual(parseProfileCommand(["cooldown", "1m30S"]), {
        type: "change",
        operation: { type: "settings", cooldownSeconds: 90 },
    })
    assert.deepEqual(parseProfileCommand(["cooldown", "45"]), {
        type: "change",
        operation: { type: "settings", cooldownSeconds: 45 },
    })
    assert.deepEqual(parseProfileCommand(["cooldown", "2h"]), {
        error: "Use !profile cooldown with 1 second to 1 hour, such as 30s or 5m, or none",
    })
    assert.deepEqual(parseShowcaseCommand(["access", "allowed"]), { type: "access-list", list: "allow", next: false })
    assert.deepEqual(parseProfileCommand(["access", "Blocked", "next"]), {
        type: "access-list",
        list: "block",
        next: true,
    })
    assert.deepEqual(parseProfileCommand(["access", "blocked", "2"]), {
        error: "Use !profile access, access allowed|blocked [next], or access allow|block|unallow|unblock role|user followed by mentions or IDs",
    })
})

test("Access cards show counts with one hint, and access allowed or blocked lists roles and then members 10 at a time", async () => {
    const b = showcaseBoundary([], () => ({})),
        serverId = createFixtures().ids.guild
    const ids = (list: number, count: number) =>
        Array.from({ length: count }, (_, index) => String(1300000000000000000n + BigInt(list * 1000 + index)))
    const profile: ProfileState = {
        revision: 0,
        settings: { enabled: true, cooldownSeconds: null },
        access: { allowRoleIds: [], allowUserIds: [], blockRoleIds: ids(1, 100), blockUserIds: ids(2, 100) },
    }
    const profiles = { settings: () => Effect.sync(() => structuredClone(profile)) } as unknown as ProfileStore
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const runtime = yield* createTestBot(
                        createBotOptions({ token, serverId }, { showcases: b.store, profiles }),
                    ),
                    f = runtime.fixtures
                const p = platform(runtime, { actorOwner: false, actorPermissions: Permissions.ManageGuild })
                runtime.rest.respond("GET /guilds/:id/roles", {
                    body: [...p.roles, ...ids(1, 100).map((id) => f.role({ id }))],
                })
                yield* runtime.ready()
                const send = (content: string) =>
                    runtime.emit("MESSAGE_CREATE", f.message({ content })).pipe(Effect.andThen(runtime.idle()))
                const last = () => {
                    const body = p.replies.requests().at(-1)!.body as { content?: string; embeds?: object[] }
                    return body.content ?? body.embeds![0]
                }
                const color = 0x5560e6,
                    footer = { text: "A block always wins over an allow" }
                // Empty lists need no hint
                yield* send("!showcase access")
                assert.deepEqual(last(), {
                    color,
                    title: "Showcase access",
                    fields: [
                        { name: "Who can use it", value: "Every member who is not blocked" },
                        { name: "Allowed", value: "None" },
                        { name: "Blocked", value: "None" },
                    ],
                    footer,
                })
                yield* send("!showcase access allowed")
                assert.deepEqual(last(), {
                    color,
                    title: "Showcase allow list",
                    description: "Nobody is on the allow list, so every member who is not blocked can use it",
                })
                yield* send("!showcase access allowed next")
                assert.equal(
                    last(),
                    "There is no next page to show. Send !showcase access allowed to start the list again",
                )
                // Full block lists of 100 roles and 100 members show only their counts
                yield* send("!profile access")
                assert.deepEqual(last(), {
                    color,
                    title: "Profile access",
                    description: "List them with `!profile access allowed` or `!profile access blocked`",
                    fields: [
                        { name: "Who can use it", value: "Every member who is not blocked" },
                        { name: "Allowed", value: "None" },
                        { name: "Blocked", value: "100 roles, 100 members" },
                    ],
                    footer,
                })
                const page = (field: "Roles" | "Members", list: number, from: number, next: boolean) => ({
                    color,
                    title: "Profile block list",
                    fields: [
                        {
                            name: field,
                            value: ids(list, from + 10)
                                .slice(from)
                                .map((id) => (field === "Roles" ? `<@&${id}>` : `<@${id}>`))
                                .join(", "),
                        },
                        ...(next ? [{ name: "Next", value: "`!profile access blocked next`" }] : []),
                    ],
                    footer: { text: "100 roles, 100 members" },
                })
                yield* send("!profile access blocked")
                assert.deepEqual(last(), page("Roles", 1, 0, true))
                for (let next = 2; next <= 11; next++) yield* send("!profile access blocked next")
                // The eleventh page is the first with members, and the twentieth is the last
                assert.deepEqual(last(), page("Members", 2, 0, true))
                for (let next = 12; next <= 20; next++) yield* send("!profile access blocked next")
                assert.deepEqual(last(), page("Members", 2, 90, false))
                assert.equal(
                    p.replies
                        .requests()
                        .every(
                            (row) =>
                                (row.body as { allowed_mentions?: { parse?: unknown[] } }).allowed_mentions?.parse
                                    ?.length === 0,
                        ),
                    true,
                )
                assert.equal(runtime.failures().length, 0)
            }),
        ),
    )
})

test("A showcase grant posts as the bot without mentions, names the fix when the bot cannot post and is never sent twice", async (t) => {
    for (const scenario of ["sent", "no-send"] as const)
        await t.test(scenario, async () => {
            await Effect.runPromise(
                Effect.scoped(
                    Effect.gen(function* () {
                        const bot = yield* createTestBot({ token: "synthetic-showcase-token" }),
                            f = bot.fixtures
                        const p = platform(bot, {
                            actorOwner: false,
                            actorPermissions: 0n,
                            botPermissions:
                                scenario === "sent"
                                    ? Permissions.Administrator
                                    : Permissions.ViewChannel | Permissions.EmbedLinks,
                        })
                        const now = yield* Clock.currentTimeMillis,
                            content: PublishingContent = {
                                content: "",
                                embed: { title: "My game", description: "Text", author: { name: "Member" } },
                            }
                        const grant: PublishingGrant = {
                            attemptId: "synthetic_showcase_attempt",
                            postNo: 1,
                            generation: 1,
                            sourceId: "showcase_synthetic_showcase_job",
                            actorId: f.ids.bot,
                            botId: f.ids.bot,
                            action: "send",
                            channelId: f.ids.channel,
                            source: { type: "showcase", jobId: "synthetic_showcase_job", createdAt: now },
                            provenance: { type: "showcase", showcaseNo: 1 },
                            content,
                            canonicalContent: canonicalPublishingContent(content),
                            dispatchExpiresAt: now + 120000,
                            nativeDeadlineMs: 5000,
                        }
                        p.replies.remove()
                        const send = bot.rest.respond("POST /channels/:id/messages", {
                            body: f.message({
                                id: f.nextId(),
                                channel_id: f.ids.channel,
                                author: f.botUser(),
                                content: "",
                                embeds: [{ type: "rich", ...content.embed }],
                            }),
                        })
                        let granted = true
                        const b = showcaseBoundary(
                            [
                                queued(f.ids.user, { type: "create", title: "My game", text: "Text", links: [] }),
                                queued(f.ids.user, { type: "create", title: "My game", text: "Text", links: [] }),
                            ],
                            () => (granted ? ((granted = false), { grant }) : {}),
                        )
                        const remote = publishingBoundary({
                            dispatch: () =>
                                Effect.succeed({
                                    claimed: true,
                                    dispatchExpiresAt: grant.dispatchExpiresAt,
                                    nativeDeadlineMs: 5000 as const,
                                }),
                        })
                        yield* processShowcasePass(b.store, remote.store, f.ids.guild, bot.client)
                        // The member was read fresh, and the second time the request was already decided, so nothing was sent again
                        assert.deepEqual(
                            b.started.map((row) => [row.member.userId, row.member.botId, row.member.isBot]),
                            [
                                [f.ids.user, f.ids.bot, false],
                                [f.ids.user, f.ids.bot, false],
                            ],
                        )
                        if (scenario === "sent") {
                            assert.equal(send.requests().length, 1)
                            assert.deepEqual(
                                (send.requests()[0]!.body as { allowed_mentions: unknown }).allowed_mentions,
                                { parse: [], users: [], roles: [], replied_user: false },
                            )
                            assert.deepEqual(b.completed, [{ serverId: f.ids.guild, jobId: "synthetic_showcase_job" }])
                        } else {
                            assert.equal(send.requests().length, 0)
                            assert.deepEqual(b.completed, [
                                {
                                    serverId: f.ids.guild,
                                    jobId: "synthetic_showcase_job",
                                    fix: "Grant View channel, Send messages and Embed links to the NeonFlux role",
                                },
                            ])
                        }
                    }),
                ),
            )
        })
})

test("A showcase whose picture became a file can still be edited, and one whose text someone changed cannot", async (t) => {
    const cases = {
        "the picture is a file": { attached: true, text: "Text", edited: true },
        "the picture is gone without a file": { attached: false, text: "Text", edited: false },
        "the text is another": { attached: true, text: "Other", edited: false },
    }
    const image = { url: "https://example.org/shot.png" }
    // How a showcase looks in a channel, and as a post in a gallery, where the embed held nothing but the picture
    const layouts = {
        "an embed": (text: string): PublishingContent => ({
            content: "",
            embed: { title: "My game", description: text, author: { name: "Member" }, image },
        }),
        "a plain message": (text: string): PublishingContent => ({ content: text, embed: { image } }),
    }
    const scenarios = Object.entries(layouts).flatMap(([layout, write]) =>
        Object.entries(cases).map(([name, scenario]) => [`${layout}, ${name}`, { ...scenario, write }] as const),
    )
    for (const [name, { attached, text, edited, write }] of scenarios)
        await t.test(name, async () => {
            await Effect.runPromise(
                Effect.scoped(
                    Effect.gen(function* () {
                        const bot = yield* createTestBot({ token: "synthetic-showcase-token" }),
                            f = bot.fixtures
                        platform(bot, { actorOwner: false, actorPermissions: 0n })
                        const now = yield* Clock.currentTimeMillis,
                            messageId = f.nextId(),
                            content = write("New")
                        const shown = (
                            value: { content: string; embed?: object },
                            attachments: ReturnType<typeof f.attachment>[] = [],
                        ) => ({
                            body: f.message({
                                id: messageId,
                                channel_id: f.ids.channel,
                                author: f.botUser(),
                                content: value.content,
                                attachments,
                                embeds:
                                    value.embed && Object.keys(value.embed).length
                                        ? [{ type: "rich", ...value.embed }]
                                        : [],
                            }),
                        })
                        const before = write(text),
                            { image: _, ...pictureless } = before.embed!
                        bot.rest.respond(
                            `GET /channels/${f.ids.channel}/messages/${messageId}`,
                            shown({ ...before, embed: pictureless }, attached ? [f.attachment()] : []),
                        )
                        const edits = bot.rest.respond(
                            `PATCH /channels/${f.ids.channel}/messages/${messageId}`,
                            shown(content),
                        )
                        const remote = publishingBoundary({
                            dispatch: () =>
                                Effect.succeed({
                                    claimed: true,
                                    dispatchExpiresAt: now + 120000,
                                    nativeDeadlineMs: 5000 as const,
                                }),
                        })
                        const result = yield* performPublishingGrant(remote.store, f.ids.guild, f.ids.bot, bot.client, {
                            attemptId: "synthetic_showcase_edit",
                            postNo: 1,
                            generation: 2,
                            sourceId: "showcase_synthetic_showcase_job",
                            actorId: f.ids.bot,
                            botId: f.ids.bot,
                            action: "edit",
                            channelId: f.ids.channel,
                            messageId,
                            expectedContent: canonicalPublishingContent(write("Text")),
                            source: { type: "showcase", jobId: "synthetic_showcase_job", createdAt: now },
                            provenance: { type: "showcase", showcaseNo: 1 },
                            content,
                            canonicalContent: canonicalPublishingContent(content),
                            dispatchExpiresAt: now + 120000,
                            nativeDeadlineMs: 5000,
                        })
                        assert.equal(result.outcome, edited ? "sent" : "failed")
                        assert.equal(edits.requests().length, edited ? 1 : 0)
                    }),
                ),
            )
        })
})

test("Deleting a showcase removes the bot's message, and a message that is already gone counts as deleted", async (t) => {
    for (const status of [204, 404, 403] as const)
        await t.test(String(status), async () => {
            await Effect.runPromise(
                Effect.scoped(
                    Effect.gen(function* () {
                        const bot = yield* createTestBot({ token: "synthetic-showcase-token" }),
                            f = bot.fixtures
                        platform(bot, { actorOwner: false, actorPermissions: 0n })
                        const messageId = f.nextId(),
                            deletes = bot.rest.respond("DELETE /channels/:id/messages/:id", {
                                status,
                                ...(status === 204
                                    ? {}
                                    : { body: { code: status === 404 ? "UNKNOWN_MESSAGE" : "MISSING_PERMISSIONS" } }),
                            })
                        const b = showcaseBoundary([queued(f.ids.user, { type: "delete", showcaseNo: 1 })], () => ({
                            remove: { channelId: f.ids.channel, messageId },
                        }))
                        yield* processShowcasePass(b.store, publishingBoundary().store, f.ids.guild, bot.client)
                        assert.equal(deletes.requests()[0]!.path, `/channels/${f.ids.channel}/messages/${messageId}`)
                        assert.deepEqual(b.completed, [
                            {
                                serverId: f.ids.guild,
                                jobId: "synthetic_showcase_job",
                                removed: status !== 403,
                                ...(status === 403 ? { fix: "Grant View channel to the NeonFlux role" } : {}),
                            },
                        ])
                    }),
                ),
            )
        })
})

test("!showcase channel checks the bot can post there, and !showcase list is open to every member", async () => {
    const b = showcaseBoundary([], () => ({})),
        serverId = createFixtures().ids.guild
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const runtime = yield* createTestBot(createBotOptions({ token, serverId }, { showcases: b.store })),
                    f = runtime.fixtures
                const p = platform(runtime, {
                    actorOwner: false,
                    actorPermissions: Permissions.ManageGuild,
                    botPermissions: Permissions.ViewChannel | Permissions.SendMessages | Permissions.EmbedLinks,
                    channelDeny: Permissions.EmbedLinks,
                })
                yield* runtime.ready()
                const send = (content: string) =>
                    runtime.emit("MESSAGE_CREATE", f.message({ content })).pipe(Effect.andThen(runtime.idle()))
                yield* send(`!showcase channel <#${f.ids.channel}>`)
                yield* send("!showcase list")
                assert.deepEqual(
                    p.replies.requests().map((row) => {
                        const body = row.body as { content?: string; embeds?: object[] }
                        return body.content ?? body.embeds![0]
                    }),
                    [
                        `Grant Embed links to the NeonFlux role and allow it in <#${f.ids.channel}>`,
                        { color: 0x5560e6, title: "Showcases", description: "No showcases yet" },
                    ],
                )
                assert.deepEqual([b.manages.length, b.lists.length], [0, 1])
            }),
        ),
    )
})

test("!showcase list links each posted showcase and goes on with next", async () => {
    const serverId = createFixtures().ids.guild,
        row: Showcase = {
            showcaseNo: 4,
            authorId: "20",
            title: "My [first] game",
            text: "Text",
            links: [],
            channelId: "40",
            postNo: 1,
            messageId: "500",
            status: "posted",
            createdAt: 0,
            updatedAt: 0,
        },
        { messageId, ...unsent } = row,
        b = showcaseBoundary([], () => ({}), [row, { ...unsent, showcaseNo: 3, status: "failed" }])
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const runtime = yield* createTestBot(createBotOptions({ token, serverId }, { showcases: b.store })),
                    p = platform(runtime, { actorOwner: false })
                yield* runtime.ready()
                const send = (content: string) =>
                    runtime.emit("MESSAGE_CREATE", runtime.fixtures.message({ content })).pipe(
                        Effect.andThen(runtime.idle()),
                        Effect.map(() => JSON.stringify(p.replies.requests().at(-1)!.body)),
                    )
                const first = yield* send("!showcase list <@20>")
                assert.match(first, new RegExp(`/channels/${serverId}/40/${messageId}\\)`))
                assert.equal(first.match(/\]\(/g)!.length, 1)
                assert.match(first, /!showcase list 20 next/)
                yield* send("!showcase list <@20> next")
                assert.deepEqual(b.lists, [
                    { serverId, authorId: "20" },
                    { serverId, authorId: "20", beforeNo: 3 },
                ])
                assert.match(yield* send("!showcase list next"), /There is no next page/)
            }),
        ),
    )
})

test("A showcase or profile change answers with one line that names the setting and its new value", async () => {
    const b = showcaseBoundary([], () => ({})),
        serverId = createFixtures().ids.guild
    const profile: ProfileState = {
        revision: 0,
        settings: { enabled: false, cooldownSeconds: null },
        access: structuredClone(access),
    }
    const profiles = {
        manage: (input: ProfileManageRequest) =>
            Effect.sync(() => {
                const op = input.operation
                if (op.type === "settings") {
                    const { type, ...patch } = op
                    Object.assign(profile.settings, patch)
                }
                if (op.type === "access-add")
                    profile.access[`${op.list}${op.kind === "role" ? "Role" : "User"}Ids`].push(...op.ids)
                return structuredClone(profile)
            }),
    } as unknown as ProfileStore
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const runtime = yield* createTestBot(
                        createBotOptions({ token, serverId }, { showcases: b.store, profiles }),
                    ),
                    f = runtime.fixtures
                const p = platform(runtime, { actorOwner: false, actorPermissions: Permissions.ManageGuild })
                yield* runtime.ready()
                const blocked = f.nextId(),
                    allowed = f.nextId()
                for (const content of [
                    "!showcase on",
                    "!showcase limit 1",
                    "!showcase interval 2h",
                    "!showcase interval none",
                    `!showcase access block user <@${blocked}>`,
                    `!profile access allow user <@${allowed}>`,
                    "!profile on",
                    "!profile cooldown 5m",
                    "!profile cooldown none",
                ])
                    yield* runtime.emit("MESSAGE_CREATE", f.message({ content })).pipe(Effect.andThen(runtime.idle()))
                assert.deepEqual(
                    p.replies.requests().map((row) => (row.body as { content: string }).content),
                    [
                        "Showcases are on. Members can post once a channel is set with `!showcase channel #channel`",
                        "Each member can now have up to 1 showcase",
                        "Members now wait 2 hours between showcases",
                        "Members can now post showcases without waiting",
                        `Added <@${blocked}> to the block list for showcases`,
                        // An allow list change also says who can use the feature now
                        `Added <@${allowed}> to the allow list for profiles. Only allowed members who are not blocked can use profiles`,
                        "Profiles are on",
                        "Members now wait 5 minutes between showing profiles",
                        "Members can now show profiles without waiting",
                    ],
                )
                assert.equal(runtime.failures().length, 0)
            }),
        ),
    )
})

test("!profile replies with the member's profile embed and holds the caller to the cooldown", async () => {
    const shown: ProfileShowRequest[] = [],
        serverId = createFixtures().ids.guild
    const content: PublishingContent = { content: "", embed: { title: "Member", description: "Bio", color: 255 } }
    let cooldownSeconds = 30
    const profiles = {
        show: (input: ProfileShowRequest) =>
            Effect.sync(() => {
                shown.push(input)
                return { type: "profile" as const, content, cooldownSeconds: 30 }
            }),
        settings: () =>
            Effect.sync(
                () =>
                    ({
                        revision: 0,
                        settings: { enabled: true, cooldownSeconds },
                        access,
                    }) satisfies ProfileState,
            ),
    } as unknown as ProfileStore
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const runtime = yield* createTestBot(createBotOptions({ token, serverId }, { profiles })),
                    f = runtime.fixtures
                const p = platform(runtime, { actorOwner: false, actorPermissions: 0n })
                yield* runtime.ready()
                const thread = f.thread()
                runtime.rest.respond(`GET /channels/${thread.id}`, { body: thread })
                const send = (content: string, channel_id = f.ids.channel) =>
                    runtime
                        .emit("MESSAGE_CREATE", f.message({ content, channel_id }))
                        .pipe(Effect.andThen(runtime.idle()))
                yield* send(`!profile <@${p.targetId}>`)
                // A cooldown raised during the wait applies from the next show, so the reply quotes the wait that runs
                cooldownSeconds = 3600
                yield* send("!profile")
                yield* TestClock.adjust("30 seconds")
                yield* send("!profile")
                yield* TestClock.adjust("30 seconds")
                // Automod channel rules treat a thread as its parent channel, so the show names both
                yield* send("!profile", thread.id)
                const bodies = p.replies
                    .requests()
                    .map((row) => row.body as { content: string; embeds?: unknown[]; allowed_mentions: unknown })
                assert.deepEqual(
                    bodies.map((body) => (body.embeds?.length ? "embed" : body.content)),
                    ["embed", "You can show a profile again in 30 seconds", "embed", "embed"],
                )
                assert.deepEqual(bodies[0]!.allowed_mentions, { parse: [], users: [], roles: [], replied_user: false })
                assert.deepEqual(
                    shown.map((row) => [row.caller.userId, row.target.userId, row.target.roleIds]),
                    [
                        [f.ids.user, p.targetId, [p.targetRole.id]],
                        [f.ids.user, f.ids.user, [p.actorRole.id]],
                        [f.ids.user, f.ids.user, [p.actorRole.id]],
                    ],
                )
                // The shown member's join time from the same fresh read binds a birthday to their current membership
                assert(shown.every((row) => Number.isFinite(Date.parse(row.target.joinedAt ?? ""))))
                assert.deepEqual(
                    shown.map((row) => [row.channelId, row.parentChannelId]),
                    [
                        [f.ids.channel, undefined],
                        [f.ids.channel, undefined],
                        [thread.id, f.ids.channel],
                    ],
                )
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("a shorter or removed profile cooldown also ends a wait that is already running", async () => {
    const serverId = createFixtures().ids.guild,
        settings: { enabled: boolean; cooldownSeconds: number | null } = { enabled: true, cooldownSeconds: 3600 }
    const content: PublishingContent = { content: "", embed: { title: "Member", description: "Bio", color: 255 } }
    const profiles = {
        show: () => Effect.succeed({ type: "profile" as const, content, cooldownSeconds: settings.cooldownSeconds }),
        settings: () => Effect.sync(() => ({ revision: 0, settings: { ...settings }, access })),
    } as unknown as ProfileStore
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const runtime = yield* createTestBot(createBotOptions({ token, serverId }, { profiles })),
                    f = runtime.fixtures
                const p = platform(runtime, { actorOwner: false, actorPermissions: 0n })
                yield* runtime.ready()
                // The target member shows profiles here, so no other test's wait applies to this caller
                const send = () =>
                    runtime
                        .emit("MESSAGE_CREATE", f.message({ content: "!profile", author: f.user({ id: p.targetId }) }))
                        .pipe(Effect.andThen(runtime.idle()))
                yield* send()
                yield* TestClock.adjust("60 seconds")
                yield* send()
                settings.cooldownSeconds = 120
                yield* send()
                settings.cooldownSeconds = null
                yield* send()
                const bodies = p.replies.requests().map((row) => row.body as { content: string; embeds?: unknown[] })
                assert.deepEqual(
                    bodies.map((body) => (body.embeds?.length ? "embed" : body.content)),
                    [
                        "embed",
                        "You can show a profile again in 59 minutes",
                        "You can show a profile again in 1 minute",
                        "embed",
                    ],
                )
            }),
        ).pipe(Effect.provide(TestClock.layer())),
    )
})

test("!showcase channel accepts forum and media channels and refuses threads and voice channels", async () => {
    const b = showcaseBoundary([], () => ({})),
        serverId = createFixtures().ids.guild
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const runtime = yield* createTestBot(createBotOptions({ token, serverId }, { showcases: b.store })),
                    f = runtime.fixtures
                const p = platform(runtime, {
                    actorOwner: false,
                    actorPermissions: Permissions.ManageGuild,
                    botPermissions: Permissions.ViewChannel | Permissions.SendMessages | Permissions.EmbedLinks,
                })
                const forum = f.forumChannel({ id: "6101" }),
                    media = f.forumChannel({ id: "6102", type: 16 }),
                    voice = f.channel({ id: "6103", type: 2 }),
                    thread = f.thread({ id: "6104", parent_id: forum.id })
                runtime.rest.respond("GET /channels/6101", { body: forum })
                runtime.rest.respond("GET /channels/6102", { body: media })
                runtime.rest.respond("GET /channels/6103", { body: voice })
                runtime.rest.respond("GET /channels/6104", { body: thread })
                yield* runtime.ready()
                const send = (content: string) =>
                    runtime.emit("MESSAGE_CREATE", f.message({ content })).pipe(Effect.andThen(runtime.idle()))
                yield* send("!showcase channel <#6101>")
                yield* send("!showcase channel <#6102>")
                yield* send("!showcase channel <#6103>")
                yield* send("!showcase channel <#6104>")
                assert.deepEqual(
                    p.replies.requests().map((row) => (row.body as { content?: string }).content),
                    [
                        "Showcases now go to <#6101>, each as its own post. Members can post once showcases are on with `!showcase on`",
                        "Showcases now go to <#6102>, each as its own post. Members can post once showcases are on with `!showcase on`",
                        "Choose a text, announcement, forum or media channel of this server",
                        "Choose a text, announcement, forum or media channel of this server",
                    ],
                )
                assert.deepEqual(
                    b.manages.map((row) => (row.operation as { channelId?: string }).channelId),
                    ["6101", "6102"],
                )
            }),
        ),
    )
})

test("A forum showcase edit renames the post thread best-effort after updating the starter message", async (t) => {
    for (const scenario of ["rename succeeds", "rename refused still completes", "its post was deleted"] as const)
        await t.test(scenario, async () => {
            await Effect.runPromise(
                Effect.scoped(
                    Effect.gen(function* () {
                        const bot = yield* createTestBot({ token: "synthetic-showcase-token" }),
                            f = bot.fixtures
                        platform(bot, { actorOwner: false, actorPermissions: 0n })
                        const threadId = f.nextId(),
                            messageId = f.nextId(),
                            now = yield* Clock.currentTimeMillis
                        const edits = bot.rest.respond(`PATCH /channels/${threadId}`, () =>
                            scenario === "rename refused still completes"
                                ? { status: 403, body: { code: "MISSING_PERMISSIONS" } }
                                : { body: f.thread({ id: threadId, name: "New title" }) },
                        )
                        const content: PublishingContent = {
                            content: "",
                            embed: { title: "New title", description: "Updated", author: { name: "Member" } },
                        }
                        const grant: PublishingGrant = {
                            attemptId: "synthetic_showcase_edit",
                            postNo: 1,
                            generation: 2,
                            sourceId: "showcase_synthetic_showcase_job",
                            actorId: f.ids.bot,
                            botId: f.ids.bot,
                            action: "edit",
                            channelId: threadId,
                            messageId,
                            expectedContent: canonicalPublishingContent({
                                content: "",
                                embed: { title: "Old title", description: "Old", author: { name: "Member" } },
                            }),
                            source: { type: "showcase", jobId: "synthetic_showcase_job", createdAt: now },
                            provenance: { type: "showcase", showcaseNo: 1 },
                            content,
                            canonicalContent: canonicalPublishingContent(content),
                            dispatchExpiresAt: now + 120000,
                            nativeDeadlineMs: 5000,
                        }
                        const b = showcaseBoundary(
                            [
                                queued(f.ids.user, {
                                    type: "edit",
                                    showcaseNo: 1,
                                    title: "New title",
                                    text: "Updated",
                                    links: [],
                                }),
                            ],
                            () => ({ grant, forumPostTitle: "New title" }),
                        )
                        yield* processShowcasePass(b.store, publishingBoundary().store, f.ids.guild, bot.client, () =>
                            Effect.succeed(
                                scenario === "its post was deleted"
                                    ? { outcome: "failed" as const, acknowledged: true, missing: true as const }
                                    : { outcome: "sent" as const, acknowledged: true, messageId },
                            ),
                        )
                        assert.deepEqual(
                            edits.requests().map((request) => request.body),
                            scenario === "its post was deleted" ? [] : [{ name: "New title" }],
                        )
                        assert.deepEqual(b.completed, [
                            {
                                serverId: f.ids.guild,
                                jobId: "synthetic_showcase_job",
                                // The member hears what happened, not that NeonFlux lacks permissions
                                ...(scenario === "its post was deleted"
                                    ? {
                                          fix: "Its post in the channel was deleted. Delete the showcase and post it again",
                                      }
                                    : {}),
                            },
                        ])
                    }),
                ),
            )
        })
})

test("The picture of a showcase in a forum post becomes a file from Fluxer's own copy, and stays in the embed whenever that fails", async (t) => {
    const png = new Uint8Array([137, 80, 78, 71])
    const ok = () => new Response(png, { headers: { "content-type": "image/png" } })
    const scenarios = {
        "a new post": { expected: "file", load: ok },
        "an edited post": { expected: "file", load: ok, edit: true },
        "an edit that takes the picture away": { expected: "cleared", load: ok, edit: true, picture: false },
        "a text channel": { expected: "untouched", load: ok, edit: true, text: true },
        "a copy at another address": { expected: "untouched", load: ok, copy: "https://example.org/external/shot.png" },
        "no picture behind the copy": {
            expected: "untouched",
            load: () => new Response("<p>", { headers: { "content-type": "text/html" } }),
        },
        "a picture that is too big": {
            expected: "untouched",
            load: () => new Response(new Uint8Array(8000001), { headers: { "content-type": "image/png" } }),
        },
    } satisfies Record<
        string,
        { expected: string; load: () => Response; edit?: true; picture?: false; text?: true; copy?: string }
    >
    for (const [name, scenario] of Object.entries(scenarios))
        await t.test(name, async () => {
            const { expected, load, edit, picture, text, copy } = { copy: undefined, ...scenario } as {
                expected: string
                load: () => Response
                edit?: true
                picture?: false
                text?: true
                copy?: string
            }
            await Effect.runPromise(
                Effect.scoped(
                    Effect.gen(function* () {
                        const bot = yield* createTestBot({ token: "synthetic-showcase-token" }),
                            f = bot.fixtures
                        platform(bot, { actorOwner: false, actorPermissions: 0n })
                        const threadId = f.nextId(),
                            messageId = f.nextId(),
                            now = yield* Clock.currentTimeMillis
                        const image = picture === false ? {} : { image: { url: "https://example.org/shot.png" } }
                        const content: PublishingContent = {
                            content: "",
                            embed: { title: "Game", description: "Mine", author: { name: "Member" }, ...image },
                        }
                        const grant: PublishingGrant = {
                            attemptId: "synthetic_showcase_picture",
                            postNo: 1,
                            generation: 1,
                            sourceId: "showcase_synthetic_showcase_job",
                            actorId: f.ids.bot,
                            botId: f.ids.bot,
                            action: edit ? "edit" : "send",
                            channelId: edit ? threadId : f.ids.channel,
                            ...(edit ? { messageId, expectedContent: canonicalPublishingContent(content) } : {}),
                            source: { type: "showcase", jobId: "synthetic_showcase_job", createdAt: now },
                            provenance: { type: "showcase", showcaseNo: 1 },
                            content,
                            canonicalContent: canonicalPublishingContent(content),
                            dispatchExpiresAt: now + 120000,
                            nativeDeadlineMs: 5000,
                        }
                        bot.rest.respond(`GET /channels/${threadId}`, {
                            body: text ? f.channel({ id: threadId }) : f.thread({ id: threadId }),
                        })
                        const { endpoints } = yield* bot.client.instance.resolve()
                        const proxied = copy ?? `${endpoints.media}/external/synthetic/https/example.org/shot.png`
                        bot.rest.respond(`GET /channels/${threadId}/messages/${messageId}`, {
                            body: f.message({
                                id: messageId,
                                channel_id: threadId,
                                author: f.botUser(),
                                content: "",
                                attachments: edit ? [f.attachment()] : [],
                                embeds: [
                                    {
                                        type: "rich",
                                        title: "Game",
                                        ...(picture === false
                                            ? {}
                                            : { image: { url: "https://example.org/shot.png", proxy_url: proxied } }),
                                    },
                                ],
                            }),
                        })
                        const edits = bot.rest.respond(`PATCH /channels/${threadId}/messages/${messageId}`, {
                            body: f.message({ id: messageId, channel_id: threadId, author: f.botUser() }),
                        })
                        const opened: string[] = []
                        const b = showcaseBoundary(
                            [queued(f.ids.user, { type: "create", title: "Game", text: "Mine", links: [] })],
                            () => ({ grant }),
                        )
                        yield* processShowcasePass(
                            b.store,
                            publishingBoundary().store,
                            f.ids.guild,
                            bot.client,
                            () =>
                                Effect.succeed({
                                    outcome: "sent" as const,
                                    acknowledged: true,
                                    messageId,
                                    ...(edit ? {} : { threadId }),
                                }),
                            (url) => {
                                opened.push(url)
                                return Promise.resolve(load())
                            },
                        )
                        // The member's request is done either way, and the member's own link is never opened
                        assert.equal(b.completed.length, 1)
                        assert.ok(opened.every((url) => url === proxied && !copy))
                        const [request] = edits.requests()
                        assert.equal(edits.requests().length, expected === "untouched" ? 0 : 1)
                        if (expected === "file") {
                            assert.deepEqual(
                                request!.files.map((file) => [file.filename, file.contentType, file.size]),
                                [["showcase.png", "image/png", 4]],
                            )
                            const { embeds } = request!.body as { embeds: Record<string, unknown>[] }
                            assert.equal(embeds[0]!.title, "Game")
                            assert.equal("image" in embeds[0]!, false)
                        }
                        if (expected === "cleared")
                            assert.deepEqual((request!.body as { attachments: unknown }).attachments, [])
                    }),
                ),
            )
        })
})

test("The bot tells the backend which tags members can choose, gives them to a new post and keeps staff tags on an edited one", async () => {
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-showcase-token" }),
                    f = bot.fixtures
                platform(bot, { actorOwner: false, actorPermissions: 0n })
                const threadId = f.nextId(),
                    now = yield* Clock.currentTimeMillis
                const tag = (id: string, name: string, moderated = false) => ({
                    id,
                    name,
                    moderated,
                    emoji_id: null,
                    emoji_name: null,
                })
                bot.rest.respond("GET /channels/6102", {
                    body: f.forumChannel({
                        id: "6102",
                        type: 16,
                        flags: 16,
                        available_tags: [tag("71", "Bot"), tag("72", "Art"), tag("73", "Staff pick", true)],
                    }),
                })
                bot.rest.respond(`GET /channels/${threadId}`, {
                    body: f.thread({ id: threadId, parent_id: "6102", applied_tags: ["73", "71"] }),
                })
                const edits = bot.rest.respond(`PATCH /channels/${threadId}`, { body: f.thread({ id: threadId }) })
                const content: PublishingContent = { content: "Mine" }
                const grant = (action: "send" | "edit"): PublishingGrant => ({
                    attemptId: "synthetic_showcase_tags",
                    postNo: 1,
                    generation: 1,
                    sourceId: "showcase_synthetic_showcase_job",
                    actorId: f.ids.bot,
                    botId: f.ids.bot,
                    action,
                    channelId: action === "send" ? "6102" : threadId,
                    ...(action === "edit"
                        ? { messageId: threadId, expectedContent: canonicalPublishingContent(content) }
                        : {}),
                    source: { type: "showcase", jobId: "synthetic_showcase_job", createdAt: now },
                    provenance: { type: "showcase", showcaseNo: 1 },
                    content,
                    canonicalContent: canonicalPublishingContent(content),
                    dispatchExpiresAt: now + 120000,
                    nativeDeadlineMs: 5000,
                })
                const change = { title: "Game", text: "Mine", links: [] }
                const grants = [undefined, grant("send"), grant("edit")],
                    given: unknown[] = []
                const b = showcaseBoundary(
                    [
                        queued(f.ids.user, { type: "look" }),
                        queued(f.ids.user, { type: "create", ...change }),
                        queued(f.ids.user, { type: "edit", showcaseNo: 1, ...change }),
                    ],
                    () => {
                        const next = grants.shift()
                        return next ? { grant: next, tagIds: ["72"] } : {}
                    },
                )
                Object.assign(b.state.settings, { channelId: "6102" })
                yield* processShowcasePass(b.store, publishingBoundary().store, f.ids.guild, bot.client, (...args) => {
                    given.push(args[8])
                    return Effect.succeed({ outcome: "sent" as const, acknowledged: true })
                })
                assert.deepEqual(b.started[0]!.channel, {
                    id: "6102",
                    forum: true,
                    tagRequired: true,
                    tags: [
                        { id: "71", name: "Bot" },
                        { id: "72", name: "Art" },
                    ],
                })
                assert.deepEqual(given, [["72"], ["72"]])
                assert.deepEqual(
                    edits.requests().map((request) => request.body),
                    [{ applied_tags: ["73", "72"] }],
                )
            }),
        ),
    )
})

test("Deleting a forum showcase deletes the post thread, falling back to deleting the starter message without Manage threads", async (t) => {
    for (const scenario of ["thread-deleted", "thread-gone", "fallback-message", "all-refused"] as const)
        await t.test(scenario, async () => {
            await Effect.runPromise(
                Effect.scoped(
                    Effect.gen(function* () {
                        const bot = yield* createTestBot({ token: "synthetic-showcase-token" }),
                            f = bot.fixtures
                        platform(bot, { actorOwner: false, actorPermissions: 0n })
                        const threadId = f.nextId(),
                            messageId = f.nextId()
                        const deleteChannel = bot.rest.respond(`DELETE /channels/${threadId}`, {
                            status: scenario === "thread-deleted" ? 204 : scenario === "thread-gone" ? 404 : 403,
                            ...(scenario === "thread-gone"
                                ? { body: { code: "UNKNOWN_CHANNEL" } }
                                : scenario === "fallback-message" || scenario === "all-refused"
                                  ? { body: { code: "MISSING_PERMISSIONS" } }
                                  : {}),
                        })
                        const deleteMessage = bot.rest.respond(`DELETE /channels/${threadId}/messages/${messageId}`, {
                            status: scenario === "all-refused" ? 403 : 204,
                            ...(scenario === "all-refused" ? { body: { code: "MISSING_PERMISSIONS" } } : {}),
                        })
                        const archiveThread = bot.rest.respond(`PATCH /channels/${threadId}`, {
                            body: f.thread({ id: threadId }),
                        })
                        const b = showcaseBoundary([queued(f.ids.user, { type: "delete", showcaseNo: 1 })], () => ({
                            remove: { channelId: threadId, messageId, forumPost: true as const },
                        }))
                        yield* processShowcasePass(b.store, publishingBoundary().store, f.ids.guild, bot.client)
                        assert.equal(deleteChannel.requests().length, 1)
                        if (scenario === "thread-deleted" || scenario === "thread-gone") {
                            assert.equal(deleteMessage.requests().length, 0)
                            assert.deepEqual(b.completed, [
                                { serverId: f.ids.guild, jobId: "synthetic_showcase_job", removed: true },
                            ])
                        } else if (scenario === "fallback-message") {
                            assert.equal(deleteMessage.requests().length, 1)
                            assert.deepEqual(
                                archiveThread.requests().map((request) => request.body),
                                [{ archived: true }],
                            )
                            assert.deepEqual(b.completed, [
                                { serverId: f.ids.guild, jobId: "synthetic_showcase_job", removed: true },
                            ])
                        } else {
                            assert.equal(deleteMessage.requests().length, 1)
                            assert.deepEqual(b.completed, [
                                {
                                    serverId: f.ids.guild,
                                    jobId: "synthetic_showcase_job",
                                    removed: false,
                                    fix: "Grant View channel and Manage threads to the NeonFlux role",
                                },
                            ])
                        }
                    }),
                ),
            )
        })
})

test("profile and showcase prompts include the direct section link in single and multi mode when websiteUrl is set", async () => {
    const websiteUrl = "https://dashboard.synthetic.invalid"
    for (const multi of [false, true]) {
        const f = createFixtures(),
            serverId = f.ids.guild,
            profileLink = multi ? `${websiteUrl}/servers/${serverId}/me/profile` : `${websiteUrl}/me/profile`,
            showcaseLink = multi ? `${websiteUrl}/servers/${serverId}/me/showcases` : `${websiteUrl}/me/showcases`
        const profileState: ProfileState = {
            revision: 1,
            settings: { enabled: true, cooldownSeconds: null },
            access,
        }
        const showcaseState: ShowcaseState = {
            revision: 1,
            settings: {
                enabled: true,
                channelId: f.ids.channel,
                maxPerMember: null,
                intervalMinutes: null,
            },
            access,
        }
        const profiles = {
            settings: () => Effect.succeed(profileState),
            show: () => Effect.succeed({ type: "refused" as const, reason: "missing" as const }),
        } as unknown as ProfileStore
        const showcases = {
            settings: () => Effect.succeed(showcaseState),
        } as unknown as ShowcaseStore
        const client = fakeClient((call) => {
            if (call.path === "/service/scope") return { mode: "multi" }
            if (call.path === "/service/installations/list") return { serverIds: [serverId], nextCursor: null }
            if (call.path === "/moderation/gate")
                return {
                    allowed: true,
                    defcon: 3,
                    messageProtectionEnabled: false,
                    joinProtectionEnabled: false,
                    botMessageProtectionEnabled: false,
                }
            if (call.path === "/afk/observe") return { cleared: false, statuses: [] }
            if (call.path === "/profile/settings") return profileState
            if (call.path === "/profile/show") return { type: "refused", reason: "missing" }
            if (call.path === "/showcase/settings") return showcaseState
            return Response.json({ error: "Backend unavailable" }, { status: 503 })
        }, quietSignal)
        await Effect.runPromise(
            Effect.scoped(
                Effect.gen(function* () {
                    const runtime = yield* createTestBot(
                        multi
                            ? createBotOptions({
                                  token,
                                  scope: parseServerScope({ NEONFLUX_SERVER_MODE: "multi" }),
                                  websiteUrl,
                                  backend: {
                                      url: "https://synthetic.invalid",
                                      secret: Redacted.make("synthetic-secret"),
                                      client,
                                  },
                              })
                            : createBotOptions({ token, serverId, websiteUrl }, { profiles, showcases }),
                    )
                    const p = platform(runtime, { actorOwner: true })
                    if (multi)
                        runtime.rest.respond("GET /users/@me/guilds", (request) => ({
                            body: request.query.after ? [] : [runtime.fixtures.guild({ id: serverId })],
                        }))
                    yield* runtime.ready()
                    yield* runtime.idle()
                    const send = (content: string) =>
                        runtime
                            .emit("MESSAGE_CREATE", runtime.fixtures.message({ content }))
                            .pipe(Effect.andThen(runtime.idle()))
                    yield* send("!profile help")
                    yield* send("!profile status")
                    yield* send("!profile")
                    yield* send("!showcase help")
                    yield* send("!showcase status")
                    const bodies = p.replies
                        .requests()
                        .map((row) => row.body as { content?: string; embeds?: { description?: string }[] })
                    assert.ok(shown(bodies[0]).endsWith(`Members edit their profile on the website: ${profileLink}`))
                    assert.ok(bodies[1]!.embeds![0]!.description!.includes(profileLink))
                    assert.equal(
                        bodies[2]!.content,
                        `You have no profile yet. Create one on the NeonFlux website: ${profileLink}`,
                    )
                    assert.ok(shown(bodies[3]).includes(showcaseLink))
                    assert.equal(
                        bodies[4]!.embeds![0]!.description,
                        `Members post their showcases on the website: ${showcaseLink}`,
                    )
                    assert.equal(runtime.failures().length, 0)
                }),
            ),
        )
    }
})
