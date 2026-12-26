import type {
    SuggestionsCardContext,
    SuggestionsCardGrant,
    SuggestionsContext,
    SuggestionsDefinition,
    SuggestionsWorkRow,
} from "@neonflux/contracts/suggestions"
import type { SuggestionsCardBinding } from "@neonflux/contracts/publishing-base"
import assert from "node:assert/strict"
import type { TestContext } from "node:test"
import schema from "../convex/schema.ts"
import { cleanupSuggestions } from "../convex/suggestionsCleanup.ts"
import { retentionPass } from "../convex/retentionStore.ts"
import { renderSuggestion, SUGGESTIONS_DAY } from "../convex/suggestionsDomain.ts"
import { convexBackend } from "./convex-backend.ts"
import { botCall } from "./bot-service.ts"
import { scopedTest } from "./test-env.ts"

const secret = "synthetic-suggestions-secret-not-a-credential-000"
const test = scopedTest({
    env: { NEONFLUX_SERVER_ID: "1", NEONFLUX_BOT_API_SECRET: secret },
})
const modules = {
    "../convex/schema.ts": () => import("../convex/schema.ts"),
    "../convex/botService.ts": () => import("../convex/botService.ts"),
    "../convex/suggestions.ts": () => import("../convex/suggestions.ts"),
    "../convex/suggestionsWork.ts": () => import("../convex/suggestionsWork.ts"),
    "../convex/suggestionsCleanup.ts": () => import("../convex/suggestionsCleanup.ts"),
    "../convex/schedulesDelivery.ts": () => import("../convex/schedulesDelivery.ts"),
    "../convex/milestonesDelivery.ts": () => import("../convex/milestonesDelivery.ts"),
    "../convex/levelingWork.ts": () => import("../convex/levelingWork.ts"),
    "../convex/metadataLogsWork.ts": () => import("../convex/metadataLogsWork.ts"),
    "../convex/publishing.ts": () => import("../convex/publishing.ts"),
    "../convex/moderation.ts": () => import("../convex/moderation.ts"),
    "../convex/_generated/api.js": () => import("../convex/_generated/api.js"),
    "../convex/_generated/server.js": () => import("../convex/_generated/server.js"),
}
const owner = {
    originServerId: "1",
    userId: "10",
    roleIds: [],
    isOwner: true,
    isAdministrator: false,
    nativePermissionAuthorized: true,
}
async function read(response: Response): Promise<any> {
    assert.equal(response.status, 200, JSON.stringify(await response.clone().json()))
    return response.json()
}
async function status(response: Response, expected: number) {
    assert.equal(response.status, expected, JSON.stringify(await response.clone().json()))
    assert(!JSON.stringify(await response.json()).includes(secret))
}
async function fixture(t: TestContext) {
    let now = Date.parse("2026-01-01T00:00:00Z"),
        sequence = 1000
    t.mock.method(Date, "now", () => now)
    const db = convexBackend(modules),
        source = () => ({ serverId: "1", messageId: String(++sequence), createdAt: now })
    const context = (
        userId = "10",
        channelId = "30",
        joinedAt = "2024-01-01T00:00:00.000001Z",
    ): SuggestionsContext => ({
        observedAt: now,
        actor: { ...owner, userId, isOwner: userId === "10", isAdministrator: userId === "11" },
        channelId,
        botId: "999",
        botAuthorized: true,
        actorAuthorized: true,
        member: {
            userId,
            joinedAt,
            roleIds: [],
            isBot: false,
            timeoutUntil: null,
            canView: true,
            canReadHistory: true,
        },
    })
    const cardContext = (channelId = "30"): SuggestionsCardContext => ({
        observedAt: now,
        channelId,
        botId: "999",
        botAuthorized: true,
    })
    const http = (path: string, body: unknown, auth = true) => botCall(db, path, body, auth ? {} : { secret: null })
    const manage = (operation: unknown, current = context()) =>
        http("/suggestions/manage", { ...source(), context: current, operation })
    const member = (operation: unknown, current = context("20")) =>
        http("/suggestions/member", { ...source(), context: current, operation })
    const query = (operation: unknown, current = context()) =>
        http("/suggestions/query", { serverId: "1", context: current, operation })
    const work = (operation: unknown) => http("/suggestions/work", { serverId: "1", operation })
    const binding = (row: SuggestionsCardBinding): SuggestionsCardBinding => ({
        suggestionNo: row.suggestionNo,
        cardGeneration: row.cardGeneration,
        desiredRevision: row.desiredRevision,
    })
    const reserve = (row: SuggestionsCardBinding, proof: unknown = cardContext()) =>
        work({ type: "reserve", binding: binding(row), context: proof })
    const dispatch = (grant: SuggestionsCardGrant, proof: unknown = cardContext(), claimToken = "a".repeat(32)) =>
        http("/publishing/dispatch", {
            serverId: "1",
            postNo: grant.postNo,
            attemptId: grant.attemptId,
            generation: grant.generation,
            sourceId: grant.sourceId,
            claimToken,
            suggestionContext: proof,
        })
    const outcome = (grant: SuggestionsCardGrant, value = "sent", claimToken: string | undefined = "a".repeat(32)) =>
        http("/publishing/outcome", {
            serverId: "1",
            postNo: grant.postNo,
            attemptId: grant.attemptId,
            generation: grant.generation,
            sourceId: grant.sourceId,
            outcome: value,
            ...(claimToken ? { claimToken } : {}),
            ...(value === "sent" ? { messageId: grant.messageId ?? "8000" } : {}),
        })
    const open = async () => {
        await read(await manage({ type: "configure", expectedRevision: 1, channelId: "30" }))
        await read(await manage({ type: "settings", expectedRevision: 2, enabled: true }))
    }
    const submit = (body = "Immutable proposition", current = context("20")) =>
        member({ type: "submit", text: body }, current)
            .then(read)
            .then((r) => r.suggestion as SuggestionsDefinition)
    const show = (suggestionNo = 1) =>
        query({ type: "show", suggestionNo })
            .then(read)
            .then((r) => r.suggestion as SuggestionsDefinition)
    const cards = () =>
        work({ type: "list" })
            .then(read)
            .then((r) => r.cards as SuggestionsWorkRow[])
    const vote = async (choice = "up", userId = "20", proof = context(userId), suggestionNo = 1) =>
        member({ type: "vote", suggestionNo, choice }, proof)
    const publish = async () => {
        now += 5000
        const grant = (await read(await reserve((await cards())[0]!))).grant as SuggestionsCardGrant
        assert((await read(await dispatch(grant))).claimed)
        await read(await outcome(grant))
        return grant
    }
    const cleanup = () => db.run((ctx) => retentionPass(ctx, cleanupSuggestions))
    const publication = () => query({ type: "publication", suggestionNo: 1 }).then(read)
    const postBinding = async () => {
        const value = await publication()
        return {
            suggestionNo: 1,
            expectedRevision: value.suggestion.revision,
            cardGeneration: value.suggestion.cardGeneration,
            postNo: value.post.postNo,
            attemptId: value.post.attempt.attemptId,
            expectedGeneration: value.post.generation,
        }
    }
    return {
        db,
        source,
        context,
        cardContext,
        http,
        manage,
        member,
        query,
        work,
        binding,
        reserve,
        dispatch,
        outcome,
        open,
        submit,
        show,
        cards,
        vote,
        publish,
        cleanup,
        publication,
        postBinding,
        now: () => now,
        advance: (ms: number) => {
            now += ms
        },
    }
}

