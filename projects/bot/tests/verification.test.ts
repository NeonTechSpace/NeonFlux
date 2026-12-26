import assert from "node:assert/strict"
import test from "node:test"
import { createFixtures, createTestBot } from "@neontechspace/fluxerly/effect/testing"
import { Clock, Deferred, Effect } from "effect"
import { createBotOptions } from "../src/bot.ts"
import {
    answerVerificationLink,
    processVerificationRequest,
    requestVerificationLink,
    startVerificationWorker,
} from "../src/verification.ts"
import { VerificationStoreError, type VerificationStore } from "../src/verification-store.ts"
import { rolesBoundary } from "./roles-fixture.ts"
import { RolesStoreError } from "../src/roles-store.ts"
import { nativeRoles, savedPanel } from "./roles-native-fixture.ts"
import { boundary, token } from "./moderation-fixture.ts"

function verificationBoundary() {
    const issues: Parameters<VerificationStore["issue"]>[0][] = [],
        claims: Parameters<VerificationStore["claim"]>[0][] = [],
        outcomes: Parameters<VerificationStore["delivery"]>[0][] = []
    let issued = false,
        claimed = false
    const store: VerificationStore = {
        ready: () => Effect.succeed({ requests: [] }),
        issue: (request) =>
            Effect.sync(() => {
                issues.push(request)
                if (issued) return { issued: false }
                issued = true
                return { issued: true, challengeId: "synthetic-request-id" }
            }),
        claim: (request) =>
            Effect.gen(function* () {
                claims.push(request)
                if (claimed) return { claimed: false }
                claimed = true
                return {
                    claimed: true,
                    sourceId: "verify_synthetic-request-id",
                    createdAt: yield* Clock.currentTimeMillis,
                }
            }),
        delivery: (request) =>
            Effect.sync(() => {
                outcomes.push(request)
                return { recorded: true }
            }),
        request: () => Effect.die("No synthetic review request configured"),
        review: () => Effect.succeed({ reviewed: true }),
    }
    return {
        store,
        issues,
        claims,
        outcomes,
        allowIssue: () => {
            issued = false
        },
        allowClaim: () => {
            claimed = false
        },
    }
}