test("Suggestion indexes are distinct and cards expose aggregate opinion without voter identities", () => {
    for (const name of [
        "suggestionSettings",
        "suggestions",
        "suggestionVotes",
        "suggestionReceipts",
        "publishingPosts",
        "publishingAttempts",
    ] as const) {
        const indexes = schema.tables[name][" indexes"]().map((index) => JSON.stringify(index.fields))
        assert.equal(new Set(indexes).size, indexes.length, name)
    }
    const rendered = renderSuggestion(
        {
            suggestionNo: 1,
            authorId: "20",
            text: "Public proposition",
            state: "planned",
            up: 4,
            down: 2,
            reason: "Public reason",
        },
        "!",
    )
    assert.equal(rendered.embed!.description, "Public proposition")
    assert.deepEqual(
        rendered.embed!.fields!.map((field) => [field.name, field.value]),
        [
            ["Author", "<@20>"],
            ["Status", "Planned"],
            ["Votes", "4 up, 2 down"],
            ["Reason", "Public reason"],
            ["Vote", "React 👍 or 👎, or send `!suggest vote 1 up` or `down` here"],
        ],
    )
    assert(!JSON.stringify(rendered).includes("joinedAt"))
    const row = { suggestionNo: 3, authorId: "20", text: "Public proposition", up: 0, down: 0 }
    assert.equal(
        renderSuggestion({ ...row, state: "under-review" }, "?").embed!.fields!.at(-1)!.value,
        "React 👍 or 👎, or send `?suggest vote 3 up` or `down` here",
    )
    // A closed suggestion takes no votes, so its card no longer asks for them
    for (const state of ["completed", "declined", "withdrawn"] as const)
        assert.deepEqual(
            renderSuggestion({ ...row, state }, "!").embed!.fields!.map((field) => field.name),
            ["Author", "Status", "Votes"],
        )
})

test("Suggestions start disabled and use actual manager and member contexts", async (t) => {
    const f = await fixture(t)
    assert.equal((await read(await f.query({ type: "settings" }))).settings.enabled, false)
    await status(await f.member({ type: "submit", text: "Test" }), 403)
    await status(await f.manage({ type: "configure", expectedRevision: 1, channelId: "30" }, f.context("20")), 403)
    await status(
        await f.http(
            "/suggestions/query",
            { serverId: "1", context: f.context(), operation: { type: "settings" } },
            false,
        ),
        401,
    )
    await f.open()
    const suggestion = await f.submit()
    assert.equal(suggestion.authorId, "20")
    assert.equal(suggestion.state, "under-review")
    const receipts = await f.db.run((ctx) => ctx.db.query("suggestionReceipts").collect())
    assert(!JSON.stringify(receipts).includes("Immutable proposition"))
    assert(receipts.every((r) => /^[a-f0-9]{64}$/.test(r.operationKey)))
})

test("Submission anchor survives receipt expiry and exact original replay returns the retained suggestion", async (t) => {
    const f = await fixture(t)
    await f.open()
    const source = f.source(),
        operation = { type: "submit", text: "Original" }
    const original = await read(await f.http("/suggestions/member", { ...source, context: f.context("20"), operation }))
    f.advance(SUGGESTIONS_DAY + 1)
    await f.cleanup()
    const replay = await read(await f.http("/suggestions/member", { ...source, context: f.context("20"), operation }))
    assert.equal(replay.duplicate, true)
    assert.equal(replay.suggestion.suggestionNo, original.suggestion.suggestionNo)
    await status(
        await f.http("/suggestions/member", {
            ...source,
            context: f.context("20"),
            operation: { ...operation, text: "Changed" },
        }),
        409,
    )
    assert.equal((await f.db.run((ctx) => ctx.db.query("suggestions").collect())).length, 1)
})

test("Clear keeps a lifetime source tombstone, duplicate binding and older IDs cannot resurrect a vote", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    await read(await f.vote())
    const source = f.source(),
        operation = { type: "vote", suggestionNo: 1, choice: "clear" }
    await read(await f.http("/suggestions/member", { ...source, context: f.context("20"), operation }))
    f.advance(SUGGESTIONS_DAY + 1)
    await f.cleanup()
    await status(
        await f.http("/suggestions/member", {
            ...source,
            createdAt: f.now(),
            context: f.context("20"),
            operation: { ...operation, choice: "up" },
        }),
        409,
    )
    const stale = await read(
        await f.http("/suggestions/member", {
            serverId: "1",
            messageId: String(Number(source.messageId) - 1),
            createdAt: f.now(),
            context: f.context("20"),
            operation: { ...operation, choice: "up" },
        }),
    )
    assert.equal(stale.accepted, false)
    const suggestion = await f.show()
    assert.equal(suggestion.up, 0)
    assert.equal(suggestion.voters, 1)
    assert.equal((await f.db.run((ctx) => ctx.db.query("suggestionVotes").collect()))[0]!.choice, "clear")
})

test("Rejoin replaces one account opinion and protects raw epoch and observed-time fences", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    await read(await f.vote())
    const newer = f.context("20", "30", "2025-01-01T00:00:00.000002Z")
    const changed = await read(await f.vote("down", "20", newer))
    assert.equal(changed.suggestion.up, 0)
    assert.equal(changed.suggestion.down, 1)
    assert.equal(changed.suggestion.voters, 1)
    const oldEpoch = await read(await f.vote("up", "20"))
    assert.equal(oldEpoch.accepted, false)
    assert.equal((await f.show()).down, 1)
})

test("First dirty due time is fixed and returned discovery rows remain actionable after rescan metadata", async (t) => {
    const f = await fixture(t)
    await f.open()
    const submitted = await f.submit()
    assert.deepEqual(await f.cards(), [])
    f.advance(4000)
    await read(await f.vote())
    f.advance(1000)
    const row = (await f.cards())[0]!
    assert.equal(row.dueAt, submitted.createdAt + 5000)
    assert(row.nextCheckAt > f.now())
    const grant = (await read(await f.reserve(row))).grant as SuggestionsCardGrant
    assert.equal(grant.actorId, "999")
    assert.equal(grant.source.type, "suggestion-card")
    assert.equal(grant.consumer.desiredRevision, 2)
    assert.equal((await read(await f.reserve(row))).grant.attemptId, grant.attemptId)
    assert((await read(await f.dispatch(grant))).claimed)
    assert.equal((await read(await f.dispatch(grant))).claimed, false)
})

test("A suggestion card asks for votes with the server's prefix", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.db.run((ctx) =>
        ctx.db.insert("generalSettings", { serverId: "1", prefix: "?", revision: 1, updatedAt: 0, updatedBy: "10" }),
    )
    const submitted = await f.submit()
    f.advance(5000)
    const grant = (await read(await f.reserve((await f.cards())[0]!))).grant as SuggestionsCardGrant
    assert.deepEqual(grant.content.embed!.fields!.at(-1), {
        name: "Vote",
        value: `React 👍 or 👎, or send \`?suggest vote ${submitted.suggestionNo} up\` or \`down\` here`,
    })
})

test("Unclaimed stale snapshots cannot dispatch and new reservations serialize on the same post", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    f.advance(5000)
    const old = (await read(await f.reserve((await f.cards())[0]!))).grant as SuggestionsCardGrant
    await read(await f.vote())
    assert.equal((await read(await f.dispatch(old))).claimed, false)
    const current = await f.show(),
        reserved = await Promise.all([f.reserve(current), f.reserve(current)])
    const a = (await read(reserved[0]!)).grant as SuggestionsCardGrant,
        b = (await read(reserved[1]!)).grant as SuggestionsCardGrant
    assert.equal(a.postNo, old.postNo)
    assert.equal(a.attemptId, b.attemptId)
    assert.notEqual(a.attemptId, old.attemptId)
    assert((await read(await f.dispatch(a))).claimed)
    const attempts = await f.db.run((ctx) => ctx.db.query("publishingAttempts").collect())
    assert.equal(attempts.filter((a) => a.outcome === "pending").length, 1)
})

test("Vote after claim preserves old actual outcome and queues a bounded same-card edit", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    f.advance(5000)
    const first = (await read(await f.reserve((await f.cards())[0]!))).grant as SuggestionsCardGrant
    assert((await read(await f.dispatch(first))).claimed)
    await read(await f.vote())
    await status(await f.reserve(await f.show()), 409)
    await read(await f.outcome(first))
    const dirty = await f.show()
    assert.equal(dirty.publishedRevision, 1)
    assert.equal(dirty.desiredRevision, 2)
    assert.equal(dirty.cardState, "queued")
    const edit = (await read(await f.reserve((await f.cards())[0]!))).grant as SuggestionsCardGrant
    assert.equal(edit.action, "edit")
    assert.equal(edit.postNo, first.postNo)
    assert.equal(edit.messageId, "8000")
    assert.deepEqual(edit.expectedContent, first.canonicalContent)
    assert((await read(await f.dispatch(edit))).claimed)
    await read(await f.outcome(edit))
    assert.equal((await f.show()).cardStale, false)
    const state = (await read(await f.query({ type: "settings" }))).settings
    assert.equal(state.dirty, 0)
    assert.equal(state.blocked, 0)
})

test("Unknown claimed work blocks automation without losing canonical votes, and exact reconcile retains evidence", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    await f.publish()
    await read(await f.vote())
    f.advance(5000)
    const edit = (await read(await f.reserve((await f.cards())[0]!))).grant as SuggestionsCardGrant
    await read(await f.dispatch(edit))
    await read(await f.outcome(edit, "uncertain"))
    await read(await f.vote("down"))
    assert.equal((await f.show()).cardState, "blocked")
    assert.deepEqual(await f.cards(), [])
    await status(await f.reserve(await f.show()), 409)
    f.advance(190000)
    const binding = await f.postBinding()
    const result = await read(
        await f.manage({
            type: "reconcile",
            ...binding,
            observation: {
                observedAt: f.now(),
                messageId: edit.messageId!,
                channelId: "30",
                botId: "999",
                content: edit.canonicalContent,
            },
        }),
    )
    assert.equal(result.post.attempt.outcome, "uncertain")
    assert.equal(result.post.attempt.resolution.matched, "intended")
    assert.equal(result.suggestion.publishedRevision, edit.consumer.desiredRevision)
    assert.equal(result.suggestion.cardState, "queued")
    assert.equal((await f.cards()).length, 1)
})

test("Known typed absence replacement is explicit and keeps old settled publisher evidence", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    const old = await f.publish()
    const binding = await f.postBinding(),
        observation = { status: "absent", observedAt: f.now(), messageId: "8000", channelId: "30", botId: "999" }
    const early = await f.manage({ type: "replace", ...binding, observation, confirm: true })
    const answer = (await early.json()) as { code?: string; error?: string }
    // Inside the protection window the refusal says to wait
    assert.deepEqual([early.status, answer.code], [409, "REFUSED"])
    assert.match(answer.error!, /not settled yet\. Wait a few minutes/)
    f.advance(190000)
    await status(
        await f.manage({
            type: "replace",
            ...binding,
            observation: { ...observation, observedAt: f.now(), messageId: "8001" },
            confirm: true,
        }),
        409,
    )
    await read(
        await f.manage({
            type: "replace",
            ...binding,
            observation: { ...observation, observedAt: f.now() },
            confirm: true,
        }),
    )
    const row = await f.show()
    assert.equal(row.cardGeneration, 2)
    assert.equal(row.postNo, undefined)
    f.advance(5000)
    const grant = (await read(await f.reserve((await f.cards())[0]!))).grant as SuggestionsCardGrant
    assert.equal(grant.action, "send")
    assert.notEqual(grant.postNo, old.postNo)
    assert.equal((await f.db.run((ctx) => ctx.db.query("publishingPosts").collect())).length, 2)
})

test("A deleted card stops updating until staff replace it, which needs no wait after an edit that was never sent", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    const old = await f.publish()
    await read(await f.vote())
    f.advance(190000)
    const row = (await f.cards())[0]!,
        edit = (await read(await f.reserve(row))).grant as SuggestionsCardGrant
    assert.equal(edit.action, "edit")
    // The bot found the message gone before it sent the edit
    await read(await f.outcome(edit, "failed", ""))
    await read(await f.work({ type: "defer", binding: f.binding(row), gone: true }))
    assert.deepEqual([(await f.show()).cardState, (await f.show()).cardGone], ["blocked", true])
    // Neither time nor another vote brings the card back into work
    f.advance(SUGGESTIONS_DAY)
    await read(await f.vote("down", "21"))
    assert.deepEqual(await f.cards(), [])
    assert.equal((await f.db.run((ctx) => ctx.db.query("publishingAttempts").collect())).length, 2)
    const replaced = (
        await read(
            await f.manage({
                type: "replace",
                ...(await f.postBinding()),
                observation: {
                    status: "absent",
                    observedAt: f.now(),
                    messageId: "8000",
                    channelId: "30",
                    botId: "999",
                },
                confirm: true,
            }),
        )
    ).suggestion as SuggestionsDefinition
    assert.deepEqual([replaced.cardState, replaced.cardGone, replaced.up, replaced.down], ["queued", undefined, 1, 1])
    f.advance(5000)
    const next = (await read(await f.reserve((await f.cards())[0]!))).grant as SuggestionsCardGrant
    assert.equal(next.action, "send")
    assert.notEqual(next.postNo, old.postNo)
})

test("A card found missing can be replaced at once, since its last edit was never sent", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    await f.publish()
    await read(await f.vote())
    f.advance(190000)
    const edit = (await read(await f.reserve((await f.cards())[0]!))).grant as SuggestionsCardGrant
    await read(await f.outcome(edit, "failed", ""))
    await read(
        await f.manage({
            type: "replace",
            ...(await f.postBinding()),
            observation: { status: "absent", observedAt: f.now(), messageId: "8000", channelId: "30", botId: "999" },
            confirm: true,
        }),
    )
    assert.equal((await f.show()).cardGeneration, 2)
})