test("gateway advanced verification leaves unrelated reaction-role events intact and issues one native private link", async () => {
    const f = createFixtures(),
        remote = rolesBoundary(),
        safety = boundary(),
        verification = verificationBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                    createBotOptions(
                        { token, serverId: f.ids.guild, websiteUrl: "https://synthetic.neonflux.invalid" },
                        { moderation: safety.store, roles: remote.store, verification: verification.store },
                    ),
                )
                const native = nativeRoles(bot),
                    reaction = savedPanel(bot, native, remote),
                    rules = savedPanel(bot, native, remote, "verification")
                for (const mapping of [...rules.mappings, ...rules.published!.mappings])
                    mapping.roleId = native.second.id
                remote.current.panelsEnabled = true
                remote.current.verificationEnabled = true
                remote.current.verificationEnabled = true
                native.send.remove()
                const sent = bot.rest.respond("POST /channels/:id/messages", (request) => {
                    const body = request.body as { content: string }
                    const message = f.message({
                        channel_id: request.path.split("/")[2],
                        author: f.botUser(),
                        content: body.content,
                    })
                    const { guild_id: _guildId, ...privateMessage } = message
                    return { body: request.path.split("/")[2] === native.dmId ? privateMessage : message }
                })
                bot.rest.respond((request) => new URL(request.url).pathname.endsWith("/users"), {
                    body: {
                        items: [{ id: native.targetId, username: "Synthetic reactor" }],
                        has_more: false,
                        next_after: null,
                    },
                })
                yield* bot.ready()
                const emit = (messageId: string) =>
                    bot
                        .emit("MESSAGE_REACTION_ADD", {
                            guild_id: f.ids.guild,
                            channel_id: f.ids.channel,
                            message_id: messageId,
                            user_id: native.targetId,
                            emoji: { name: "✅" },
                        })
                        .pipe(Effect.andThen(bot.idle()))
                yield* emit(reaction.published!.messageId)
                assert.equal(native.add.requests().length, 1)
                assert.equal(verification.issues.length, 0)
                const evaluateBefore = remote.calls.filter((call) => call.method === "evaluate").length
                yield* emit(rules.published!.messageId)
                assert.equal(verification.issues.length, 1)
                assert.equal(remote.calls.filter((call) => call.method === "evaluate").length, evaluateBefore)
                assert.equal(native.open.requests().length, 1)
                const privateMessage = sent.requests().find((request) => request.path.includes(native.dmId))!
                assert.ok(
                    (privateMessage.body as { content: string }).content.includes(
                        "https://synthetic.neonflux.invalid/verify?token=",
                    ),
                )
                assert.ok((privateMessage.body as { content: string }).content.includes("90 seconds"))
                // Staff can find the request only by this reference, so it stays as one short labeled line
                const dmLines = (privateMessage.body as { content: string }).content.split("\n")
                assert.equal(dmLines.length, 3)
                assert.equal(dmLines.at(-1), "Reference: `synthetic-request-id`")
                assert.ok(!/experimental|request ID/i.test((privateMessage.body as { content: string }).content))
                yield* emit(rules.published!.messageId)
                assert.equal(native.open.requests().length, 1)
                assert.equal(native.add.requests().length, 1)
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("an autorole NeonFlux cannot give never keeps a passed check from being recorded", async () => {
    const remote = rolesBoundary(),
        verification = verificationBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-verification-native-token" }),
                    native = nativeRoles(bot),
                    rules = savedPanel(bot, native, remote, "verification")
                remote.current.verificationEnabled = true
                remote.current.verificationEnabled = true
                remote.current.autoroleEnabled = true
                remote.current.autoroleIds = [native.second.id]
                const store = {
                    ...remote.store,
                    evaluate: (input: Parameters<typeof remote.store.evaluate>[0]) =>
                        input.operation.type === "join"
                            ? Effect.fail(
                                  new RolesStoreError({
                                      operation: "evaluate",
                                      status: 403,
                                      code: "ROLE_NOT_ELIGIBLE",
                                  }),
                              )
                            : // The backend reports a completed verification as acknowledged
                              remote.store
                                  .evaluate(input)
                                  .pipe(
                                      Effect.map((result) =>
                                          input.operation.type === "verify" && result.status === "unchanged"
                                              ? { ...result, status: "acknowledged" as const }
                                              : result,
                                      ),
                                  ),
                }
                const member = yield* bot.client.members.fetch({
                    guildId: bot.fixtures.ids.guild,
                    userId: native.targetId,
                })
                // The backend confirms access once the member holds the role
                Object.assign(remote.acknowledgment, { accessConfirmed: true, accessRolePresent: true })
                yield* processVerificationRequest(
                    verification.store,
                    store,
                    { token, serverId: bot.fixtures.ids.guild },
                    bot.client,
                    {
                        challengeId: "synthetic-request-id",
                        userId: native.targetId,
                        joinedAt: member.joinedAt,
                        panelName: rules.name,
                        revision: rules.revision,
                        messageId: rules.published!.messageId,
                    },
                )
                yield* bot.idle()
                assert.equal(native.roleIds.has(native.role.id), true)
                assert.deepEqual(
                    verification.outcomes.map((item) => item.outcome),
                    ["succeeded"],
                )
            }),
        ),
    )
})

test("staff read once in the server that NeonFlux cannot give the access role, and that its links for this hour are used up", async () => {
    const remote = rolesBoundary(),
        verification = verificationBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-verification-native-token" }),
                    native = nativeRoles(bot),
                    f = bot.fixtures,
                    config = { token, serverId: f.ids.guild, websiteUrl: "https://dashboard.example.test" },
                    rules = savedPanel(bot, native, remote, "verification")
                remote.current.verificationEnabled = true
                bot.rest.respond((request) => new URL(request.url).pathname.endsWith("/users"), {
                    body: { items: [f.user({ id: native.targetId })], has_more: false, next_after: null },
                })
                // The access role was deleted
                bot.rest.respond("GET /guilds/:id/roles", { body: native.roles })
                bot.rest.respond("GET /guilds/:id/channels", { body: [f.channel({ id: f.ids.channel })] })
                const member = yield* bot.client.members.fetch({ guildId: f.ids.guild, userId: native.targetId })
                const pass = Effect.suspend(() => {
                    verification.allowClaim()
                    return processVerificationRequest(verification.store, remote.store, config, bot.client, {
                        challengeId: "synthetic-request-id",
                        userId: native.targetId,
                        joinedAt: member.joinedAt,
                        panelName: rules.name,
                        revision: rules.revision,
                        messageId: rules.published!.messageId,
                    }).pipe(Effect.ignore, Effect.andThen(bot.idle()))
                })
                const said = () => native.send.requests().map((row) => (row.body as { content: string }).content)
                yield* pass
                yield* pass
                assert.equal(native.roleIds.has(native.role.id), false)
                assert.equal(said().length, 1)
                assert.match(said()[0]!, /cannot let them in\. The role .* was deleted\..*!verify set/)

                verification.store.issue = () =>
                    Effect.fail(new VerificationStoreError({ operation: "issue", status: 429, code: "REFUSED" }))
                const ask = answerVerificationLink(
                    verification.store,
                    remote.store,
                    config,
                    bot.client,
                    native.targetId,
                )
                assert.deepEqual([yield* ask, yield* ask], ["server-limit", "server-limit"])
                assert.equal(said().length, 2)
                assert.match(said()[1]!, /500 verification links within one hour/)
                // One member's own limit is no news for staff
                verification.store.issue = () =>
                    Effect.fail(new VerificationStoreError({ operation: "issue", status: 429 }))
                assert.equal(yield* ask, "limit")
                assert.equal(said().length, 2)
            }),
        ),
    )
})