test("Frozen destinations and fresh visibility protect all interfaces while card automation acts as the bot", async (t) => {
    const f = await fixture(t)
    await f.open()
    const original = await f.submit()
    await read(await f.manage({ type: "configure", expectedRevision: 3, channelId: "31" }, f.context("10", "31")))
    const next = await f.submit("New destination", f.context("20", "31"))
    assert.equal(original.channelId, "30")
    assert.equal(next.channelId, "31")
    for (const operation of [
        { type: "show", suggestionNo: 1 },
        { type: "mine", suggestionNo: 1 },
        { type: "publication", suggestionNo: 1 },
    ])
        await status(await f.query(operation, f.context("20", "31")), 403)
    const hidden = { ...f.context("20"), member: { ...f.context("20").member!, canView: false } }
    await status(await f.query({ type: "show", suggestionNo: 1 }, hidden), 403)
    f.advance(5000)
    // The card contract requires botAuthorized: true, so false is malformed input
    await status(await f.reserve(await f.show(), { ...f.cardContext(), botAuthorized: false }), 400)
    await status(await f.reserve(await f.show(), f.cardContext("31")), 403)
    await status(await f.reserve(await f.show(), f.context("10")), 400)
    const grant = (await read(await f.reserve(await f.show()))).grant
    assert.equal(grant.actorId, "999")
    assert.equal(grant.botId, "999")
})

test("Disable preserves opinion and author withdrawal, blocks claims, and re-enable resumes latest valid state", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    f.advance(5000)
    const grant = (await read(await f.reserve((await f.cards())[0]!))).grant as SuggestionsCardGrant
    await read(await f.manage({ type: "settings", expectedRevision: 3, enabled: false }))
    assert.equal((await read(await f.dispatch(grant))).claimed, false)
    await status(await f.vote(), 403)
    await read(await f.member({ type: "withdraw", suggestionNo: 1, expectedRevision: 1, confirm: true }))
    assert.equal((await f.show()).state, "withdrawn")
    await read(await f.manage({ type: "settings", expectedRevision: 4, enabled: true }))
    const next = (await read(await f.reserve(await f.show()))).grant as SuggestionsCardGrant
    assert.equal(next.content.embed!.fields![1]!.value, "Withdrawn")
    await status(
        await f.manage({ type: "status", suggestionNo: 1, expectedRevision: 2, state: "planned", reason: "Reopen" }),
        409,
    )
})

test("Staff states keep the latest public reason and actor, reopen unexpired terminal state", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    await read(await f.vote())
    await read(
        await f.manage(
            { type: "status", suggestionNo: 1, expectedRevision: 1, state: "completed", reason: "Shipped" },
            f.context("11"),
        ),
    )
    await status(await f.vote("down"), 403)
    await read(
        await f.manage({ type: "status", suggestionNo: 1, expectedRevision: 2, state: "planned", reason: "Follow-up" }),
    )
    assert.equal((await f.show()).historyExpiresAt, undefined)
    const row = await f.show()
    assert.equal(row.reason, "Follow-up")
    assert.equal(row.statusBy, "10")
    assert.equal(row.revision, 3)
    await read(await f.vote("down"))
})

test("Logical terminal expiry precedes cleanup, while unresolved ownership remains physically retained", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    f.advance(5000)
    const grant = (await read(await f.reserve((await f.cards())[0]!))).grant as SuggestionsCardGrant
    await read(await f.dispatch(grant))
    await read(await f.outcome(grant, "uncertain"))
    await read(await f.member({ type: "withdraw", suggestionNo: 1, expectedRevision: 1, confirm: true }))
    f.advance(180 * SUGGESTIONS_DAY + 1)
    await status(await f.query({ type: "show", suggestionNo: 1 }), 404)
    await f.cleanup()
    assert.equal((await f.db.run((ctx) => ctx.db.query("suggestions").collect())).length, 1)
    await status(await f.manage({ type: "forget", suggestionNo: 1, expectedRevision: 2, confirm: true }), 409)
})

test("Bounded terminal forgetting removes exact vote/tombstone/counter/source data and preserves another suggestion", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    await f.publish()
    await f.submit("Preserved")
    for (let i = 0; i < 23; i++) await read(await f.vote(i % 2 ? "up" : "clear", String(100 + i)))
    await read(await f.member({ type: "withdraw", suggestionNo: 1, expectedRevision: 1, confirm: true }))
    const first = await read(await f.manage({ type: "forget", suggestionNo: 1, expectedRevision: 2, confirm: true }))
    assert.equal(first.complete, false)
    assert.equal(first.removed, 20)
    const second = await read(
        await f.manage({ type: "forget", suggestionNo: 1, expectedRevision: first.revision, confirm: true }),
    )
    assert.equal(second.complete, true)
    const state = (await read(await f.query({ type: "settings" }))).settings
    assert.equal(state.suggestions, 1)
    assert.equal(state.voters, 0)
    assert.equal(state.dirty, 1)
    assert.equal((await f.show(2)).text, "Preserved")
    assert.equal((await f.db.run((ctx) => ctx.db.query("publishingPosts").collect())).length, 0)
    assert.equal((await f.db.run((ctx) => ctx.db.query("publishingAttempts").collect())).length, 0)
})

test("Votes have no cap, so a busy server's 10,001st vote counts", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    await f.db.run(async (ctx) => {
        const settings = await ctx.db.query("suggestionSettings").first()
        await ctx.db.patch(settings!._id, { voters: 10000 })
    })
    await read(await f.vote("up"))
    assert.equal((await read(await f.query({ type: "settings" }))).settings.voters, 10001)
})

test("A server keeps suggestions past 1,000, and the card index pages through them", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit("Synthetic first")
    // 199 more retained suggestions without cards, with the server's count at the old limit of 1,000
    await f.db.run(async (ctx) => {
        const { _id, _creationTime, ...fields } = (await ctx.db.query("suggestions").first())!
        await ctx.db.patch(_id, { dirty: false, cardState: "current" })
        for (let suggestionNo = 2; suggestionNo <= 200; suggestionNo++)
            await ctx.db.insert("suggestions", { ...fields, suggestionNo, dirty: false, cardState: "current" })
        const state = (await ctx.db.query("suggestionSettings").first())!
        await ctx.db.patch(state._id, { suggestions: 1000, nextSuggestionNo: 201, dirty: 0 })
    })
    assert.equal((await f.submit("Synthetic past the old limit")).suggestionNo, 201)
    await f.publish()
    assert.equal((await read(await f.query({ type: "settings" }))).settings.suggestions, 1001)
    const first = await read(await f.work({ type: "card-index" }))
    assert.deepEqual(first.cards, [])
    assert.equal(typeof first.cursor, "string")
    const second = await read(await f.work({ type: "card-index", cursor: first.cursor }))
    assert.deepEqual(second, {
        type: "card-index",
        cards: [{ suggestionNo: 201, channelId: "30", cardChannelId: "30", messageId: "8000" }],
    })
    // A vote still counts while 1,000 other cards wait for an update
    await f.db.run(async (ctx) => {
        const state = (await ctx.db.query("suggestionSettings").first())!
        await ctx.db.patch(state._id, { dirty: 1000 })
    })
    assert.equal((await read(await f.vote("up", "21", f.context("21"), 201))).suggestion.up, 1)
})

test("Fair bounded discovery traverses twenty-row pages and does not delay returned work", async (t) => {
    const f = await fixture(t)
    await f.open()
    for (let i = 0; i < 23; i++) await f.submit(`Suggestion ${i}`)
    f.advance(5000)
    const first = await read(await f.work({ type: "list" }))
    assert.equal(first.cards.length, 20)
    assert.equal(first.hasMore, true)
    const second = await read(await f.work({ type: "list", cursor: first.nextCursor }))
    assert.equal(second.cards.length, 3)
    assert.equal(second.hasMore, false)
    assert.equal(new Set([...first.cards, ...second.cards].map((r) => r.suggestionNo)).size, 23)
    assert.equal((await read(await f.reserve(first.cards[0]))).type, "reserved")
})

test("DEFCON and participant protections pause new votes and dispatch while restricted withdrawal and disable remain available", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    const timedOut = {
        ...f.context("20"),
        member: { ...f.context("20").member!, timeoutUntil: new Date(f.now() + 60000).toISOString() },
    }
    await status(await f.vote("up", "20", timedOut), 403)
    await read(
        await f.http("/moderation/manage", {
            ...f.source(),
            actor: owner,
            operation: { type: "settings", patch: { defcon: 2 } },
        }),
    )
    await status(await f.vote(), 403)
    assert.equal((await f.show()).state, "under-review")
    await read(await f.member({ type: "withdraw", suggestionNo: 1, expectedRevision: 1, confirm: true }, timedOut))
    await read(
        await f.http("/moderation/manage", {
            ...f.source(),
            actor: owner,
            operation: { type: "settings", patch: { defcon: 1 } },
        }),
    )
    await read(await f.manage({ type: "settings", expectedRevision: 3, enabled: false }))
    assert.equal((await read(await f.query({ type: "settings" }))).settings.enabled, false)
})

test("Cards wait without polling while DEFCON is below 3, and update once DEFCON 3 allows it", async (t) => {
    const f = await fixture(t)
    t.mock.timers.enable({ apis: ["setTimeout"] })
    await f.open()
    await f.submit()
    const defcon = async (level: 1 | 2 | 3) => {
        await read(
            await f.http("/moderation/manage", {
                ...f.source(),
                actor: owner,
                operation: { type: "settings", patch: { defcon: level } },
            }),
        )
        await f.db.finishAllScheduledFunctions(() => t.mock.timers.tick(0))
    }
    // The servers the work dispatcher lists for the suggestions worker, which wakes the bot
    const due = async () => (await read(await f.http("/service/work", { cursor: null }))).kinds.suggestions
    f.advance(5000)
    for (const level of [2, 1] as const) {
        await defcon(level)
        assert.deepEqual(await due(), [])
        assert.deepEqual(await f.cards(), [])
        f.advance(3600000)
        assert.deepEqual(await due(), [])
        assert.deepEqual(await f.cards(), [])
    }
    // Returning to DEFCON 3 tells the bot at once, rather than at its next idle pass
    const signal = () => f.db.run(async (ctx) => (await ctx.db.query("workSignal").first())?.version ?? 0)
    const before = await signal()
    await defcon(3)
    assert.ok((await signal()) > before)
    assert.deepEqual(await due(), ["1"])
    assert.deepEqual(
        (await f.cards()).map((card) => card.suggestionNo),
        [1],
    )
})

test("Clearing the destination turns suggestions off and a new channel can be chosen again", async (t) => {
    const f = await fixture(t)
    await f.open()
    const cleared = await read(
        await f.manage({ type: "configure", expectedRevision: 3, channelId: null }, f.context("10")),
    )
    assert.equal(cleared.settings.channelId, undefined)
    assert.equal(cleared.settings.enabled, false)
    await status(await f.manage({ type: "settings", expectedRevision: 4, enabled: true }), 409)
    const again = await read(
        await f.manage({ type: "configure", expectedRevision: 4, channelId: "31" }, f.context("10", "31")),
    )
    assert.equal(again.settings.channelId, "31")
})
test("Quarantine and configured verification independently reject participation without affecting historical opinion", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    await read(await f.vote())
    await read(
        await f.http("/moderation/manage", {
            ...f.source(),
            actor: owner,
            operation: {
                type: "action",
                action: { type: "quarantine", targetId: "20", durationSeconds: 60, reason: "Synthetic quarantine" },
                context: {
                    botActionAuthorized: true,
                    actorCanManageTarget: true,
                    botCanManageTarget: true,
                    targetProtected: false,
                    botId: "999",
                    currentTimeoutUntil: null,
                },
            },
        }),
    )
    await status(await f.vote("down"), 403)
    assert.equal((await read(await f.query({ type: "mine", suggestionNo: 1 }, f.context("20")))).vote.choice, "up")
    await f.db.run(async (ctx) => {
        await ctx.db.insert("rolePanels", {
            serverId: "1",
            name: "verify",
            kind: "verification",
            enabled: false,
            revision: 1,
            exclusive: false,
            mappings: [{ emoji: "ok", roleId: "40", prerequisiteRoleIds: [], exclusionRoleIds: [] }],
            withdrawing: false,
        })
    })
    await status(await f.vote("down", "21"), 403)
    assert.equal((await f.show()).up, 1)
})

test("Expired unclaimed reservations may resume with a new exact attempt, claimed abandoned work never auto-replays", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    f.advance(5000)
    const first = (await read(await f.reserve((await f.cards())[0]!))).grant as SuggestionsCardGrant
    f.advance(190001)
    assert.equal((await read(await f.dispatch(first))).claimed, false)
    const next = (await read(await f.reserve(await f.show()))).grant as SuggestionsCardGrant
    assert.equal(next.postNo, first.postNo)
    assert.notEqual(next.attemptId, first.attemptId)
    assert((await read(await f.dispatch(next))).claimed)
    f.advance(190001)
    assert.deepEqual(await f.cards(), [])
    await status(await f.reserve(await f.show()), 409)
    assert.equal((await f.show()).cardState, "blocked")
})

test("Late outcomes after reconciliation are refused and cannot clear dirty work after a newer edit reservation", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    await f.publish()
    await read(await f.vote())
    f.advance(5000)
    const unknown = (await read(await f.reserve((await f.cards())[0]!))).grant as SuggestionsCardGrant
    await read(await f.dispatch(unknown))
    await read(await f.outcome(unknown, "uncertain"))
    await read(await f.vote("down"))
    f.advance(190001)
    await read(
        await f.manage({
            type: "reconcile",
            ...(await f.postBinding()),
            observation: {
                observedAt: f.now(),
                messageId: unknown.messageId!,
                channelId: "30",
                botId: "999",
                content: unknown.canonicalContent,
            },
        }),
    )
    const next = (await read(await f.reserve(await f.show()))).grant as SuggestionsCardGrant
    await status(await f.outcome(unknown), 409)
    const row = await f.show()
    assert.equal(row.attemptId, next.attemptId)
    assert.equal(row.cardState, "reserved")
    assert.equal(row.cardStale, true)
    assert((await read(await f.dispatch(next))).claimed)
    await read(await f.outcome(next))
    assert.equal((await f.show()).cardStale, false)
})

test("Expiry cleanup traverses unresolved heads fairly and retains the original logical expiry", async (t) => {
    const f = await fixture(t)
    await f.open()
    for (let i = 0; i < 21; i++) {
        const row = await f.submit(`Retained ${i}`)
        f.advance(5000)
        if (i < 20) {
            const grant = (await read(await f.reserve(row))).grant as SuggestionsCardGrant
            await read(await f.dispatch(grant))
            await read(await f.outcome(grant, "uncertain"))
        }
        await read(
            await f.member({ type: "withdraw", suggestionNo: row.suggestionNo, expectedRevision: 1, confirm: true }),
        )
    }
    f.advance(180 * SUGGESTIONS_DAY + 1)
    const original = await f.db.run((ctx) =>
        ctx.db
            .query("suggestions")
            .withIndex("by_number", (q) => q.eq("serverId", "1").eq("suggestionNo", 1))
            .unique(),
    )
    await f.cleanup()
    await f.cleanup()
    const rows = await f.db.run((ctx) => ctx.db.query("suggestions").collect())
    assert.equal(rows.length, 20)
    assert(!rows.some((r) => r.suggestionNo === 21))
    assert.equal(rows.find((r) => r.suggestionNo === 1)!.historyExpiresAt, original!.historyExpiresAt)
    await status(await f.query({ type: "show", suggestionNo: 1 }), 404)
})