test("accepted custom proof uses existing native role dispatch and preserves unrelated roles", async () => {
    const remote = rolesBoundary(),
        verification = verificationBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-verification-native-token" }),
                    native = nativeRoles(bot),
                    rules = savedPanel(bot, native, remote, "verification")
                remote.current.verificationEnabled = true
                remote.current.verificationEnabled = true
                const member = yield* bot.client.members.fetch({
                    guildId: bot.fixtures.ids.guild,
                    userId: native.targetId,
                })
                const request = {
                    challengeId: "synthetic-request-id",
                    userId: native.targetId,
                    joinedAt: member.joinedAt,
                    panelName: rules.name,
                    revision: rules.revision,
                    messageId: rules.published!.messageId,
                }
                const config = { token, serverId: bot.fixtures.ids.guild }
                yield* processVerificationRequest(verification.store, remote.store, config, bot.client, request)
                assert.equal(verification.claims.length, 1)
                assert.equal(verification.outcomes.length, 0)
                // A restart sees the role on the member, but delivery waits for backend confirmation.
                Object.assign(remote.acknowledgment, { accessRolePresent: true, accessConfirmed: true })
                const retry = verificationBoundary()
                yield* processVerificationRequest(retry.store, remote.store, config, bot.client, request)
                assert.equal(retry.outcomes[0]!.outcome, "succeeded")
                assert.equal(native.add.requests().length, 1)
                assert.equal(native.roleIds.has(native.role.id), true)
                assert.equal(native.roleIds.has(native.targetRole.id), true)
                assert.equal(
                    remote.calls.some((call) => call.method === "dispatch"),
                    true,
                )
                assert.equal(
                    remote.calls.some((call) => call.method === "outcome"),
                    true,
                )
                yield* processVerificationRequest(verification.store, remote.store, config, bot.client, request)
                assert.equal(native.add.requests().length, 1)
            }),
        ),
    )
})

test("newcomers who pass at the same time do not wait for each other", async () => {
    const remote = rolesBoundary(),
        verification = verificationBoundary(),
        other = Deferred.makeUnsafe<void>(),
        settled: string[] = []
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-verification-native-token" }),
                    native = nativeRoles(bot)
                const member = yield* bot.client.members.fetch({
                    guildId: bot.fixtures.ids.guild,
                    userId: native.targetId,
                })
                // Both rejoined since, which settles their proofs with one answer
                const proof = (challengeId: string, userId: string) => ({
                    challengeId,
                    userId,
                    joinedAt: `${member.joinedAt}-earlier`,
                    panelName: "rules",
                    revision: 1,
                    messageId: bot.fixtures.nextId(),
                })
                const store = {
                    ...verification.store,
                    ready: () =>
                        Effect.succeed({
                            requests: [proof("slow", native.targetId), proof("quick", bot.fixtures.ids.user)],
                        }),
                    delivery: ({ challengeId }: { challengeId: string }) =>
                        Effect.gen(function* () {
                            if (challengeId === "slow") yield* Deferred.await(other)
                            settled.push(challengeId)
                            if (challengeId === "quick") yield* Deferred.succeed(other, undefined)
                        }),
                } as unknown as VerificationStore
                const worker = yield* startVerificationWorker(
                    store,
                    remote.store,
                    { token, serverId: bot.fixtures.ids.guild },
                    bot.client,
                )
                yield* worker.notify()
                while (settled.length < 2) yield* Effect.sleep("1 millis")
                assert.deepEqual(settled, ["quick", "slow"])
            }),
        ),
    )
})