test("Expired known ownership can still reconcile for exact settled forgetting without reopening native work", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    f.advance(5000)
    const grant = (await read(await f.reserve((await f.cards())[0]!))).grant as SuggestionsCardGrant
    await read(await f.dispatch(grant))
    await read(
        await f.http("/publishing/outcome", {
            serverId: "1",
            postNo: grant.postNo,
            attemptId: grant.attemptId,
            generation: grant.generation,
            sourceId: grant.sourceId,
            claimToken: "a".repeat(32),
            outcome: "uncertain",
            messageId: "8000",
        }),
    )
    await read(await f.member({ type: "withdraw", suggestionNo: 1, expectedRevision: 1, confirm: true }))
    f.advance(180 * SUGGESTIONS_DAY + 1)
    const binding = await f.postBinding()
    const result = await read(
        await f.manage({
            type: "reconcile",
            ...binding,
            observation: {
                observedAt: f.now(),
                messageId: "8000",
                channelId: "30",
                botId: "999",
                content: grant.canonicalContent,
            },
        }),
    )
    assert.equal(result.post.attempt.outcome, "uncertain")
    assert.equal(result.post.attempt.resolution.matched, "intended")
    assert.deepEqual(await f.cards(), [])
    await status(await f.reserve(result.suggestion), 404)
    await read(await f.manage({ type: "forget", suggestionNo: 1, expectedRevision: 2, confirm: true }))
    assert.equal((await f.db.run((ctx) => ctx.db.query("suggestions").collect())).length, 0)
})

test("A contradictory canonical observation restores blocked recovery and cannot leave a falsely current card", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    f.advance(5000)
    const grant = (await read(await f.reserve((await f.cards())[0]!))).grant as SuggestionsCardGrant
    await read(await f.dispatch(grant))
    await read(
        await f.http("/publishing/outcome", {
            serverId: "1",
            postNo: grant.postNo,
            attemptId: grant.attemptId,
            generation: grant.generation,
            sourceId: grant.sourceId,
            claimToken: "a".repeat(32),
            outcome: "uncertain",
            messageId: "8000",
        }),
    )
    f.advance(190001)
    const binding = await f.postBinding(),
        observation = {
            observedAt: f.now(),
            messageId: "8000",
            channelId: "30",
            botId: "999",
            content: grant.canonicalContent,
        }
    await read(await f.manage({ type: "reconcile", ...binding, observation }))
    assert.equal((await f.show()).cardStale, false)
    f.advance(1)
    const contradictory = await read(
        await f.manage({
            type: "reconcile",
            ...binding,
            observation: { ...observation, observedAt: f.now(), content: { content: "Synthetic unrelated baseline" } },
        }),
    )
    assert.equal(contradictory.post.attempt.resolution, undefined)
    assert.equal(contradictory.suggestion.cardState, "blocked")
    assert.equal(contradictory.suggestion.cardStale, true)
    assert.equal((await read(await f.query({ type: "settings" }))).settings.blocked, 1)
    assert.deepEqual(await f.cards(), [])
})

test("A forum card creates its post once, and later edits and status changes find the card in that post", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit("Forum proposition")
    f.advance(5000)
    const [row] = await f.cards()
    assert.equal(row!.suggestionState, "under-review")
    assert.equal(row!.threadId, undefined)
    const grant = (await read(await f.reserve(row!))).grant as SuggestionsCardGrant
    assert.equal(grant.forumPostName, "#1 Forum proposition")
    assert.equal(grant.channelId, "30")
    assert((await read(await f.dispatch(grant))).claimed)
    const sent = {
        serverId: "1",
        postNo: grant.postNo,
        attemptId: grant.attemptId,
        generation: grant.generation,
        sourceId: grant.sourceId,
        outcome: "sent",
        claimToken: "a".repeat(32),
        messageId: "8000",
    }
    // Only a post send may name the post it created, and only with its first message
    const { messageId: _messageId, ...withoutMessage } = sent
    await status(
        await f.http("/publishing/outcome", { ...withoutMessage, outcome: "uncertain", threadId: "7000" }),
        400,
    )
    await read(await f.http("/publishing/outcome", { ...sent, threadId: "7000" }))
    const published = await f.publication()
    assert.equal(published.suggestion.threadId, "7000")
    assert.equal(published.post.channelId, "7000")
    assert.equal(published.post.attempt.threadId, "7000")
    await read(
        await f.manage({ type: "status", suggestionNo: 1, expectedRevision: 1, state: "planned", reason: "Accepted" }),
    )
    f.advance(5000)
    const [edit] = await f.cards()
    assert.equal(edit!.threadId, "7000")
    assert.equal(edit!.suggestionState, "planned")
    // The edit acts in the post, so a proof for the destination channel no longer matches
    await status(await f.reserve(edit!), 403)
    const update = (await read(await f.reserve(edit!, f.cardContext("7000")))).grant as SuggestionsCardGrant
    assert.equal(update.action, "edit")
    assert.equal(update.channelId, "7000")
    assert.equal(update.forumPostName, undefined)
    assert((await read(await f.dispatch(update, f.cardContext("7000")))).claimed)
    await read(await f.outcome(update))
    assert.equal((await f.show()).cardState, "current")
})

test("A text channel card cannot claim a forum post", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    f.advance(5000)
    const grant = (await read(await f.reserve((await f.cards())[0]!))).grant as SuggestionsCardGrant
    await f.db.run(async (ctx) => {
        await ctx.db.patch(ctx.db.normalizeId("publishingAttempts", grant.attemptId)!, { forumPostName: undefined })
    })
    assert((await read(await f.dispatch(grant))).claimed)
    await status(
        await f.http("/publishing/outcome", {
            serverId: "1",
            postNo: grant.postNo,
            attemptId: grant.attemptId,
            generation: grant.generation,
            sourceId: grant.sourceId,
            outcome: "sent",
            claimToken: "a".repeat(32),
            messageId: "8000",
            threadId: "7000",
        }),
        400,
    )
})

const reactOn = (
    f: Awaited<ReturnType<typeof fixture>>,
    choice: string,
    userId = "21",
    current = f.context(userId),
    messageId = "8000",
) => f.http("/suggestions/reaction", { serverId: "1", context: current, channelId: "30", messageId, choice })
const votes = (f: Awaited<ReturnType<typeof fixture>>) => f.db.run((ctx) => ctx.db.query("suggestionVotes").collect())