test("a proof for a member who left or rejoined is settled as failed without a claim, so it stops blocking newer proofs", async () => {
    const remote = rolesBoundary(),
        verification = verificationBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-verification-native-token" }),
                    native = nativeRoles(bot),
                    rules = savedPanel(bot, native, remote, "verification")
                remote.current.verificationEnabled = true
                remote.current.verificationEnabled = true
                const config = { token, serverId: bot.fixtures.ids.guild },
                    base = {
                        challengeId: "synthetic-request-id",
                        panelName: rules.name,
                        revision: rules.revision,
                        messageId: rules.published!.messageId,
                    }
                yield* processVerificationRequest(verification.store, remote.store, config, bot.client, {
                    ...base,
                    userId: native.targetId,
                    joinedAt: "2020-01-01T00:00:00.000Z",
                })
                yield* processVerificationRequest(verification.store, remote.store, config, bot.client, {
                    ...base,
                    userId: "777777777777777777",
                    joinedAt: "2020-01-01T00:00:00.000Z",
                })
                assert.deepEqual(
                    verification.outcomes.map((outcome) => outcome.outcome),
                    ["failed", "failed"],
                )
                assert.equal(verification.claims.length, 0)
                assert.equal(native.add.requests().length, 0)
            }),
        ),
    )
})

test("a missing read other than the human's membership keeps the proof for a retry", async () => {
    const remote = rolesBoundary(),
        verification = verificationBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-verification-native-token" }),
                    native = nativeRoles(bot),
                    rules = savedPanel(bot, native, remote, "verification")
                remote.current.verificationEnabled = true
                remote.current.verificationEnabled = true
                const member = yield* bot.client.members.fetch({
                    guildId: bot.fixtures.ids.guild,
                    userId: native.targetId,
                })
                bot.rest.respond(`GET /guilds/${bot.fixtures.ids.guild}/members/${bot.fixtures.ids.bot}`, {
                    status: 404,
                    body: { code: "UNKNOWN_MEMBER", message: "Synthetic absent" },
                })
                const request = {
                    challengeId: "synthetic-request-id",
                    userId: native.targetId,
                    joinedAt: member.joinedAt,
                    panelName: rules.name,
                    revision: rules.revision,
                    messageId: rules.published!.messageId,
                }
                const result = yield* Effect.exit(
                    processVerificationRequest(
                        verification.store,
                        remote.store,
                        { token, serverId: bot.fixtures.ids.guild },
                        bot.client,
                        request,
                    ),
                )
                assert.equal(result._tag, "Failure")
                assert.equal(verification.outcomes.length, 0)
            }),
        ),
    )
})

test("missing website configuration and forged private recipient stop native verification delivery", async () => {
    const remote = rolesBoundary(),
        verification = verificationBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot({ token: "synthetic-verification-refusal-token" }),
                    native = nativeRoles(bot),
                    panel = savedPanel(bot, native, remote, "verification")
                remote.current.verificationEnabled = true
                remote.current.verificationEnabled = true
                bot.rest.respond((request) => new URL(request.url).pathname.endsWith("/users"), {
                    body: {
                        items: [{ id: native.targetId, username: "Synthetic reactor" }],
                        has_more: false,
                        next_after: null,
                    },
                })
                const target = { id: panel.published!.messageId, channelId: bot.fixtures.ids.channel }
                const config = { token, serverId: bot.fixtures.ids.guild }
                assert.equal(
                    yield* requestVerificationLink(
                        verification.store,
                        remote.store,
                        config,
                        bot.client,
                        native.targetId,
                        target,
                    ).pipe(Effect.match({ onSuccess: () => true, onFailure: () => false })),
                    false,
                )
                assert.equal(verification.issues.length, 0)
                native.open.remove()
                bot.rest.respond("POST /users/@me/channels", {
                    body: { id: native.dmId, type: 1, recipients: [bot.fixtures.user({ id: bot.fixtures.nextId() })] },
                })
                assert.equal(
                    yield* requestVerificationLink(
                        verification.store,
                        remote.store,
                        { ...config, websiteUrl: "https://synthetic.neonflux.invalid" },
                        bot.client,
                        native.targetId,
                        target,
                    ).pipe(Effect.match({ onSuccess: () => true, onFailure: () => false })),
                    false,
                )
                assert.equal(native.send.requests().length, 0)
                assert.equal(native.add.requests().length, 0)
            }),
        ),
    )
})