test("A reaction on the card votes and switches like the command, and taking it away leaves a command vote", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    await f.publish()
    assert.equal((await read(await reactOn(f, "up"))).accepted, true)
    f.advance(1000)
    const switched = await read(await reactOn(f, "down"))
    assert.equal(switched.accepted, true)
    assert.deepEqual([switched.suggestion.up, switched.suggestion.down, switched.suggestion.voters], [0, 1, 1])
    assert.equal(switched.vote.via, "reaction")
    assert.equal((await read(await f.query({ type: "mine", suggestionNo: 1 }, f.context("21")))).vote.via, "reaction")
    f.advance(1000)
    assert.equal((await read(await reactOn(f, "clear"))).suggestion.down, 0)
    // A command vote stays when the member takes a reaction away
    await read(await f.vote("up", "22"))
    f.advance(1000)
    const kept = await read(await reactOn(f, "clear", "22"))
    assert.equal(kept.accepted, false)
    assert.equal(kept.vote.choice, "up")
    assert.equal(kept.vote.via, undefined)
    // A command after a reaction vote still orders after the card
    await read(await reactOn(f, "down", "23"))
    const command = await read(
        await f.http("/suggestions/member", {
            serverId: "1",
            messageId: "9000",
            createdAt: f.now(),
            context: f.context("23"),
            operation: { type: "vote", suggestionNo: 1, choice: "up" },
        }),
    )
    assert.equal(command.accepted, true)
    assert.equal(command.vote.via, undefined)
    assert.deepEqual([command.suggestion.up, command.suggestion.down, command.suggestion.voters], [2, 0, 3])
    // Reactions write no member receipts
    assert.equal((await read(await f.query({ type: "settings" }))).settings.memberReceipts, 3)
})

test("A reaction vote keeps every command check and fence", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    await f.publish()
    const timedOut = {
        ...f.context("21"),
        member: { ...f.context("21").member!, timeoutUntil: new Date(f.now() + 60000).toISOString() },
    }
    await status(await reactOn(f, "up", "21", timedOut), 403)
    // A message that is no current card writes nothing
    assert.deepEqual(await read(await reactOn(f, "up", "21", f.context("21"), "8001")), { type: "not-card" })
    await read(await reactOn(f, "up"))
    const older = { ...f.context("21"), observedAt: f.now() - 1000 }
    assert.equal((await read(await reactOn(f, "down", "21", older))).accepted, false)
    await f.db.run(async (ctx) => {
        const row = (await ctx.db.query("suggestions").first())!
        await ctx.db.patch(row._id, { cardGeneration: row.cardGeneration + 1 })
    })
    const before = await votes(f)
    assert.deepEqual(await read(await reactOn(f, "down")), { type: "not-card" })
    assert.deepEqual(await votes(f), before)
    await f.db.run(async (ctx) => {
        const row = (await ctx.db.query("suggestions").first())!
        await ctx.db.patch(row._id, { cardGeneration: row.cardGeneration - 1 })
    })
    await f.db.run(async (ctx) => {
        await ctx.db.insert("rolePanels", {
            serverId: "1",
            name: "verify",
            kind: "verification",
            enabled: false,
            revision: 1,
            exclusive: false,
            mappings: [{ emoji: "ok", roleId: "40", prerequisiteRoleIds: [], exclusionRoleIds: [] }],
            withdrawing: false,
        })
    })
    await status(await reactOn(f, "down", "22"), 403)
    await f.db.run(async (ctx) => {
        for (const panel of await ctx.db.query("rolePanels").collect()) await ctx.db.delete(panel._id)
    })
    await read(
        await f.http("/moderation/manage", {
            ...f.source(),
            actor: owner,
            operation: { type: "settings", patch: { defcon: 2 } },
        }),
    )
    await status(await reactOn(f, "down", "22"), 403)
    await read(
        await f.http("/moderation/manage", {
            ...f.source(),
            actor: owner,
            operation: { type: "settings", patch: { defcon: 3 } },
        }),
    )
    await read(await reactOn(f, "down", "22"))
    await read(await f.manage({ type: "settings", expectedRevision: 3, enabled: false }))
    await status(await reactOn(f, "up", "22"), 403)
    await read(await f.manage({ type: "settings", expectedRevision: 4, enabled: true }))
    const current = await f.show()
    await read(
        await f.manage({
            type: "status",
            suggestionNo: 1,
            expectedRevision: current.revision,
            state: "completed",
            reason: "Shipped",
        }),
    )
    await status(await reactOn(f, "up", "22"), 403)
    const final = await f.show()
    assert.deepEqual([final.up, final.down, final.voters], [1, 1, 2])
})

test("A card past 1,000 voters counts the 1,001st reaction, and clears and sweeps its votes a page at a time", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    await f.publish()
    // A thousand earlier 👍 votes, as the reaction route writes them
    await f.db.run(async (ctx) => {
        const row = (await ctx.db.query("suggestions").first())!
        for (let i = 0; i < 1000; i++)
            await ctx.db.insert("suggestionVotes", {
                serverId: "1",
                suggestionNo: 1,
                userId: String(100000 + i),
                joinedAt: "2024-01-01T00:00:00.000001Z",
                choice: "up",
                acceptedSourceKey: `synthetic_${i}`,
                acceptedCreatedAt: row.createdAt,
                acceptedMessageId: "8000",
                observedAt: f.now(),
                via: "reaction",
            })
        await ctx.db.patch(row._id, { up: 1000, voters: 1000 })
        const settings = (await ctx.db.query("suggestionSettings").first())!
        await ctx.db.patch(settings._id, { voters: 1000 })
    })
    f.advance(1000)
    const voted = await read(await reactOn(f, "up", "21"))
    assert.equal(voted.accepted, true)
    assert.deepEqual([voted.suggestion.up, voted.suggestion.voters], [1001, 1001])
    assert.equal((await votes(f)).find((vote) => vote.userId === "21")?.choice, "up")
    f.advance(1000)
    // Each request goes through one page of the votes and names the next
    const pages = async (operation: Record<string, unknown>) => {
        const answers = []
        let cursor: string | undefined
        do {
            const answer = await read(await f.work({ ...operation, ...(cursor ? { cursor } : {}) }))
            answers.push(answer)
            cursor = answer.cursor
        } while (cursor)
        return answers
    }
    const none = await pages({
        type: "reactions-cleared",
        channelId: "30",
        messageId: "8000",
        choice: "down",
        observedAt: f.now(),
    })
    assert.deepEqual(
        none.map((answer) => answer.recorded),
        [false, false, false],
    )
    // A recount that read no 👍 since it began clears every 👍 a reaction set
    const swept = await pages({ type: "reaction-sweep", suggestionNo: 1, choice: "up", before: f.now() })
    assert.deepEqual(
        swept.map((answer) => answer.cleared),
        [500, 500, 1],
    )
    const row = await f.show()
    assert.deepEqual([row.up, row.down, row.voters], [0, 0, 1001])
})
test("Cleared card reactions and a recount change only reaction votes, and the card index lists open cards", async (t) => {
    const f = await fixture(t)
    await f.open()
    await f.submit()
    await f.publish()
    assert.deepEqual((await read(await f.work({ type: "card-index" }))).cards, [
        { suggestionNo: 1, channelId: "30", cardChannelId: "30", messageId: "8000" },
    ])
    await read(await reactOn(f, "up", "21"))
    await read(await reactOn(f, "down", "22"))
    await read(await f.vote("up", "23"))
    await read(await f.vote("down", "25"))
    f.advance(1000)
    const cleared = await read(
        await f.work({
            type: "reactions-cleared",
            channelId: "30",
            messageId: "8000",
            choice: "up",
            observedAt: f.now(),
        }),
    )
    assert.equal(cleared.recorded, true)
    let row = await f.show()
    assert.deepEqual([row.up, row.down], [1, 2])
    // A recount whose read confirmed 22's 👎 keeps that vote through the sweep that ends the emoji
    const sweep = (choice: string, before: number) =>
        f.work({ type: "reaction-sweep", suggestionNo: 1, choice, before })
    let startedAt = f.now()
    f.advance(1000)
    const confirmed = await read(
        await f.work({ type: "reaction-sync", suggestionNo: 1, choice: "down", present: ["22"], observedAt: f.now() }),
    )
    assert.deepEqual(confirmed.differing, [])
    assert.deepEqual(await read(await sweep("down", startedAt)), { type: "reaction-sweep", cleared: 0 })
    // A later recount that no longer reads 22 clears it, while 26's 👎 set after that recount began stays
    f.advance(1000)
    startedAt = f.now()
    f.advance(1000)
    await read(await reactOn(f, "down", "26"))
    assert.equal((await read(await sweep("down", startedAt))).cleared, 1)
    const up = await read(
        await f.work({
            type: "reaction-sync",
            suggestionNo: 1,
            choice: "up",
            present: ["21", "23", "24", "25"],
            observedAt: f.now(),
        }),
    )
    // The command votes of 23 and 25 win, 21's cleared reaction vote and the new reactor 24 need a fresh read
    assert.deepEqual(up.differing, ["21", "24"])
    row = await f.show()
    assert.deepEqual([row.up, row.down, row.voters], [1, 2, 5])
    assert.deepEqual(
        (await votes(f)).map((vote) => [vote.userId, vote.choice, vote.via]),
        [
            ["21", "clear", "reaction"],
            ["22", "clear", "reaction"],
            ["23", "up", undefined],
            ["25", "down", undefined],
            ["26", "down", "reaction"],
        ],
    )
    await read(
        await f.manage({
            type: "status",
            suggestionNo: 1,
            expectedRevision: row.revision,
            state: "declined",
            reason: "No",
        }),
    )
    assert.deepEqual((await read(await f.work({ type: "card-index" }))).cards, [])
    assert.equal(
        (
            await read(
                await f.work({
                    type: "reactions-cleared",
                    channelId: "30",
                    messageId: "8000",
                    choice: "all",
                    observedAt: f.now(),
                }),
            )
        ).recorded,
        false,
    )
})

test("A native forum post binds to its existing thread idempotently, posts its card inside it and updates on status change", async (t) => {
    const f = await fixture(t)
    assert.deepEqual(await read(await f.work({ type: "destination" })), { type: "destination", enabled: false })
    await f.open()
    assert.deepEqual(await read(await f.work({ type: "destination" })), {
        type: "destination",
        enabled: true,
        channelId: "30",
    })
    const postId = "7000"
    // A forum post cannot bind to the parent channel itself or to a mismatched source ID
    await status(
        await f.http("/suggestions/member", {
            ...f.source(),
            context: f.context("20"),
            operation: { type: "submit", text: "Invalid thread", threadId: "30" },
        }),
        400,
    )
    await status(
        await f.http("/suggestions/member", {
            ...f.source(),
            messageId: "7001",
            context: f.context("20"),
            operation: { type: "submit", text: "Mismatched source", threadId: postId },
        }),
        400,
    )
    const submitRequest = {
        serverId: "1",
        messageId: postId,
        createdAt: f.now(),
        context: f.context("20"),
        operation: { type: "submit", text: "Dark mode\n\nAdd a dark theme option", threadId: postId },
    }
    const created = await read(await f.http("/suggestions/member", submitRequest))
    assert.equal(created.duplicate, false)
    assert.equal(created.suggestion.suggestionNo, 1)
    assert.equal(created.suggestion.channelId, "30")
    assert.equal(created.suggestion.threadId, postId)
    assert.equal(created.suggestion.state, "under-review")
    // Replaying the same threadCreate event is strictly idempotent and creates no second suggestion
    const duplicate = await read(await f.http("/suggestions/member", submitRequest))
    assert.equal(duplicate.duplicate, true)
    assert.equal(duplicate.suggestion.suggestionNo, 1)
    assert.equal(duplicate.suggestion.threadId, postId)
    assert.equal((await read(await f.query({ type: "settings" }))).settings.suggestions, 1)
    // Conflicting text for the same forum post ID is refused instead of creating a duplicate
    await status(
        await f.http("/suggestions/member", {
            ...submitRequest,
            operation: { type: "submit", text: "Different text", threadId: postId },
        }),
        409,
    )
    f.advance(5000)
    const [row] = await f.cards()
    assert.equal(row!.threadId, postId)
    assert.equal(row!.suggestionState, "under-review")
    // Initial send lives inside the member's post, not as a new forum post in the parent channel
    await status(await f.reserve(row!), 403)
    const sendGrant = (await read(await f.reserve(row!, f.cardContext(postId)))).grant as SuggestionsCardGrant
    assert.equal(sendGrant.action, "send")
    assert.equal(sendGrant.channelId, postId)
    assert.equal(sendGrant.forumPostName, undefined)
    assert((await read(await f.dispatch(sendGrant, f.cardContext(postId)))).claimed)
    await read(await f.outcome(sendGrant))
    const published = await f.publication()
    assert.equal(published.suggestion.cardState, "current")
    assert.equal(published.suggestion.threadId, postId)
    assert.equal(published.post.channelId, postId)
    assert.deepEqual((await read(await f.work({ type: "card-index" }))).cards, [
        { suggestionNo: 1, channelId: "30", cardChannelId: postId, messageId: "8000" },
    ])
    // Reaction vote and staff status change both target the card inside the member's post
    const reacted = await read(
        await f.http("/suggestions/reaction", {
            serverId: "1",
            context: f.context("21"),
            channelId: postId,
            messageId: "8000",
            choice: "up",
        }),
    )
    assert.equal(reacted.type, "vote")
    assert.equal(reacted.accepted, true)
    assert.equal(reacted.suggestion.up, 1)
    const statusRequest = {
        serverId: "1",
        messageId: "7500",
        createdAt: f.now(),
        context: f.context("10"),
        operation: {
            type: "status",
            suggestionNo: 1,
            expectedRevision: 1,
            state: "planned",
            reason: "Ships next week",
        },
    }
    const updated = await read(await f.http("/suggestions/manage", statusRequest))
    assert.equal(updated.suggestion.state, "planned")
    assert.equal(updated.suggestion.threadId, postId)
    f.advance(5000)
    const [editRow] = await f.cards()
    assert.equal(editRow!.threadId, postId)
    assert.equal(editRow!.suggestionState, "planned")
    const editGrant = (await read(await f.reserve(editRow!, f.cardContext(postId)))).grant as SuggestionsCardGrant
    assert.equal(editGrant.action, "edit")
    assert.equal(editGrant.channelId, postId)
    assert.equal(editGrant.messageId, "8000")
    assert((await read(await f.dispatch(editGrant, f.cardContext(postId)))).claimed)
    await read(await f.outcome(editGrant))
    assert.equal((await f.show()).cardState, "current")
})

test("A forum post made up to 23 hours ago still becomes a suggestion, while a command that old is refused", async (t) => {
    const f = await fixture(t)
    await f.open()
    const send = async (id: string, ageHours: number, forum: boolean) =>
        f.http("/suggestions/member", {
            serverId: "1",
            messageId: id,
            createdAt: f.now() - ageHours * 3600000,
            context: f.context("20"),
            operation: { type: "submit", text: `Idea ${id}`, ...(forum ? { threadId: id } : {}) },
        })
    const late = await read(await send("7000", 22, true))
    assert.equal(late.suggestion.threadId, "7000")
    await status(await send("7001", 24, true), 400)
    await status(await send("7002", 22, false), 400)
})