test("!verify with advanced verification answers the member in the channel for every outcome", async () => {
    const f = createFixtures(),
        remote = rolesBoundary(),
        safety = boundary(),
        verification = verificationBoundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                    createBotOptions(
                        { token, serverId: f.ids.guild, websiteUrl: "https://synthetic.neonflux.invalid" },
                        { moderation: safety.store, roles: remote.store, verification: verification.store },
                    ),
                )
                const native = nativeRoles(bot),
                    panel = savedPanel(bot, native, remote, "verification")
                remote.current.verificationEnabled = true
                remote.current.verificationEnabled = true
                native.send.remove()
                const sent = bot.rest.respond("POST /channels/:id/messages", (request) => {
                    const message = f.message({
                        channel_id: request.path.split("/")[2],
                        author: f.botUser(),
                        content: (request.body as { content: string }).content,
                    })
                    const { guild_id: _guildId, ...privateMessage } = message
                    return { body: request.path.split("/")[2] === native.dmId ? privateMessage : message }
                })
                native.open.remove()
                bot.rest.respond("POST /users/@me/channels", {
                    body: { id: native.dmId, type: 1, recipients: [bot.fixtures.user({ id: native.targetId })] },
                })
                let reacted = false
                bot.rest.respond(
                    (request) => new URL(request.url).pathname.endsWith("/users"),
                    () => ({
                        body: {
                            items: reacted ? [{ id: native.targetId, username: "Synthetic reactor" }] : [],
                            has_more: false,
                            next_after: null,
                        },
                    }),
                )
                yield* bot.ready()
                const channelReplies = () =>
                    sent
                        .requests()
                        .filter((request) => request.path.split("/")[2] === f.ids.channel)
                        .map((request) => (request.body as { content: string }).content)
                // Each !verify must send exactly one reply of its own
                const answer = () =>
                    Effect.gen(function* () {
                        const before = channelReplies().length
                        yield* bot.emit(
                            "MESSAGE_CREATE",
                            f.message({ content: "!verify", author: f.user({ id: native.targetId }) }),
                        )
                        yield* bot.idle()
                        const replies = channelReplies().slice(before)
                        assert.equal(replies.length, 1, `replies: ${JSON.stringify(replies)}`)
                        return replies[0]!
                    })
                assert.match(yield* answer(), /^React to the rules panel first, then send !verify again$/)
                assert.equal(verification.issues.length, 0)
                reacted = true
                assert.match(yield* answer(), /^Check your direct messages for your verification link$/)
                assert.equal(verification.issues.length, 1)
                // The backend allows one link at a time
                assert.match(yield* answer(), /^NeonFlux sent no new link/)
                // Neither a current acknowledgement alone nor the access role alone counts as verified
                for (const state of [
                    { acknowledged: true, accessRolePresent: false },
                    { acknowledged: false, accessRolePresent: true },
                ]) {
                    Object.assign(remote.acknowledgment, state)
                    verification.allowIssue()
                    assert.match(yield* answer(), /^Check your direct messages for your verification link$/)
                }
                assert.equal(verification.issues.length, 4)
                // A member whose acknowledgement is current and who holds the access role is told so, and no link is issued
                Object.assign(remote.acknowledgment, { acknowledged: true, accessRolePresent: true })
                assert.match(yield* answer(), /!verify status/)
                remote.acknowledgment.accessConfirmed = true
                assert.equal(yield* answer(), "You are already verified")
                assert.equal(verification.issues.length, 4)
                Object.assign(remote.acknowledgment, { acknowledged: false, accessRolePresent: false })
                panel.enabled = false
                assert.match(yield* answer(), /^Verification is not open right now/)
                panel.enabled = true
                remote.current.verificationEnabled = false
                assert.match(yield* answer(), /^Verification is not open right now/)
                assert.equal(verification.issues.length, 4)
                // With direct messages closed the member still gets an answer that says what to do
                remote.current.verificationEnabled = true
                verification.allowIssue()
                bot.rest.respond("POST /users/@me/channels", {
                    status: 403,
                    body: { code: "CANNOT_SEND_MESSAGES_TO_USER", message: "Cannot send messages to this user" },
                })
                assert.equal(
                    yield* answer(),
                    "NeonFlux could not send your verification link. Allow direct messages from this server, " +
                        "then send !verify again in a minute. If it keeps failing, ask server staff",
                )
                // A refused link and an edited rules panel name their own next step instead of direct messages
                const issue = verification.store.issue
                for (const [status, reply] of [
                    [429, "You asked for too many verification links. Try again in an hour or ask server staff"],
                    [403, "Verification is not open right now. Ask server staff"],
                    [
                        500,
                        "NeonFlux could not prepare your verification link. Send !verify again in a minute. If it keeps failing, ask server staff",
                    ],
                ] as const) {
                    verification.store.issue = () =>
                        Effect.fail(new VerificationStoreError({ operation: "issue", status }))
                    assert.equal(yield* answer(), reply)
                }
                verification.store.issue = issue
                const republish =
                    "The rules panel was removed or changed after it was published. Ask server staff to publish it again"
                // A change that waits for a new message leaves the posted rules as they are
                panel.revision = 2
                verification.allowIssue()
                yield* answer()
                assert.equal(verification.issues.at(-1)?.revision, 1)
                // A rules message staff deleted needs staff, not the member's direct messages
                const issued = verification.issues.length
                const deletedMessage = bot.rest.respond(
                    `GET /channels/${panel.published!.channelId}/messages/${panel.published!.messageId}`,
                    { status: 404, body: { code: "UNKNOWN_MESSAGE", message: "Unknown Message" } },
                )
                assert.equal(yield* answer(), republish)
                assert.equal(verification.issues.length, issued)
                // So does a deleted rules channel
                deletedMessage.remove()
                bot.rest.respond(`GET /channels/${panel.published!.channelId}`, {
                    status: 404,
                    body: { code: "UNKNOWN_CHANNEL", message: "Unknown Channel" },
                })
                assert.equal(yield* answer(), republish)
                assert.equal(verification.issues.length, issued)
            }),
        ),
    )
})

test("!verify review answers the administrator when the review fails", async () => {
    const f = createFixtures(),
        remote = rolesBoundary(),
        safety = boundary(),
        verification = verificationBoundary()
    verification.store.request = () => Effect.fail(new VerificationStoreError({ operation: "request", status: 404 }))
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                    createBotOptions(
                        { token, serverId: f.ids.guild, websiteUrl: "https://synthetic.neonflux.invalid" },
                        { moderation: safety.store, roles: remote.store, verification: verification.store },
                    ),
                )
                const native = nativeRoles(bot)
                native.send.remove()
                const sent = bot.rest.respond("POST /channels/:id/messages", { body: f.message() })
                yield* bot.ready()
                const answer = (authorId: string) =>
                    Effect.gen(function* () {
                        const before = sent.requests().length
                        yield* bot.emit(
                            "MESSAGE_CREATE",
                            f.message({
                                content: "!verify review synthetic-reference",
                                author: f.user({ id: authorId }),
                            }),
                        )
                        yield* bot.idle()
                        return sent
                            .requests()
                            .slice(before)
                            .map((request) => (request.body as { content: string }).content)
                    })
                assert.deepEqual(yield* answer(f.ids.user), [
                    "No verification request has that reference. Check it and try again",
                ])
                assert.deepEqual(yield* answer(native.targetId), [
                    "Only the server owner and Administrators can review verification",
                ])
                // The member left the server since the link was sent
                verification.store.request = () =>
                    Effect.succeed({
                        challengeId: "synthetic-request-id",
                        userId: "999999999999999999",
                        joinedAt: "2024-01-01T00:00:00.000000+00:00",
                        panelName: "rules",
                        revision: 1,
                        messageId: "1",
                    })
                assert.deepEqual(yield* answer(f.ids.user), [
                    "The member left or rejoined since the link was sent. They can send !verify again",
                ])
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})

test("!verify review says web verification is not set up when the deployment has no website", async () => {
    const f = createFixtures(),
        remote = rolesBoundary(),
        safety = boundary()
    await Effect.runPromise(
        Effect.scoped(
            Effect.gen(function* () {
                const bot = yield* createTestBot(
                    createBotOptions(
                        { token, serverId: f.ids.guild },
                        { moderation: safety.store, roles: remote.store },
                    ),
                )
                nativeRoles(bot).send.remove()
                const sent = bot.rest.respond("POST /channels/:id/messages", { body: f.message() })
                yield* bot.ready()
                const before = sent.requests().length
                yield* bot.emit("MESSAGE_CREATE", f.message({ content: "!verify review synthetic-reference" }))
                yield* bot.idle()
                assert.deepEqual(
                    sent
                        .requests()
                        .slice(before)
                        .map((request) => (request.body as { content: string }).content),
                    ["Web verification is not set up on this NeonFlux"],
                )
                assert.equal(bot.failures().length, 0)
            }),
        ),
    )
})
