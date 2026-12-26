import type {
    EventsCalendar,
    EventsContext,
    EventsChoice,
    EventsDeliveryGrant,
    EventsManageOperation,
    EventsPromotionBinding,
} from "@neonflux/contracts/events"
import { EventsOccurrence, eventsReminderMaxMinutes } from "@neonflux/contracts/events"
import { CIVIL_RANGE_REASON } from "@neonflux/contracts/civil"
import assert from "node:assert/strict"
import { Schema } from "effect"
import type { TestContext } from "node:test"
import { makeFunctionReference } from "convex/server"
import { cleanupEvents } from "../convex/eventsCleanup.ts"
import { retentionPass } from "../convex/retentionStore.ts"
import { validateEventCalendar, EVENTS_DAY } from "../convex/eventsDomain.ts"
import { resolveCivilInstant } from "../convex/civilDomain.ts"
import { convexBackend } from "./convex-backend.ts"
import { botCall } from "./bot-service.ts"
import { scopedTest } from "./test-env.ts"

const secret = "synthetic-events-secret-not-a-credential-000"
const test = scopedTest({
    env: { NEONFLUX_SERVER_ID: "1", NEONFLUX_BOT_API_SECRET: secret },
})
const modules = {
    "../convex/schema.ts": () => import("../convex/schema.ts"),
    "../convex/botService.ts": () => import("../convex/botService.ts"),
    "../convex/events.ts": () => import("../convex/events.ts"),
    "../convex/eventsWork.ts": () => import("../convex/eventsWork.ts"),
    "../convex/eventsDelivery.ts": () => import("../convex/eventsDelivery.ts"),
    "../convex/eventsCleanup.ts": () => import("../convex/eventsCleanup.ts"),
    "../convex/publishing.ts": () => import("../convex/publishing.ts"),
    "../convex/responses.ts": () => import("../convex/responses.ts"),
    "../convex/moderation.ts": () => import("../convex/moderation.ts"),
    "../convex/schedulesDelivery.ts": () => import("../convex/schedulesDelivery.ts"),
    "../convex/milestonesDelivery.ts": () => import("../convex/milestonesDelivery.ts"),
    "../convex/levelingWork.ts": () => import("../convex/levelingWork.ts"),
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
const joinedAt = "2025-12-01T00:00:00.000001Z"
async function read(response: Response): Promise<any> {
    assert.equal(response.status, 200, JSON.stringify(await response.clone().json()))
    return response.json()
}
async function status(response: Response, expected: number) {
    assert.equal(response.status, expected, JSON.stringify(await response.clone().json()))
    assert(!JSON.stringify(await response.json()).includes(secret))
}
function fixture(t: TestContext) {
    let now = Date.parse("2026-01-01T00:00:00Z"),
        sequence = 1000
    t.mock.method(Date, "now", () => now)
    const db = convexBackend(modules)
    const source = () => ({ serverId: "1", messageId: String(++sequence), createdAt: now })
    const context = (userId = "10", join = joinedAt, channelId = "30"): EventsContext => ({
        observedAt: now,
        actor: userId === "10" ? owner : { ...owner, userId, isOwner: false },
        channelId,
        botId: "999",
        botAuthorized: true,
        actorAuthorized: true,
        member: {
            userId,
            joinedAt: join,
            roleIds: [],
            isBot: false,
            timeoutUntil: null,
            canView: true,
            canReadHistory: true,
        },
    })
    const http = (path: string, body: unknown, auth = true) => botCall(db, path, body, auth ? {} : { secret: null })
    const manage = (
        operation: import("@neonflux/contracts/events").EventsConfigurationOperation,
        current = context(),
    ) => http("/events/manage", { ...source(), context: current, operation })
    const query = (operation: unknown, current = context()) =>
        http("/events/query", { serverId: "1", context: current, operation })
    const calendar = (startsAt = now + 2 * 3600000, count = 1): EventsCalendar => ({
        localMinute: new Date(startsAt).toISOString().slice(0, 16),
        zone: "UTC",
        fold: "reject",
        durationMinutes: 60,
        recurrence: count === 1 ? { type: "none" } : { type: "daily", interval: 1, count },
        dates: Array.from({ length: count }, (_, i) => ({
            localMinute: new Date(startsAt + i * EVENTS_DAY).toISOString().slice(0, 16),
            startsAt: startsAt + i * EVENTS_DAY,
            endsAt: startsAt + i * EVENTS_DAY + 3600000,
            offsetMinutes: 0,
        })),
    })
    const event = async (eventNo = 1) => (await read(await query({ type: "show", eventNo }))).event
    const dates = async (eventNo = 1) => (await read(await query({ type: "dates", eventNo }))).dates
    const change = async (operation: Record<string, unknown>, eventNo = 1) =>
        read(
            await manage({
                ...operation,
                eventNo,
                expectedRevision: (await event(eventNo)).revision,
            } as EventsManageOperation),
        )
    const enable = () => manage({ type: "settings", expectedRevision: 1, enabled: true })
    const create = async (name = "gather", startsAt = now + 2 * 3600000, capacity: number | null = 1) => {
        const e = (await read(await manage({ type: "create", name, title: "Gathering", channelId: "30" }))).event
        await change({ type: "calendar", calendar: calendar(startsAt) }, e.eventNo)
        await change({ type: "capacity", capacity }, e.eventNo)
        return e.eventNo as number
    }
    const automation = (channelId = "30") => ({ observedAt: now, channelId, botId: "999", botAuthorized: true })
    const dispatch = (
        grant: EventsDeliveryGrant,
        current: unknown = grant.consumer.purpose === "reminder" ? automation() : context(),
    ) =>
        http("/publishing/dispatch", {
            serverId: "1",
            postNo: grant.postNo,
            attemptId: grant.attemptId,
            generation: grant.generation,
            sourceId: grant.sourceId,
            claimToken: "a".repeat(32),
            eventContext: current,
        })
    const outcome = (grant: EventsDeliveryGrant, value = "sent", claimed = true) =>
        http("/publishing/outcome", {
            serverId: "1",
            postNo: grant.postNo,
            attemptId: grant.attemptId,
            generation: grant.generation,
            sourceId: grant.sourceId,
            ...(claimed ? { claimToken: "a".repeat(32) } : {}),
            outcome: value,
            ...(value === "sent" ? { messageId: grant.messageId ?? String(++sequence) } : {}),
        })
    const apply = async (grant: EventsDeliveryGrant) => {
        assert((await read(await dispatch(grant))).claimed)
        await read(await outcome(grant))
    }
    const publish = async (eventNo = 1, settle = true) => {
        const value = await change({ type: "publish" }, eventNo)
        if (settle) await apply(value.grant)
        return value
    }
    const own = async (userId = "20", eventNo = 1) => {
        const occurrenceNo = (await dates(eventNo))[0].occurrenceNo
        let afterUserId: string | undefined
        for (let page = 0; page < 50; page++) {
            const result = await read(
                await query({ type: "attendees", eventNo, occurrenceNo, ...(afterUserId ? { afterUserId } : {}) }),
            )
            const row = result.attendees.find((r: any) => r.userId === userId)
            if (row || !result.nextAfterUserId) return row
            afterUserId = result.nextAfterUserId
        }
        assert.fail("Attendee discovery exceeded its documented bound")
    }
    const rsvpRequest = async (choice: EventsChoice, userId = "20", eventNo = 1, join = joinedAt) => {
        const occurrence = (await dates(eventNo))[0]
        return { ...source(), context: context(userId, join), eventNo, occurrenceNo: occurrence.occurrenceNo, choice }
    }
    const rsvp = async (choice: EventsChoice, userId = "20", eventNo = 1, join = joinedAt) =>
        read(await http("/events/rsvp", await rsvpRequest(choice, userId, eventNo, join)))
    const work = (operation: unknown) => http("/events/work", { serverId: "1", operation })
    const jobs = async () => (await read(await work({ type: "list" }))).jobs
    const head = async (eventNo = 1) => {
        const job = (await jobs()).find((j: any) => j.eventNo === eventNo)
        assert(job)
        const { nextCheckAt, channelId, ...b } = job
        return read(await work({ type: "claim", ...b, claimToken: "b".repeat(32) }))
    }
    const promote = (
        binding: EventsPromotionBinding,
        current: EventsContext = { ...context(), member: context(binding.userId, binding.joinedAt).member! },
    ) => work({ type: "promote", binding, context: current })
    const delivery = (operation: unknown) => http("/events/delivery", { serverId: "1", operation })
    const due = async () => (await read(await delivery({ type: "list" }))).deliveries
    const reserve = (binding: unknown, current: unknown = automation()) =>
        delivery({ type: "reserve", binding, context: current })
    const deliveryBinding = (d: any) => ({
        deliveryId: d.deliveryId,
        eventNo: d.eventNo,
        occurrenceNo: d.occurrenceNo,
        revision: d.revision,
        offsetMinutes: d.offsetMinutes,
    })
    const cleanup = () => db.run((ctx) => retentionPass(ctx, cleanupEvents))
    return {
        db,
        source,
        context,
        automation,
        http,
        manage,
        query,
        calendar,
        event,
        dates,
        change,
        enable,
        create,
        dispatch,
        outcome,
        apply,
        publish,
        own,
        rsvpRequest,
        rsvp,
        work,
        jobs,
        head,
        promote,
        delivery,
        due,
        reserve,
        deliveryBinding,
        cleanup,
        advance: (ms: number) => {
            now += ms
        },
        now: () => now,
    }
}

test("Event routes authenticate, isolate servers, default disabled and reserve the command namespace", async (t) => {
    const f = fixture(t)
    for (const route of ["manage", "query", "rsvp", "work", "delivery"]) {
        await status(await f.http(`/events/${route}`, {}, false), 401)
        await status(await f.http(`/events/${route}`, { serverId: "2" }), 403)
    }
    assert.deepEqual((await read(await f.query({ type: "settings" }))).settings, {
        enabled: false,
        revision: 1,
        threads: false,
    })
    assert.equal((await f.db.run((c) => c.db.query("eventSettings").collect())).length, 0)
    await status(
        await f.manage({ type: "create", name: "gather", title: "Gather", channelId: "30" }, f.context("20")),
        403,
    )
    await status(
        await f.http("/responses/manage", {
            ...f.source(),
            actorId: "10",
            adminAuthorized: true,
            kind: "custom",
            operation: { type: "create", name: "EVENT", reply: { type: "text", text: "Collision" } },
        }),
        400,
    )
    await status(await f.http("/events/manage", { serverId: "1", content: "x".repeat(65536) }), 413)
})

test("An RSVP sent from another channel is refused for the channel, in words the bot shows", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    await f.publish()
    const request = await f.rsvpRequest("going")
    const elsewhere = await f.http("/events/rsvp", { ...request, context: { ...request.context, channelId: "77" } })
    const answer = (await elsewhere.json()) as { code?: string; error?: string }
    assert.deepEqual([elsewhere.status, answer.code], [403, "REFUSED"])
    assert.match(answer.error!, /only taken in <#30>/)
    // The bot reads the event before an RSVP or an attendee list, so a member's read names the channel too
    for (const operation of [
        { type: "show", eventNo: 1 },
        { type: "attendees", eventNo: 1, occurrenceNo: 1 },
    ]) {
        const response = await f.query(operation, f.context("20", joinedAt, "77"))
        const refused = (await response.json()) as { code?: string; error?: string }
        assert.deepEqual([response.status, refused.code], [403, "REFUSED"])
        assert.match(refused.error!, /<#30>/)
    }
})

test("A dateless RSVP answers for the earliest open date, its replay keeps that date, and no open date is refused with the prefix", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    const e = (await read(await f.manage({ type: "create", name: "daily", title: "Daily", channelId: "30" }))).event
    await f.change({ type: "calendar", calendar: f.calendar(f.now() + 2 * 3600000, 2) }, e.eventNo)
    await f.publish(e.eventNo)
    const [first, second] = await f.dates(e.eventNo)
    // A message is replayed only within the backend's fifteen minute source window, so the first date starts inside it
    f.advance(2 * 3600000 - 5 * 60000)
    const dateless = () => ({ ...f.source(), context: f.context("20"), eventNo: e.eventNo, choice: "going" })
    const sent = dateless(),
        answered = await read(await f.http("/events/rsvp", sent))
    assert.deepEqual(
        [answered.accepted, answered.occurrence.occurrenceNo, answered.rsvp.occurrenceNo],
        [true, first.occurrenceNo, first.occurrenceNo],
    )
    // Once the first date starts, the next dateless answer goes to the second date
    f.advance(6 * 60000)
    const later = await read(await f.http("/events/rsvp", { ...dateless(), choice: "maybe" }))
    assert.deepEqual([later.occurrence.occurrenceNo, later.rsvp.choice], [second.occurrenceNo, "maybe"])
    // The same message sent again returns its first answer instead of a changed binding
    const replay = await read(await f.http("/events/rsvp", { ...sent, context: f.context("20") }))
    assert.deepEqual(
        [replay.duplicate, replay.accepted, replay.occurrence.occurrenceNo, replay.rsvp.choice],
        [true, false, first.occurrenceNo, "going"],
    )
    await f.db.run((ctx) =>
        ctx.db.insert("generalSettings", { serverId: "1", prefix: "?", revision: 1, updatedAt: 0, updatedBy: "10" }),
    )
    f.advance(EVENTS_DAY)
    const none = await f.http("/events/rsvp", dateless())
    assert.deepEqual(
        [none.status, await none.json()],
        [
            403,
            {
                error: "No date of this event takes RSVPs now. Check its dates with ?event dates daily",
                code: "REFUSED",
            },
        ],
    )
    // In another channel the answer names the channel rule first
    const elsewhere = await f.http("/events/rsvp", { ...dateless(), context: f.context("20", joinedAt, "31") })
    assert.deepEqual(
        [elsewhere.status, (await elsewhere.json()).error],
        [403, "RSVPs for this event are only taken in <#30>"],
    )
})

test("Mine lists the member's Going and Maybe dates of events in this channel that have not ended, soonest first", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    const start = f.now()
    const gather = await f.create("gather", start + 2 * 3600000, 1),
        soon = await f.create("soon", start + 3600000, null),
        later = await f.create("later", start + 5 * 3600000, null),
        declined = await f.create("declined", start + 4 * 3600000, null),
        previous = await f.create("previous", start + 4 * 3600000, null)
    const other = (await read(await f.manage({ type: "create", name: "other", title: "Other", channelId: "31" }))).event
        .eventNo
    await f.change({ type: "calendar", calendar: f.calendar(start + 3 * 3600000) }, other)
    for (const eventNo of [gather, soon, later, declined, previous]) await f.publish(eventNo)
    const elsewhere = f.context("10", joinedAt, "31"),
        card = (
            await read(
                await f.manage(
                    { type: "publish", eventNo: other, expectedRevision: (await f.event(other)).revision },
                    elsewhere,
                ),
            )
        ).grant
    assert((await read(await f.dispatch(card, elsewhere))).claimed)
    await read(await f.outcome(card))
    // Another member holds the only seat of the gathering, so this answer waits for one
    await f.rsvp("going", "22", gather)
    await f.rsvp("going", "20", gather)
    await f.rsvp("going", "20", soon)
    await f.rsvp("maybe", "20", later)
    await f.rsvp("not-going", "20", declined)
    await f.rsvp("going", "20", previous, "2025-11-01T00:00:00.000001Z")
    await read(
        await f.http("/events/rsvp", {
            ...f.source(),
            context: f.context("20", joinedAt, "31"),
            eventNo: other,
            occurrenceNo: (await f.dates(other))[0].occurrenceNo,
            choice: "going",
        }),
    )
    // The first date ends and the gathering starts. A started date still counts until it ends
    f.advance(2 * 3600000 + 60000)
    const mine = await read(await f.query({ type: "mine" }, f.context("20")))
    assert.deepEqual(mine, {
        type: "mine",
        entries: [
            {
                eventNo: gather,
                name: "gather",
                title: "Gathering",
                occurrenceNo: (await f.dates(gather))[0].occurrenceNo,
                startsAt: start + 2 * 3600000,
                choice: "going",
                waiting: true,
            },
            {
                eventNo: later,
                name: "later",
                title: "Gathering",
                occurrenceNo: (await f.dates(later))[0].occurrenceNo,
                startsAt: start + 5 * 3600000,
                choice: "maybe",
            },
        ],
        more: false,
    })
    assert.deepEqual((await read(await f.query({ type: "mine" }, f.context("21")))).entries, [])
    // A member of another channel sees only that channel's events
    assert.deepEqual(
        (await read(await f.query({ type: "mine" }, f.context("20", joinedAt, "31")))).entries.map(
            (e: { name: string }) => e.name,
        ),
        ["other"],
    )
    // A draft event and one being forgotten leave the list
    const patchEvent = (eventNo: number, patch: { state?: "draft"; forgetting?: boolean }) =>
        f.db.run(async (ctx) => {
            const row = (await ctx.db
                .query("events")
                .withIndex("by_number", (q) => q.eq("serverId", "1").eq("eventNo", eventNo))
                .unique())!
            await ctx.db.patch(row._id, patch)
        })
    await patchEvent(gather, { state: "draft" })
    await patchEvent(later, { forgetting: true })
    assert.deepEqual((await read(await f.query({ type: "mine" }, f.context("20")))).entries, [])
})

test("Mine shows the twenty soonest dates and says that more exist", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    const e = (await read(await f.manage({ type: "create", name: "series", title: "Series", channelId: "30" }))).event
    await f.change({ type: "calendar", calendar: f.calendar(f.now() + 2 * 3600000, 21) }, e.eventNo)
    await f.publish(e.eventNo)
    const occurrences = await f.db.run((ctx) =>
        ctx.db
            .query("eventOccurrences")
            .withIndex("by_number", (q) => q.eq("serverId", "1").eq("eventNo", e.eventNo))
            .collect(),
    )
    for (const occurrence of occurrences)
        await read(
            await f.http("/events/rsvp", {
                ...f.source(),
                context: f.context("20"),
                eventNo: e.eventNo,
                occurrenceNo: occurrence.occurrenceNo,
                choice: "going",
            }),
        )
    const mine = await read(await f.query({ type: "mine" }, f.context("20")))
    const starts = occurrences.map((o) => o.date.startsAt).sort((a, b) => a - b)
    assert.deepEqual(
        [mine.more, mine.entries.map((entry: { startsAt: number }) => entry.startsAt)],
        [true, starts.slice(0, 20)],
    )
})

test("Concurrent seats are transactional, FIFO is stable, withdrawal moves a re-entry to the tail and newcomers cannot bypass waiters", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    await f.publish()
    const requests = await Promise.all(["20", "21", "22"].map((u) => f.rsvpRequest("going", u)))
    const values = await Promise.all(requests.map((r) => f.http("/events/rsvp", r).then(read)))
    assert.deepEqual(values.map((v) => v.rsvp.allocation).sort(), ["seat", "waitlist", "waitlist"])
    const seated = values.find((v) => v.rsvp.allocation === "seat").rsvp.userId
    const queued = values
        .filter((v) => v.rsvp.allocation === "waitlist")
        .sort((a, b) => a.rsvp.queueOrder - b.rsvp.queueOrder)
    const repeated = await f.rsvp("going", queued[0].rsvp.userId)
    assert.equal(repeated.rsvp.queueOrder, queued[0].rsvp.queueOrder)
    await f.rsvp("none", queued[0].rsvp.userId)
    const reentry = await f.rsvp("going", queued[0].rsvp.userId)
    assert(reentry.rsvp.queueOrder > queued[1].rsvp.queueOrder)
    await f.rsvp("none", seated)
    assert.equal((await f.rsvp("going", "23")).rsvp.allocation, "waitlist")
    const h = await f.head()
    assert.equal(h.binding.userId, queued[1].rsvp.userId)
    assert.equal((await read(await f.promote(h.binding))).promoted, true)
    assert.equal((await f.dates())[0].going, 1)
})

test("Old source intent, membership generations, duplicate receipts and sticky participation survive withdrawal and rejoin", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    await f.publish()
    const delayed = await f.rsvpRequest("going")
    f.advance(1)
    const withdrawn = await f.rsvp("none")
    assert.equal(withdrawn.rsvp.choice, "none")
    assert.equal((await read(await f.http("/events/rsvp", { ...delayed, context: f.context("20") }))).accepted, false)
    const request = await f.rsvpRequest("going")
    await read(await f.http("/events/rsvp", request))
    assert.equal((await read(await f.http("/events/rsvp", request))).duplicate, true)
    const newJoin = new Date(f.now()).toISOString()
    f.advance(1)
    const rejoined = await f.rsvp("going", "20", 1, newJoin)
    assert.equal(rejoined.rsvp.membershipGeneration, 2)
    assert.equal(rejoined.occurrence.going, 1)
    const stale = await f.rsvpRequest("none")
    assert.equal((await read(await f.http("/events/rsvp", stale))).accepted, false)
    await f.rsvp("none", "20", 1, newJoin)
    // A published event's time can still change after replies, and its date keeps its number
    const before = (await f.dates())[0].occurrenceNo
    await read(
        await f.manage({
            type: "calendar",
            eventNo: 1,
            expectedRevision: (await f.event()).revision,
            calendar: f.calendar(Math.ceil((f.now() + 4 * 3600000) / 60000) * 60000),
        }),
    )
    assert.equal((await f.dates())[0].occurrenceNo, before)
    assert((await f.event()).participationStarted)
})

test("Civil validation rejects gaps, unselected folds, normalized inputs, incomplete recurrence and offset forgery", (t) => {
    fixture(t)
    const berlin = (
        localMinute: string,
        startsAt: string,
        offsetMinutes: number,
        fold: EventsCalendar["fold"] = "reject",
    ): EventsCalendar => ({
        localMinute,
        zone: "Europe/Berlin",
        fold,
        durationMinutes: 60,
        recurrence: { type: "none" },
        dates: [{ localMinute, startsAt: Date.parse(startsAt), endsAt: Date.parse(startsAt) + 3600000, offsetMinutes }],
    })
    assert.equal(
        validateEventCalendar(berlin("2026-03-28T12:00", "2026-03-28T11:00:00Z", 60)).dates[0]!.startsAt,
        Date.parse("2026-03-28T11:00Z"),
    )
    assert.throws(() => validateEventCalendar(berlin("2026-03-29T02:30", "2026-03-29T01:30:00Z", 120)))
    const two = {
        ...berlin("2026-03-28T12:00", "2026-03-28T11:00:00Z", 60),
        recurrence: { type: "daily", interval: 1, count: 2 },
        dates: [
            berlin("2026-03-28T12:00", "2026-03-28T11:00:00Z", 60).dates[0]!,
            berlin("2026-03-29T12:00", "2026-03-29T10:00:00Z", 120).dates[0]!,
        ],
    } as EventsCalendar
    assert.equal(validateEventCalendar(two).dates.length, 2)
    // A repeat may store fewer first dates than its count, but never more
    assert.equal(validateEventCalendar({ ...two, dates: [two.dates[0]!] }).dates.length, 1)
    assert.throws(() => validateEventCalendar({ ...two, recurrence: { type: "daily", interval: 1, count: 1 } }))
    assert.throws(() =>
        validateEventCalendar({ ...two, dates: [two.dates[0], { ...two.dates[1], localMinute: "2026-03-29T13:00" }] }),
    )
    assert.throws(() =>
        validateEventCalendar({ ...two, dates: [{ ...two.dates[0], offsetMinutes: 120 }, two.dates[1]] }),
    )
})

test("Promotion leases bind exact RSVP revisions, known ineligible heads defer and ambiguous heads do not starve other events", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    await f.publish()
    await f.create("second")
    await f.publish(2)
    for (const eventNo of [1, 2]) {
        await f.rsvp("going", "20", eventNo)
        await f.rsvp("going", "21", eventNo)
        await f.rsvp("going", "22", eventNo)
        await f.rsvp("none", "20", eventNo)
    }
    const first = await f.head()
    await read(await f.work({ type: "defer", binding: first.binding }))
    assert.deepEqual(
        (await f.jobs()).map((j: any) => j.eventNo),
        [2],
    )
    const second = await f.head(2)
    const blocked = { ...f.context(), member: { ...f.context("21").member!, canView: false } }
    assert.equal((await read(await f.promote(second.binding, blocked))).promoted, false)
    const next = await f.head(2)
    assert.equal(next.binding.userId, "22")
    await f.rsvp("none", "22", 2)
    await status(await f.promote(next.binding), 409)
    f.advance(60000)
    const recovered = await f.head(1)
    assert.equal((await read(await f.promote(recovered.binding))).promoted, true)
})

test("A published card and its reminders say how to RSVP with the server's prefix", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.db.run((ctx) =>
        ctx.db.insert("generalSettings", { serverId: "1", prefix: "?", revision: 1, updatedAt: 0, updatedBy: "10" }),
    )
    await f.create("gather", f.now() + 120000)
    await f.change({ type: "reminders", offsets: [1] })
    const card = (await f.publish()).grant as EventsDeliveryGrant
    assert.deepEqual(card.content.embed!.fields!.at(-1), {
        name: "RSVP",
        value: "React ✅, ❔ or ❌, or send `?event rsvp gather going` or `maybe` here",
    })
    f.advance(60000)
    const due = (await f.due())[0],
        reminder = (await read(await f.reserve(f.deliveryBinding(due)))).grant as EventsDeliveryGrant
    assert.deepEqual(reminder.content.embed!.fields!.at(-1), {
        name: "RSVP",
        value: `Send \`?event rsvp gather ${due.occurrenceNo} going\` or \`maybe\` here`,
    })
})

test("Timer reservation atomically owns a protected post and immutable attempt, shortens deadlines and never replays uncertain sends", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create("gather", f.now() + 120000)
    await f.change({ type: "reminders", offsets: [1] })
    await f.publish()
    assert.deepEqual(await f.due(), [])
    f.advance(60000)
    const d = (await f.due())[0],
        b = f.deliveryBinding(d),
        r = await read(await f.reserve(b)),
        grant = r.grant
    assert.equal(grant.source.type, "event-timer")
    assert.equal(grant.dispatchExpiresAt, f.now() + 60000)
    assert.equal(grant.draftKind, undefined)
    assert.equal((await read(await f.reserve(b))).grant.attemptId, grant.attemptId)
    const rows = await f.db.run((c) =>
        Promise.all([
            c.db.query("publishingPosts").collect(),
            c.db.query("publishingAttempts").collect(),
            c.db.query("eventDeliveries").collect(),
        ]),
    )
    assert.equal(rows[0].length, 2)
    assert.equal(rows[1].length, 2)
    assert.equal(rows[2][0]!.attemptId, grant.attemptId)
    const consumer = rows[0][1]!.consumer
    assert(consumer?.type === "event")
    assert.equal(consumer.deliveryId, d.deliveryId)
    await status(
        await f.http("/publishing/manage", {
            ...f.source(),
            actor: owner,
            operation: { type: "forget", postNo: grant.postNo, expectedGeneration: 1 },
        }),
        409,
    )
    assert((await read(await f.dispatch(grant))).claimed)
    await read(await f.outcome(grant, "uncertain"))
    assert.equal((await read(await f.reserve(b))).status, "terminal")
    assert.equal((await read(await f.delivery({ type: "status", eventNo: 1 }))).deliveries[0].state, "uncertain")
    await f.change({ type: "cancel" })
    await status(
        await f.manage({ type: "forget", eventNo: 1, expectedRevision: (await f.event()).revision, confirm: "forget" }),
        409,
    )
})

test("Reminder status pages every delivery of an event past 1,101 rows and refuses another event's cursor", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create("gather", f.now() + 120000)
    await f.create("other", f.now() + 120000)
    const old = (eventNo: number, i: number) => ({
        serverId: "1",
        eventNo,
        occurrenceNo: 1,
        // Above any revision the event reaches here, so its reminder changes do not clear these settled rows
        revision: 1000,
        channelId: "30",
        offsetMinutes: i,
        dueAt: f.now(),
        startsAt: f.now(),
        state: "skipped" as const,
        nextCheckAt: f.now(),
        createdAt: f.now(),
    })
    const foreign = await f.db.run(async (ctx) => {
        for (let i = 0; i < 1200; i++) await ctx.db.insert("eventDeliveries", old(1, i))
        return ctx.db.insert("eventDeliveries", old(2, 0))
    })
    // The reminder that ends uncertain is due after the 1,200 older rows, which are all due at the same time, so it comes first
    await f.change({ type: "reminders", offsets: [1] })
    await f.publish()
    f.advance(60000)
    const grant = (await read(await f.reserve(f.deliveryBinding((await f.due())[0])))).grant as EventsDeliveryGrant
    assert((await read(await f.dispatch(grant))).claimed)
    await read(await f.outcome(grant, "uncertain"))
    const seen: any[] = []
    let after: string | undefined
    do {
        const page = await read(
            await f.delivery({ type: "status", eventNo: 1, ...(after ? { afterDeliveryId: after } : {}) }),
        )
        assert(page.deliveries.length <= 10)
        seen.push(...page.deliveries)
        after = page.nextAfterDeliveryId
    } while (after)
    assert.equal(seen.length, 1201)
    assert.equal(new Set(seen.map((d) => d.deliveryId)).size, 1201)
    const late = seen[0]
    assert.equal(late.state, "uncertain")
    assert.equal(late.postNo, grant.postNo)
    await status(await f.delivery({ type: "status", eventNo: 1, afterDeliveryId: foreign }), 400)
})

test("Claim/cancel and revision races preserve actual outcomes while fencing all unclaimed sends", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    const published = await f.publish(1, false)
    assert((await read(await f.dispatch(published.grant))).claimed)
    await f.change({ type: "cancel" })
    assert((await read(await f.outcome(published.grant))).recorded)
    const post = await read(
        await f.http("/publishing/query", {
            serverId: "1",
            actor: owner,
            operation: { type: "post-show", postNo: published.grant.postNo },
        }),
    )
    assert.equal(post.post.outcome, "sent")
    await f.create("second")
    const unclaimed = await f.publish(2, false)
    await f.change({ type: "cancel" }, 2)
    await status(await f.dispatch(unclaimed.grant), 409)
    assert.equal(
        (await f.db.run((c) => c.db.query("publishingAttempts").collect())).find(
            (a) => a._id === unclaimed.grant.attemptId,
        )!.noDispatch,
        true,
    )
})

test("Module and DEFCON pause participation and automatic work, resume skips overdue reminders and critical cancellation remains available", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create("gather", f.now() + 2 * 3600000)
    await f.publish()
    await read(await f.manage({ type: "settings", expectedRevision: 2, enabled: false }))
    await status(await f.http("/events/rsvp", await f.rsvpRequest("going")), 403)
    f.advance(65 * 60000)
    assert.deepEqual(await f.due(), [])
    await read(await f.manage({ type: "settings", expectedRevision: 3, enabled: true }))
    await read(
        await f.http("/moderation/manage", {
            ...f.source(),
            actor: owner,
            operation: { type: "settings", patch: { defcon: 2 } },
        }),
    )
    await status(await f.http("/events/rsvp", await f.rsvpRequest("going")), 403)
    await status(await f.query({ type: "show", eventNo: 1 }, f.context("20")), 403)
    await read(
        await f.http("/moderation/manage", {
            ...f.source(),
            actor: owner,
            operation: { type: "settings", patch: { defcon: 1 } },
        }),
    )
    await read(await f.query({ type: "status" }))
    await f.change({ type: "cancel" })
    await read(await f.manage({ type: "settings", expectedRevision: 4, enabled: false }))
})

// The switches an automatic reminder needs, as one function that turns them off or on
const reminderSwitches = {
    events: (f: ReturnType<typeof fixture>) => async (enabled: boolean) => {
        await read(await f.manage({ type: "settings", expectedRevision: enabled ? 3 : 2, enabled }))
    },
    DEFCON: (f: ReturnType<typeof fixture>) => async (enabled: boolean) => {
        await read(
            await f.http("/moderation/manage", {
                ...f.source(),
                actor: owner,
                operation: { type: "settings", patch: { defcon: enabled ? 3 : 2 } },
            }),
        )
    },
}
for (const [scope, toggle] of Object.entries(reminderSwitches))
    test(`Due reminders wait without polling while ${scope} holds them, and go out when it lets them`, async (t) => {
        const f = fixture(t),
            set = toggle(f)
        const kinds = async () => (await read(await f.http("/service/work", { cursor: null }))).kinds.events
        const signal = () => f.db.run(async (ctx) => (await ctx.db.query("workSignal").first())?.version ?? 0)
        const states = async () =>
            (await read(await f.delivery({ type: "status", eventNo: 1 }))).deliveries.map((d: any) => d.state)
        await read(await f.enable())
        await f.create("gather", f.now() + 12 * 60000)
        await f.change({ type: "reminders", offsets: [10, 5] })
        await f.publish()
        await set(false)
        // The first reminder is due two minutes in and its window ends at seven. The second is due then and ends at the start
        f.advance(2 * 60000)
        assert.deepEqual(await kinds(), [])
        assert.deepEqual(await f.due(), [])
        f.advance(4 * 60000 + 59000)
        assert.deepEqual(await kinds(), [])
        assert.deepEqual(await f.due(), [])
        // A reminder whose window ended is closed like any late reminder, so the bot hears of it once
        f.advance(1000)
        assert.deepEqual(await kinds(), ["1"])
        assert.deepEqual(await f.due(), [])
        // The one still to come is listed before the ones that are done
        assert.deepEqual(await states(), ["queued", "skipped"])
        assert.deepEqual(await kinds(), [])
        // Turning the switch back on within the window tells the bot at once, and the reminder goes out
        f.advance(60000)
        const before = await signal()
        await set(true)
        assert((await signal()) > before)
        assert.deepEqual(await kinds(), ["1"])
        const [second] = await f.due()
        assert.equal(second.offsetMinutes, 5)
        assert.equal((await read(await f.reserve(f.deliveryBinding(second)))).status, "reserved")
    })

test("An event is found by its name in any case with the same access rules as by its number", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create("gather")
    assert.equal((await read(await f.query({ type: "show", name: "Gather" }))).event.eventNo, 1)
    await status(await f.query({ type: "show", name: "missing" }), 404)
    await status(await f.query({ type: "show", name: "gather", eventNo: 1 }), 400)
    await status(await f.query({ type: "show", name: "missing", eventNo: 1 }), 400)
    // Members see neither a draft nor a forgotten event by name
    await status(await f.query({ type: "show", name: "gather" }, f.context("20")), 403)
    await f.publish()
    assert.equal((await read(await f.query({ type: "show", name: "gather" }, f.context("20")))).event.name, "gather")
    await status(await f.query({ type: "show", name: "gather" }, f.context("20", joinedAt, "31")), 403)
})

test("Retention removes participation after thirty days and releases settled posts and event quotas after 180 days", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    await f.publish()
    await f.rsvp("going")
    await f.change({ type: "cancel" })
    f.advance(30 * EVENTS_DAY)
    await f.cleanup()
    assert.equal((await f.db.run((c) => c.db.query("eventRsvps").collect())).length, 0)
    assert.equal((await read(await f.query({ type: "status" }))).rsvps, 0)
    f.advance(149 * EVENTS_DAY)
    for (let pass = 0; pass < 5; pass++) await f.cleanup()
    assert.equal((await f.event()).eventNo, 1)
    f.advance(EVENTS_DAY)
    // Each pass removes one occurrence or one page of posts, so a bounded number of passes empties the event
    for (let pass = 0; pass < 5; pass++) await f.cleanup()
    const counters = await f.db.run((c) =>
        Promise.all([
            c.db.query("eventSettings").unique(),
            c.db.query("publishingSettings").unique(),
            c.db.query("publishingPosts").collect(),
        ]),
    )
    assert.equal(counters[0]!.definitions, 0)
    assert.equal((await f.db.run((c) => c.db.query("eventOccurrences").collect())).length, 0)
    assert.equal(counters[2].length, 0)
})

test("History cleanup keeps an event whose card a role panel uses", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    const { grant } = await f.publish()
    await f.change({ type: "cancel" })
    await f.db.run((c) =>
        c.db.insert("roleReferences", {
            serverId: "1",
            consumerKey: "panel:synthetic",
            roleId: "40",
            configuration: true,
            desired: true,
            postNo: grant.postNo,
            createdAt: f.now(),
        }),
    )
    f.advance(180 * EVENTS_DAY)
    for (let pass = 0; pass < 5; pass++) await f.cleanup()
    const record = await f.event()
    assert.equal(record.eventNo, 1)
    assert.equal(record.description, "")
    assert.equal((await f.db.run((c) => c.db.query("publishingPosts").collect())).length, 1)
})

test("Indexed member-targets discovers seated accounts without promotion work, paginates and fences a newer rejoin or intent", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    await f.change({ type: "calendar", calendar: f.calendar(f.now() + 2 * 3600000, 26) })
    await f.publish()
    const first = await read(await f.query({ type: "dates", eventNo: 1 })),
        second = await read(
            await f.query({ type: "dates", eventNo: 1, afterOccurrenceNo: first.nextAfterOccurrenceNo }),
        ),
        third = await read(
            await f.query({ type: "dates", eventNo: 1, afterOccurrenceNo: second.nextAfterOccurrenceNo }),
        )
    const dates = [...first.dates, ...second.dates, ...third.dates]
    for (const occurrence of dates.slice(0, 21))
        await read(
            await f.http("/events/rsvp", {
                ...f.source(),
                context: f.context("20"),
                eventNo: 1,
                occurrenceNo: occurrence.occurrenceNo,
                choice: "going",
            }),
        )
    assert.deepEqual(await f.jobs(), [])
    const page = await read(await f.work({ type: "member-targets", userId: "20" }))
    assert.equal(page.targets.length, 20)
    assert(page.nextCursor)
    const tail = await read(await f.work({ type: "member-targets", userId: "20", cursor: page.nextCursor }))
    assert.equal(tail.targets.length, 1)
    assert.equal(tail.nextCursor, undefined)
    const target = page.targets[0]
    const replacement = await f.rsvp("going", "20", 1, new Date(f.now()).toISOString())
    const oldObserve = { type: "observe", ...target, observedAt: f.now(), memberAbsent: true }
    assert.equal((await read(await f.work(oldObserve))).recorded, false)
    assert.equal((await f.dates())[0].going, 1)
    const current = (await read(await f.work({ type: "member-targets", userId: "20" }))).targets[0]
    await status(await f.work({ ...oldObserve, memberAbsent: false }), 400)
    assert.equal(
        (await read(await f.work({ type: "observe", ...current, observedAt: f.now(), memberAbsent: true }))).recorded,
        true,
    )
    assert.equal((await f.dates())[0].going, 0)
    assert.equal(replacement.rsvp.membershipGeneration, 2)
})

test("Automated promotion and reminders act as server automation without an administrator", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    await f.publish()
    await f.rsvp("going", "20")
    await f.rsvp("going", "21")
    await f.rsvp("none", "20")
    const job = (await f.jobs())[0]
    assert.equal(job.channelId, "30")
    const h = await f.head()
    assert.equal((await read(await f.promote(h.binding, f.context("21")))).promoted, true)
    f.advance(3660000)
    const due = (await f.due())[0]
    assert.equal(due.channelId, "30")
    await status(await f.reserve(f.deliveryBinding(due), f.context()), 400)
    // The automation contract requires botAuthorized: true, so false is malformed input
    await status(await f.reserve(f.deliveryBinding(due), { ...f.automation(), botAuthorized: false }), 400)
    const reserved = await read(await f.reserve(f.deliveryBinding(due)))
    assert.equal(reserved.status, "reserved")
    assert.equal(reserved.grant.actorId, "999")
    await status(await f.dispatch(reserved.grant, f.context()), 400)
    await status(await f.dispatch(reserved.grant, f.automation("31")), 403)
    assert((await read(await f.dispatch(reserved.grant))).claimed)
})

test("Lowering capacity counts only dates that have not started, and the refusal says why", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    const e = (await read(await f.manage({ type: "create", name: "daily", title: "Daily", channelId: "30" }))).event
    await f.change({ type: "calendar", calendar: f.calendar(f.now() + 2 * 3600000, 2) }, e.eventNo)
    await f.change({ type: "capacity", capacity: 5 }, e.eventNo)
    await f.publish(e.eventNo)
    for (const userId of ["21", "22", "23"]) await f.rsvp("going", userId, e.eventNo)
    const lower = async (capacity: number) =>
        f.manage({
            type: "capacity",
            eventNo: e.eventNo,
            expectedRevision: (await f.event(e.eventNo)).revision,
            capacity,
        })
    // The first date ends. The second, a day later, has nobody going yet
    f.advance(4 * 3600000)
    await read(await lower(2))
    assert.equal((await f.event(e.eventNo)).capacity, 2)
    // The ended date keeps its limit, and the dates page starts at the date that has not ended
    const lowered = await f.dates(e.eventNo)
    assert.deepEqual(
        lowered.map((d: { capacity: number | null }) => d.capacity),
        [2],
    )
    assert.deepEqual(
        (await f.db.run((c) => c.db.query("eventOccurrences").collect())).map((o) => o.capacity),
        [5, 2],
    )
    for (const date of lowered) assert.doesNotThrow(() => Schema.decodeUnknownSync(EventsOccurrence)(date))
    // A date ahead with more members going than the new limit still refuses, with words the bot shows
    const ahead = (await f.dates(e.eventNo))[0].occurrenceNo
    for (const userId of ["21", "22"])
        await read(
            await f.http("/events/rsvp", {
                ...f.source(),
                context: f.context(userId),
                eventNo: e.eventNo,
                occurrenceNo: ahead,
                choice: "going",
            }),
        )
    const refused = await lower(1)
    assert.equal(refused.status, 409)
    assert.deepEqual(await refused.json(), {
        error: "A date ahead already has more members going than that",
        code: "REFUSED",
    })
})
test("Public configuration and participation reject exact finite bounds and preserve counters after quota failures", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    await f.publish()
    for (const operation of [
        { type: "capacity", capacity: 0 },
        { type: "capacity", capacity: 1.5 },
        { type: "reminders", offsets: [1, 1] },
        { type: "reminders", offsets: [0] },
        { type: "reminders", offsets: Array.from({ length: 21 }, (_, i) => i + 1) },
    ])
        await status(
            await f.manage({
                ...operation,
                eventNo: 1,
                expectedRevision: (await f.event()).revision,
            } as EventsManageOperation),
            400,
        )
    const setCount = async (field: "definitions" | "occurrences" | "rsvps", count: number) =>
        f.db.run(async (ctx) => {
            const row = await ctx.db.query("eventSettings").unique()
            await ctx.db.patch(row!._id, { [field]: count })
        })
    await setCount("definitions", 50)
    await status(await f.manage({ type: "create", name: "overflow", title: "Overflow", channelId: "30" }), 429)
    await setCount("definitions", 1)
    // A date has no reply cap, and seats go past 500
    await f.db.run(async (c) => {
        const row = await c.db.query("eventOccurrences").unique()
        await c.db.patch(row!._id, { rsvps: 5000 })
    })
    await f.change({ type: "capacity", capacity: 5000 })
    await read(await f.http("/events/rsvp", await f.rsvpRequest("going")))
    assert.equal((await f.db.run((c) => c.db.query("eventRsvps").collect())).length, 1)
    // Dates have no total cap: A server that kept 200 dates still adds more
    await f.create("second")
    await setCount("occurrences", 200)
    await read(
        await f.manage({
            type: "calendar",
            eventNo: 2,
            expectedRevision: (await f.event(2)).revision,
            calendar: f.calendar(f.now() + 3 * 3600000, 2),
        }),
    )
})

test("Elapsed reminder windows, reserve/claim revision races and restart aging preserve one attempt without replay", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create("gather", f.now() + 2 * 3600000)
    await f.publish()
    f.advance(3600000 + 240000)
    const d = (await f.due())[0],
        binding = f.deliveryBinding(d),
        grant = (await read(await f.reserve(binding))).grant
    assert.equal(grant.dispatchExpiresAt, d.dueAt + 300000)
    f.advance(60000)
    await status(await f.dispatch(grant), 409)
    await f.db.mutation(makeFunctionReference<"mutation">("publishing:observe"), {
        request: { serverId: "1", mode: "restart" },
    })
    assert.equal((await read(await f.reserve(binding))).status, "skipped")
    f.advance(140000)
    await f.db.mutation(makeFunctionReference<"mutation">("publishing:observe"), {
        request: { serverId: "1", mode: "restart" },
    })
    const attempt = (await f.db.run((c) => c.db.query("publishingAttempts").collect())).find(
        (a) => a._id === grant.attemptId,
    )!
    assert.equal(attempt.outcome, "failed")
    assert(attempt.noDispatch)
    assert.equal((await f.db.run((c) => c.db.query("publishingAttempts").collect())).length, 2)
})

test("Startup discovery resumes only unclaimed timer reservations and the dispatch claim stays one-time", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create("gather", f.now() + 120000)
    await f.change({ type: "reminders", offsets: [1] })
    await f.publish()
    f.advance(60000)
    const initial = (await f.due())[0],
        binding = f.deliveryBinding(initial)
    const reservations = await Promise.all([f.reserve(binding), f.reserve(binding)].map((r) => r.then(read)))
    assert.equal(reservations[0].grant.attemptId, reservations[1].grant.attemptId)
    const recovered = (await f.due())[0]
    assert.equal(recovered.state, "reserved")
    assert.equal(recovered.attemptId, reservations[0].grant.attemptId)
    const grant = (await read(await f.reserve(f.deliveryBinding(recovered)))).grant
    assert((await read(await f.dispatch(grant))).claimed)
    assert.equal((await read(await f.dispatch(grant))).claimed, false)
    assert.deepEqual(await f.due(), [])
    f.advance(70000)
    await f.db.mutation(makeFunctionReference<"mutation">("publishing:observe"), {
        request: { serverId: "1", mode: "restart" },
    })
    const attempt = (await f.db.run((c) => c.db.query("publishingAttempts").collect())).find(
        (a) => a._id === grant.attemptId,
    )!
    assert.equal(attempt.outcome, "uncertain")
    assert.equal((await read(await f.reserve(binding))).status, "terminal")
    assert.equal((await f.db.run((c) => c.db.query("publishingAttempts").collect())).length, 2)
})

test("Guarded calendar replacement invalidates an unclaimed card and reuses its protected post without native replay", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    const original = await f.publish(1, false)
    const before = await f.dates(),
        changed = await f.change({ type: "calendar", calendar: f.calendar(f.now() + 3 * 3600000) })
    assert.equal(changed.grant.postNo, original.grant.postNo)
    assert.equal(changed.grant.generation, original.grant.generation + 1)
    assert.equal(changed.grant.action, "send")
    // A published date keeps its number when its time changes
    assert.equal((await f.dates())[0].occurrenceNo, before[0].occurrenceNo)
    await status(await f.dispatch(original.grant), 409)
    await f.apply(changed.grant)
    const attempts = await f.db.run((c) => c.db.query("publishingAttempts").collect())
    assert.equal(attempts[0]!.outcome, "failed")
    assert.equal(attempts[0]!.noDispatch, true)
    assert.equal(attempts[1]!.outcome, "sent")
    assert.equal((await f.db.run((c) => c.db.query("publishingPosts").collect())).length, 1)
    const refreshed = await f.change({ type: "calendar", calendar: f.calendar(f.now() + 4 * 3600000) })
    assert.equal(refreshed.grant.action, "edit")
    assert.equal(refreshed.grant.postNo, original.grant.postNo)
    assert(refreshed.grant.expectedContent)
})

test("Promotion sweeps advance beyond twenty known ineligible waiters across minute-long passes and preserve FIFO", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    await f.publish()
    await f.rsvp("going", "20")
    for (let userId = 21; userId <= 43; userId++) await f.rsvp("going", String(userId))
    await f.rsvp("none", "20")
    const originalOrder = (await f.own("21")).queueOrder
    for (let index = 0; index < 22; index++) {
        const h = await f.head()
        assert.equal(h.binding.userId, String(21 + index))
        if (index === 10) {
            await read(await f.work({ type: "defer", binding: h.binding }))
            f.advance(60000)
            await status(await f.promote(h.binding), 409)
            const retry = await f.head()
            assert.equal(retry.binding.userId, h.binding.userId)
            h.binding = retry.binding
        }
        const current = { ...f.context(), member: { ...f.context(h.binding.userId).member!, canView: false } }
        assert.equal((await read(await f.promote(h.binding, current))).promoted, false)
        f.advance(60000)
    }
    const head = await f.head()
    assert.equal(head.binding.userId, "43")
    assert.equal((await read(await f.promote(head.binding))).promoted, true)
    assert.equal((await f.own("21")).queueOrder, originalOrder)
    assert.equal((await f.dates())[0].going, 1)
    f.advance(60000)
    await f.rsvp("none", "43")
    assert.equal((await f.head()).binding.userId, "21")
})

test("Work discovery skips dates without waitlist work and continues past non-due ones across more than twenty occurrences", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    for (let index = 1; index <= 23; index++) {
        const eventNo = await f.create(`discovery-${index}`)
        if (index === 1) await f.change({ type: "calendar", calendar: f.calendar(f.now() + 2 * 3600000, 2) }, eventNo)
        await f.publish(eventNo)
        await f.rsvp("going", "20", eventNo)
        await f.rsvp("going", "21", eventNo)
        await f.rsvp("none", "20", eventNo)
    }
    const blocked = await f.head(1)
    await read(await f.work({ type: "defer", binding: blocked.binding }))
    const emptyPage = await read(await f.work({ type: "list", limit: 1 }))
    assert.deepEqual(emptyPage.jobs, [])
    assert.equal(emptyPage.nextCursor.eventNo, 1)
    const jobs: number[] = []
    let cursor = emptyPage.nextCursor
    for (let page = 0; page < 8; page++) {
        const result = await read(await f.work({ type: "list", cursor, limit: 3 }))
        assert(result.jobs.length <= 3)
        jobs.push(...result.jobs.map((job: any) => job.eventNo))
        if (!result.nextCursor) {
            cursor = undefined
            break
        }
        assert(
            result.nextCursor.eventNo > cursor.eventNo ||
                (result.nextCursor.eventNo === cursor.eventNo && result.nextCursor.occurrenceNo > cursor.occurrenceNo),
        )
        cursor = result.nextCursor
    }
    assert.equal(cursor, undefined)
    assert.deepEqual(
        jobs,
        Array.from({ length: 22 }, (_, index) => index + 2),
    )
    for (const operation of [
        { type: "list", limit: 0 },
        { type: "list", limit: 21 },
        { type: "list", limit: 1.5 },
        { type: "list", cursor: { eventNo: 0, occurrenceNo: 1 } },
        { type: "list", cursor: { eventNo: 1, occurrenceNo: 0 } },
        { type: "list", cursor: { eventNo: 1, occurrenceNo: 1, extra: true } },
    ])
        await status(await f.work(operation), 400)
})

test("A freed seat of a repeating event is the first work listed, however many dates and events hold none", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    // Every other date of both repeats has nobody waiting
    for (const name of ["other", "weekly"]) {
        const eventNo = await f.create(name)
        await f.change({ type: "calendar", calendar: f.calendar(f.now() + 2 * 3600000, 26) }, eventNo)
        await f.publish(eventNo)
    }
    const last = (await f.dates(2)).at(-1).occurrenceNo,
        rsvp = async (choice: string, userId: string) =>
            read(
                await f.http("/events/rsvp", {
                    ...f.source(),
                    context: f.context(userId),
                    eventNo: 2,
                    occurrenceNo: last,
                    choice,
                }),
            )
    for (const userId of ["20", "21"]) await rsvp("going", userId)
    await rsvp("none", "20")
    // The bot asks for one job at a time and gives up a pass after ten pages
    const page = await read(await f.work({ type: "list", limit: 1 }))
    assert.deepEqual(
        [page.jobs.map((job: { occurrenceNo: number }) => job.occurrenceNo), page.nextCursor],
        [[last], undefined],
    )
})

test("Fresh timeout, verification and backend quarantine fences deny participation without consuming seats or work", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    await f.publish()
    const request = await f.rsvpRequest("going"),
        timedOut = {
            ...f.context("20"),
            member: { ...f.context("20").member!, timeoutUntil: new Date(f.now() + 60000).toISOString() },
        }
    await status(await f.http("/events/rsvp", { ...request, context: timedOut }), 403)
    await status(
        await f.http("/events/rsvp", { ...request, context: { ...f.context("20"), observedAt: f.now() - 60001 } }),
        400,
    )
    await status(await f.http("/events/rsvp", { ...request, context: f.context("21") }), 200)
    // Existing moderation's durable quarantine is independently enforced by event admission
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
    await status(await f.http("/events/rsvp", await f.rsvpRequest("going", "20")), 403)
    assert.equal((await f.dates())[0].going, 1)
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
    const refused = await f.http("/events/rsvp", await f.rsvpRequest("going", "22"))
    assert.equal(refused.status, 403)
    assert.equal((await refused.json()).code, "REFUSED")
})

test("History expiry drains occurrence quotas but retains minimal unknown publication ownership and a discoverable recovery path", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    const published = await f.publish(1, false)
    assert((await read(await f.dispatch(published.grant))).claimed)
    await read(await f.outcome(published.grant, "uncertain"))
    await f.change({ type: "cancel" })
    f.advance(180 * EVENTS_DAY)
    await f.cleanup()
    assert.equal((await f.db.run((c) => c.db.query("eventOccurrences").collect())).length, 0)
    await f.cleanup()
    assert.equal((await f.db.run((c) => c.db.query("eventDeliveries").collect())).length, 0)
    await f.cleanup()
    const record = await f.event()
    assert.equal(record.eventNo, 1)
    assert.equal(record.calendar, undefined)
    assert.equal(record.description, "")
    assert.equal((await f.db.run((c) => c.db.query("eventOccurrences").collect())).length, 0)
    await status(
        await f.manage({ type: "forget", eventNo: 1, expectedRevision: record.revision, confirm: "forget" }),
        409,
    )
    const post = await read(
        await f.http("/publishing/query", {
            serverId: "1",
            actor: owner,
            operation: { type: "post-show", postNo: published.grant.postNo },
        }),
    )
    assert.equal(post.post.attempt.outcome, "uncertain")
    assert.equal(post.post.consumer.eventNo, record.eventNo)
})

test("A second Administrator publishes and edits with their own human evidence and reminders act as the bot", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    const admin = () => {
        const current = f.context("40")
        return { ...current, actor: { ...current.actor, isAdministrator: true } }
    }
    const publish = await read(
        await f.manage({ type: "publish", eventNo: 1, expectedRevision: (await f.event()).revision }, admin()),
    )
    assert.equal(publish.grant.actorId, "40")
    assert.equal(publish.grant.source.type, "human")
    await status(await f.dispatch(publish.grant), 403)
    assert((await read(await f.dispatch(publish.grant, admin()))).claimed)
    await read(await f.outcome(publish.grant))
    const edited = await read(
        await f.manage(
            {
                type: "content",
                eventNo: 1,
                expectedRevision: (await f.event()).revision,
                title: "Updated gathering",
                description: "Updated details",
            },
            admin(),
        ),
    )
    assert.equal(edited.grant.actorId, "40")
    assert.equal(edited.grant.action, "edit")
    assert((await read(await f.dispatch(edited.grant, admin()))).claimed)
    await read(
        await f.http("/publishing/outcome", {
            serverId: "1",
            postNo: edited.grant.postNo,
            attemptId: edited.grant.attemptId,
            generation: edited.grant.generation,
            sourceId: edited.grant.sourceId,
            claimToken: "a".repeat(32),
            outcome: "sent",
            messageId: edited.grant.messageId,
        }),
    )
    const after = await f.change({ type: "content", title: "Human-managed card", description: "" })
    assert.equal(after.grant.actorId, "10")
    assert((await read(await f.dispatch(after.grant))).claimed)
    await read(
        await f.http("/publishing/outcome", {
            serverId: "1",
            postNo: after.grant.postNo,
            attemptId: after.grant.attemptId,
            generation: after.grant.generation,
            sourceId: after.grant.sourceId,
            claimToken: "a".repeat(32),
            outcome: "sent",
            messageId: after.grant.messageId,
        }),
    )
    f.advance(3600000)
    const due = (await f.due())[0]
    f.advance(60000)
    const reminder = await read(await f.reserve(f.deliveryBinding(due)))
    assert.equal(reminder.status, "reserved")
    assert.equal(reminder.grant.actorId, "999")
    await status(await f.dispatch(reminder.grant, admin()), 400)
    assert((await read(await f.dispatch(reminder.grant))).claimed)
})

test("One forget command drains an event with many records, with exact quota accounting and no stranded protection", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    const calendar = f.calendar(f.now() + 2 * 3600000, 26)
    await f.change({ type: "calendar", calendar })
    await f.change({ type: "reminders", offsets: [1] })
    await f.publish()
    for (const date of calendar.dates) {
        f.advance(date.startsAt - 60000 - f.now())
        const due = (await f.due())[0],
            grant = (await read(await f.reserve(f.deliveryBinding(due)))).grant
        await f.apply(grant)
    }
    await f.db.run(async (ctx) => {
        const occurrence = (await ctx.db.query("eventOccurrences").first())!
        for (let i = 0; i < 250; i++)
            await ctx.db.insert("eventRsvps", {
                serverId: "1",
                eventNo: 1,
                occurrenceNo: occurrence.occurrenceNo,
                userId: String(2000 + i),
                joinedAt,
                membershipGeneration: 1,
                revision: 1,
                choice: "going",
                allocation: "seat",
                acceptedCreatedAt: f.now(),
                acceptedMessageId: "1",
                observedAt: f.now(),
                createdAt: f.now(),
            })
        const settings = (await ctx.db.query("eventSettings").first())!
        await ctx.db.patch(settings._id, { rsvps: settings.rsvps + 250 })
    })
    await f.change({ type: "cancel" })
    const first = await f.change({ type: "forget", confirm: "forget" })
    assert.deepEqual([first.complete, first.removed], [false, 100])
    await f.db.finishAllScheduledFunctions(() => undefined)
    const counted = await f.db.run((c) =>
        Promise.all([
            c.db.query("eventSettings").unique(),
            c.db.query("publishingSettings").unique(),
            c.db.query("eventDeliveries").collect(),
            c.db.query("events").collect(),
        ]),
    )
    assert.deepEqual([counted[0]!.definitions, counted[0]!.rsvps], [0, 0])
    assert.equal((await f.db.run((c) => c.db.query("eventRsvps").collect())).length, 0)
    assert.equal((await f.db.run((c) => c.db.query("publishingPosts").collect())).length, 0)
    assert.equal((await f.db.run((c) => c.db.query("eventOccurrences").collect())).length, 0)
    assert.equal(counted[2].length, 0)
    assert.equal(counted[3].length, 0)
})

test("Event templates copy an exact revision and final rendered metadata remains subject to publishing limits", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    const publishing = (operation: unknown) => f.http("/publishing/manage", { ...f.source(), actor: owner, operation })
    await read(await publishing({ type: "draft-create", kind: "template", name: "card" }))
    await read(
        await publishing({
            type: "draft-update",
            kind: "template",
            name: "card",
            expectedRevision: 1,
            edit: { type: "content", content: "Copied authored content" },
        }),
    )
    const copied = await f.change({ type: "template", templateName: "card", expectedTemplateRevision: 2 })
    assert.equal(copied.event.template.revision, 2)
    await read(
        await publishing({
            type: "draft-update",
            kind: "template",
            name: "card",
            expectedRevision: 2,
            edit: { type: "content", content: "Later template content" },
        }),
    )
    const published = await f.publish()
    assert.equal(published.grant.content.content, "Copied authored content")
    assert.equal(published.grant.provenance.template.revision, 2)
    const fields = Array.from({ length: 23 }, (_, i) => ({ name: String(i + 1), value: "Synthetic field" }))
    await read(
        await publishing({
            type: "draft-update",
            kind: "template",
            name: "card",
            expectedRevision: 3,
            edit: { type: "embed", embed: { fields } },
        }),
    )
    const before = await f.event()
    await status(
        await f.manage({
            type: "template",
            eventNo: 1,
            expectedRevision: before.revision,
            templateName: "card",
            expectedTemplateRevision: 4,
        }),
        400,
    )
    assert.deepEqual(await f.event(), before)
})

test("With discussion threads on, a sent card gets one thread that closes once the event ends", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    const settings = await read(await f.manage({ type: "threads", expectedRevision: 2, enabled: true }))
    assert.deepEqual(settings.settings, { enabled: true, revision: 3, threads: true })
    await f.create()
    await f.publish()
    const list = async () => (await read(await f.delivery({ type: "list" }))).threads ?? []
    const [open] = await list()
    assert.equal(open.action, "open")
    assert.equal(open.channelId, "30")
    assert.equal(open.title, "Gathering")
    // A thread started on a message takes the message's ID, so another ID cannot be recorded
    await status(await f.delivery({ type: "thread", eventNo: 1, outcome: "opened", threadId: "7777" }), 409)
    await read(await f.delivery({ type: "thread", eventNo: 1, outcome: "opened", threadId: open.messageId }))
    assert.equal((await f.event()).threadId, open.messageId)
    assert.deepEqual(await list(), [])
    await status(await f.delivery({ type: "thread", eventNo: 1, outcome: "closed" }), 409)
    f.advance(3 * 3600000)
    assert.deepEqual(await list(), [
        { eventNo: 1, channelId: "30", title: "Gathering", action: "close", threadId: open.messageId },
    ])
    await read(await f.delivery({ type: "thread", eventNo: 1, outcome: "deferred" }))
    assert.deepEqual(await list(), [])
    f.advance(60000)
    await read(await f.delivery({ type: "thread", eventNo: 1, outcome: "closed" }))
    assert.deepEqual(await list(), [])
})

test("A repeat's discussion stays open while its only stored date has ended, and cancelling still closes it", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await read(await f.manage({ type: "threads", expectedRevision: 2, enabled: true }))
    await f.create()
    const once = f.calendar()
    await f.change({ type: "calendar", calendar: { ...once, recurrence: { type: "daily", interval: 365 } } })
    await f.publish()
    const list = async () => (await read(await f.delivery({ type: "list" }))).threads ?? []
    const [open] = await list()
    await read(await f.delivery({ type: "thread", eventNo: 1, outcome: "opened", threadId: open.messageId }))
    // The stored date ends before the retention chain adds the next one
    f.advance(3 * HOUR)
    assert.deepEqual(await list(), [])
    await status(await f.delivery({ type: "thread", eventNo: 1, outcome: "closed" }), 409)
    await f.cleanup()
    assert.equal((await rows(f)).length, 2)
    f.advance(60000)
    assert.deepEqual(await list(), [])
    assert.equal((await f.db.run((c) => c.db.query("events").unique()))!.threadDueAt, (await rows(f))[1]!.date.endsAt)
    await f.change({ type: "cancel" })
    assert.deepEqual(await list(), [
        { eventNo: 1, channelId: "30", title: "Gathering", action: "close", threadId: open.messageId },
    ])
})

test("Without discussion threads a sent card gets no thread", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    await f.publish()
    assert.equal((await read(await f.delivery({ type: "list" }))).threads, undefined)
})

test("In a forum the card is a post, reminders go into it and cancellation closes it", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await read(await f.manage({ type: "threads", expectedRevision: 2, enabled: true }))
    await f.create("gather", f.now() + 600000)
    await f.change({ type: "reminders", offsets: [5] })
    const { grant } = await f.change({ type: "publish" })
    assert.equal(grant.forumPostName, "Gathering")
    assert((await read(await f.dispatch(grant))).claimed)
    await read(
        await f.http("/publishing/outcome", {
            serverId: "1",
            postNo: grant.postNo,
            attemptId: grant.attemptId,
            generation: grant.generation,
            sourceId: grant.sourceId,
            claimToken: "a".repeat(32),
            outcome: "sent",
            messageId: "8100",
            threadId: "8200",
        }),
    )
    assert.equal((await f.event()).postId, "8200")
    f.advance(300000)
    const binding = f.deliveryBinding((await f.due())[0])
    // The destination is a forum, so only a proof for the post can reserve a reminder
    assert.equal((await read(await f.reserve(binding))).status, "waiting")
    f.advance(60000)
    const reminder = (await read(await f.reserve(binding, f.automation("8200")))).grant
    assert.equal(reminder.channelId, "8200")
    assert.equal(reminder.forumPostName, undefined)
    await f.change({ type: "cancel" })
    assert.deepEqual((await read(await f.delivery({ type: "list" }))).threads, [
        { eventNo: 1, channelId: "30", title: "Gathering", action: "close", threadId: "8200" },
    ])
})

test("A draft whose dates have passed can still be retimed and then published", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    f.advance(3 * 3600000)
    await f.change({ type: "calendar", calendar: f.calendar() })
    assert.equal((await f.publish()).event.state, "open")
})

test("A cancelled event lists its dates at the event's revision", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    await f.publish()
    await f.change({ type: "cancel" })
    const event = await f.event()
    assert.deepEqual(
        (await f.dates()).map((d: any) => [d.state, d.revision]),
        [["cancelled", event.revision]],
    )
})

async function forumPost(f: ReturnType<typeof fixture>) {
    const { grant } = await f.change({ type: "publish" })
    assert((await read(await f.dispatch(grant))).claimed)
    await read(
        await f.http("/publishing/outcome", {
            serverId: "1",
            postNo: grant.postNo,
            attemptId: grant.attemptId,
            generation: grant.generation,
            sourceId: grant.sourceId,
            claimToken: "a".repeat(32),
            outcome: "sent",
            messageId: "8100",
            threadId: "8200",
        }),
    )
}

test("A forum post published with threads on still closes after threads are turned off", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await read(await f.manage({ type: "threads", expectedRevision: 2, enabled: true }))
    await f.create()
    await forumPost(f)
    await read(await f.manage({ type: "threads", expectedRevision: 3, enabled: false }))
    f.advance(3 * 3600000)
    assert.deepEqual((await read(await f.delivery({ type: "list" }))).threads, [
        { eventNo: 1, channelId: "30", title: "Gathering", action: "close", threadId: "8200" },
    ])
})

test("Cancelling a forum event published with threads off leaves its post open", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    await forumPost(f)
    await read(await f.manage({ type: "threads", expectedRevision: 2, enabled: true }))
    await f.change({ type: "cancel" })
    assert.equal((await read(await f.delivery({ type: "list" }))).threads, undefined)
})

test("Moving an event earlier closes its open discussion at the new end", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await read(await f.manage({ type: "threads", expectedRevision: 2, enabled: true }))
    await f.create("gather", f.now() + 26 * 3600000)
    await f.publish()
    const [open] = (await read(await f.delivery({ type: "list" }))).threads
    await read(await f.delivery({ type: "thread", eventNo: 1, outcome: "opened", threadId: open.messageId }))
    await f.change({ type: "calendar", calendar: f.calendar(f.now() + 2 * 3600000) })
    f.advance(3 * 3600000)
    assert.deepEqual((await read(await f.delivery({ type: "list" }))).threads, [
        { eventNo: 1, channelId: "30", title: "Gathering", action: "close", threadId: open.messageId },
    ])
})

const HOUR = 3600000
const rows = (f: ReturnType<typeof fixture>) =>
    f.db
        .run((c) => c.db.query("eventOccurrences").collect())
        .then((all) => all.sort((a, b) => a.occurrenceNo - b.occurrenceNo))
const rsvpFor = (f: ReturnType<typeof fixture>, occurrenceNo: number, choice: EventsChoice, userId: string) =>
    f.http("/events/rsvp", { ...f.source(), context: f.context(userId), eventNo: 1, occurrenceNo, choice }).then(read)
/** A published daily event with the given first dates and repeat, and no seat limit unless one is given */
async function daily(f: ReturnType<typeof fixture>, count: number, recurrence: object, capacity: number | null = null) {
    await read(await f.enable())
    const start = f.now() + 2 * HOUR
    await f.create("daily", start, capacity)
    await f.change({ type: "calendar", calendar: { ...f.calendar(start, count), recurrence } })
    await f.publish()
    return start
}
test("An ongoing event keeps 26 open dates with reminders as dates start, and each ended date expires on its own", async (t) => {
    const f = fixture(t),
        start = await daily(f, 26, { type: "daily", interval: 1 })
    for (let day = 1; day <= 3; day++) {
        f.advance(EVENTS_DAY)
        await f.cleanup()
    }
    const open = (await rows(f)).filter((row) => row.state === "open")
    assert.equal(open.length, 26)
    assert.equal(Math.max(...open.map((row) => row.date.startsAt)), start + 28 * EVENTS_DAY)
    const numbers = (await rows(f)).map((row) => row.occurrenceNo)
    assert.deepEqual(
        numbers,
        Array.from({ length: 29 }, (_, i) => numbers[0]! + i),
    )
    const reminders = await f.db.run((c) => c.db.query("eventDeliveries").collect())
    assert(reminders.some((row) => row.startsAt === start + 28 * EVENTS_DAY && row.state === "queued"))
    // Reminders of dates that started without the bot sending them are closed, so waiting ones stay bounded
    assert(reminders.filter((row) => row.state === "queued").every((row) => row.startsAt > f.now()))
    const shown = await f.event()
    assert.equal(shown.state, "started")
    assert.equal(shown.next.startsAt, start + 3 * EVENTS_DAY)
    // The first date's record goes 180 days after it ends, while later ones stay until their own time
    f.advance(start + HOUR + 180 * EVENTS_DAY - f.now() + 1)
    for (let pass = 0; pass < 8; pass++) await f.cleanup()
    const left = await rows(f)
    assert.equal(left[0]!.occurrenceNo, numbers[1])
    assert.equal((await f.event()).state, "started")
    assert.equal((await read(await f.query({ type: "status" }))).definitions, 1)
})
test("A new time after replies keeps each date's number, replies and waitlist order, and a shorter end cancels the rest", async (t) => {
    const f = fixture(t),
        start = await daily(f, 3, { type: "daily", interval: 1, count: 3 }, 1)
    const [first, second, third] = await rows(f)
    for (const userId of ["20", "21", "22"]) await rsvpFor(f, first!.occurrenceNo, "going", userId)
    await rsvpFor(f, third!.occurrenceNo, "maybe", "23")
    const queue = async (occurrenceNo: number) =>
        (await f.db.run((c) => c.db.query("eventRsvps").collect()))
            .filter((row) => row.occurrenceNo === occurrenceNo)
            .map((row) => [row.userId, row.allocation, row.queueOrder])
    const before = await queue(first!.occurrenceNo)
    const changed = await f.change({
        type: "calendar",
        calendar: { ...f.calendar(start + HOUR, 2), recurrence: { type: "daily", interval: 1, count: 2 } },
    })
    assert.equal(changed.event.notice.done, false)
    const after = await rows(f)
    assert.deepEqual(
        after.map((row) => [row.occurrenceNo, row.state, row.date.startsAt]),
        [
            [first!.occurrenceNo, "open", start + HOUR],
            [second!.occurrenceNo, "open", start + HOUR + EVENTS_DAY],
            [third!.occurrenceNo, "cancelled", third!.date.startsAt],
        ],
    )
    assert.deepEqual([after[0]!.going, after[0]!.waitlisted], [1, 2])
    assert.deepEqual(await queue(first!.occurrenceNo), before)
    const stored = await f.db.run((c) => c.db.query("events").unique())
    assert.deepEqual(stored!.notice!.moves, [
        { occurrenceNo: first!.occurrenceNo, fromStartsAt: start },
        { occurrenceNo: third!.occurrenceNo, fromStartsAt: third!.date.startsAt, cancelled: true },
    ])
    // Reminders follow the new times
    const reminders = (await f.db.run((c) => c.db.query("eventDeliveries").collect())).filter(
        (row) => row.state === "queued",
    )
    assert(reminders.every((row) => row.revision === changed.event.revision))
    assert(reminders.some((row) => row.startsAt === start + HOUR))
})
test("Once a repeat has begun its answer names where a change continues, and a change from there keeps the upcoming dates", async (t) => {
    const f = fixture(t),
        start = await daily(f, 10, { type: "daily", interval: 1, count: 10 })
    assert.equal((await f.event()).resume, undefined)
    // Three dates have started, so the plan continues at the fourth with seven dates left
    f.advance(start + 2 * EVENTS_DAY + HOUR / 2 - f.now())
    await f.cleanup()
    const before = await rows(f),
        fourth = before[3]!
    await rsvpFor(f, fourth.occurrenceNo, "going", "20")
    assert.deepEqual((await f.event()).resume, { localMinute: fourth.date.localMinute, count: 7 })
    // A weekly repeat of two dates from there keeps date four's number and reply and cancels the open dates past its end
    const at = fourth.date.startsAt,
        weekly: EventsCalendar = {
            ...f.calendar(at),
            recurrence: { type: "weekly", interval: 1, count: 2 },
            dates: [0, 7].map((day) => ({
                localMinute: new Date(at + day * EVENTS_DAY).toISOString().slice(0, 16),
                startsAt: at + day * EVENTS_DAY,
                endsAt: at + day * EVENTS_DAY + HOUR,
                offsetMinutes: 0,
            })),
        }
    await f.change({ type: "calendar", calendar: weekly })
    const after = await rows(f)
    assert.deepEqual(
        after.slice(0, 5).map((row) => [row.occurrenceNo, row.state, row.date.startsAt, row.going]),
        [
            ...before.slice(0, 3).map((row) => [row.occurrenceNo, row.state, row.date.startsAt, 0]),
            [fourth.occurrenceNo, "open", at, 1],
            [before[4]!.occurrenceNo, "open", at + 7 * EVENTS_DAY, 0],
        ],
    )
    assert(after.slice(5).every((row) => row.state === "cancelled"))
    // The new plan begins with its first date, and then continues at its second
    assert.equal((await f.event()).resume, undefined)
    f.advance(at - f.now() + 1)
    assert.deepEqual((await f.event()).resume, { localMinute: weekly.dates[1]!.localMinute, count: 1 })
    // While its last counted date runs, no date is left, and a new repeat would continue where the series comes next
    f.advance(7 * EVENTS_DAY)
    assert.deepEqual((await f.event()).resume, {
        localMinute: new Date(at + 14 * EVENTS_DAY).toISOString().slice(0, 16),
        count: 0,
    })
})
test("A change to a published repeat keeps the numbers and replies of open dates past a time that does not exist", async (t) => {
    const f = fixture(t)
    // Every Sunday at 02:30 in New York. The first dates end before March 8, when 02:30 does not exist there
    const weekly = (durationMinutes: number): EventsCalendar => {
        const dates = Array.from({ length: 9 }, (_, i) => {
            const localMinute = new Date(Date.parse("2026-01-04T02:30Z") + i * 7 * EVENTS_DAY)
                    .toISOString()
                    .slice(0, 16),
                { instantAt, offsetMinutes } = resolveCivilInstant(localMinute, "America/New_York", "reject")
            return { localMinute, startsAt: instantAt, endsAt: instantAt + durationMinutes * 60000, offsetMinutes }
        })
        return {
            localMinute: dates[0]!.localMinute,
            zone: "America/New_York",
            fold: "reject",
            durationMinutes,
            recurrence: { type: "weekly", interval: 1 },
            dates,
        }
    }
    await read(await f.enable())
    await f.create("weekly")
    await f.change({ type: "calendar", calendar: weekly(60) })
    await f.publish()
    const before = (await rows(f)).filter((row) => row.state === "open"),
        later = before.find((row) => row.date.localMinute === "2026-03-22T02:30")!
    assert(before.length > 9)
    await rsvpFor(f, later.occurrenceNo, "going", "20")
    await f.change({ type: "calendar", calendar: weekly(90) })
    const after = await rows(f)
    assert.deepEqual(
        after.map((row) => [row.occurrenceNo, row.state, row.date.localMinute]),
        before.map((row) => [row.occurrenceNo, "open", row.date.localMinute]),
    )
    const kept = after.find((row) => row.occurrenceNo === later.occurrenceNo)!
    assert.deepEqual([kept.going, kept.date.endsAt - kept.date.startsAt], [1, 90 * 60000])
    assert.equal((await f.db.run((c) => c.db.query("events").unique()))!.notice, undefined)
})
test("Moving one date keeps its number and replies, reissues its reminders and card, and refuses started or past times", async (t) => {
    const f = fixture(t),
        start = await daily(f, 2, { type: "daily", interval: 1, count: 2 })
    const [first, second] = await rows(f)
    await rsvpFor(f, second!.occurrenceNo, "going", "20")
    const at = start + 3 * EVENTS_DAY,
        date = {
            localMinute: new Date(at).toISOString().slice(0, 16),
            startsAt: at,
            endsAt: at + HOUR,
            offsetMinutes: 0,
        }
    const moved = await f.change({ type: "move", occurrenceNo: second!.occurrenceNo, date, fold: "reject" })
    assert.equal(moved.grant.action, "edit")
    const after = await rows(f)
    assert.deepEqual(after[1]!.date, date)
    assert.equal(after[1]!.occurrenceNo, second!.occurrenceNo)
    assert.equal(after[1]!.going, 1)
    const reminders = (await f.db.run((c) => c.db.query("eventDeliveries").collect())).filter(
        (row) => row.state === "queued" && row.occurrenceNo === second!.occurrenceNo,
    )
    assert.deepEqual(reminders.map((row) => row.dueAt).sort(), [at - 1440 * 60000, at - 60 * 60000].sort())
    // Moving the first date to after the second changes the card's first date
    const later = start + 4 * EVENTS_DAY,
        laterDate = {
            ...date,
            localMinute: new Date(later).toISOString().slice(0, 16),
            startsAt: later,
            endsAt: later + HOUR,
        }
    const card = await f.change({ type: "move", occurrenceNo: first!.occurrenceNo, date: laterDate, fold: "reject" })
    assert.match(JSON.stringify(card.grant.content), new RegExp(`<t:${Math.floor(at / 1000)}:f>`))
    assert.equal(card.event.next.startsAt, at)
    const move = async (occurrenceNo: number, value: object) =>
        f.manage({
            type: "move",
            eventNo: 1,
            expectedRevision: (await f.event()).revision,
            occurrenceNo,
            date: value,
            fold: "reject",
        } as EventsManageOperation)
    await status(await move(second!.occurrenceNo, { ...date, offsetMinutes: 60 }), 400)
    await status(await move(second!.occurrenceNo, { ...date, startsAt: at, endsAt: at + 2 * HOUR }), 400)
    const past = f.now() - 60000
    const refusedPast = await move(second!.occurrenceNo, {
        localMinute: new Date(past).toISOString().slice(0, 16),
        startsAt: past,
        endsAt: past + HOUR,
        offsetMinutes: 0,
    })
    assert.equal(refusedPast.status, 400)
    assert.deepEqual(await refusedPast.json(), { error: "Choose a time in the future", code: "REFUSED" })
    f.advance(at - f.now() + 1)
    const refusedStarted = await move(second!.occurrenceNo, laterDate)
    assert.equal(refusedStarted.status, 409)
    assert.deepEqual(await refusedStarted.json(), {
        error: `Date #${second!.occurrenceNo} has already started, so it stays as it was`,
        code: "REFUSED",
    })
})
test("A notice claims members in pages of ten before any DM, lists each member once with all their dates and never again", async (t) => {
    const f = fixture(t),
        start = await daily(f, 3, { type: "daily", interval: 1, count: 3 }, 1)
    const [first, second] = await rows(f)
    const members = Array.from({ length: 12 }, (_, i) => String(20 + i))
    for (const userId of members) await rsvpFor(f, first!.occurrenceNo, "going", userId)
    await rsvpFor(f, first!.occurrenceNo, "not-going", "40")
    await rsvpFor(f, second!.occurrenceNo, "maybe", "20")
    await f.change({
        type: "calendar",
        calendar: { ...f.calendar(start + HOUR, 3), recurrence: { type: "daily", interval: 1, count: 3 } },
    })
    const claim = async () => (await read(await f.work({ type: "notice-claim" }))).page
    const page = await claim()
    assert.deepEqual(
        page.targets.map((target: any) => target.userId),
        members.slice(0, 10),
    )
    assert.deepEqual(page.targets[0].dates, [
        { occurrenceNo: first!.occurrenceNo, choice: "going", startsAt: start + HOUR, fromStartsAt: start },
        {
            occurrenceNo: second!.occurrenceNo,
            choice: "maybe",
            startsAt: start + HOUR + EVENTS_DAY,
            fromStartsAt: start + EVENTS_DAY,
        },
    ])
    // The next page goes on without an outcome report, and member 20 is not listed again for the second date
    const rest = await claim()
    assert.deepEqual(
        rest.targets.map((target: any) => target.userId),
        members.slice(10),
    )
    assert.equal(await claim(), undefined)
    const stored = await f.db.run((c) => c.db.query("events").unique())
    assert.equal(stored!.noticeDueAt, undefined)
    await read(await f.work({ type: "notice-outcome", eventNo: 1, revision: page.revision, sent: 9, failed: 1 }))
    await read(await f.work({ type: "notice-outcome", eventNo: 1, revision: rest.revision, sent: 2, failed: 0 }))
    assert.deepEqual((await f.event()).notice, { sent: 11, failed: 1, done: true })
    // An outcome for a replaced notice changes nothing
    assert.equal(
        (await read(await f.work({ type: "notice-outcome", eventNo: 1, revision: 1, sent: 1, failed: 0 }))).recorded,
        false,
    )
})
test("A repeat may be any number of days apart, and one with a date past the last supported day is refused with that reason", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    const once = f.calendar(),
        start = once.dates[0]!.startsAt
    const repeat = async (recurrence: object) =>
        f.manage({
            type: "calendar",
            eventNo: 1,
            expectedRevision: (await f.event()).revision,
            calendar: { ...once, recurrence },
        } as EventsManageOperation)
    for (const recurrence of [
        { type: "daily", interval: Number.MAX_SAFE_INTEGER },
        { type: "weekly", interval: 1_000_000, count: 3 },
    ]) {
        const refused = await repeat(recurrence)
        assert.equal(refused.status, 400)
        assert.equal((await refused.json()).error, CIVIL_RANGE_REASON)
    }
    // Every 400 days from 2026, the second date is still far from the year 9999
    await read(await repeat({ type: "daily", interval: 400, count: 2 }))
    await f.publish()
    assert.equal((await rows(f)).length, 1)
    f.advance(3 * HOUR)
    await f.cleanup()
    assert.deepEqual(
        (await rows(f)).map((row) => row.date.startsAt),
        [start, start + 400 * EVENTS_DAY],
    )
    f.advance(400 * EVENTS_DAY)
    await f.cleanup()
    assert.equal((await f.event()).state, "completed")
})
test("A date can last weeks, an event keeps changing while many long dates run, and a repeat's date longer than 180 days is refused", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    const long = { ...f.calendar(), durationMinutes: 90 * 1440, recurrence: { type: "daily", interval: 1 } }
    long.dates = long.dates.map((date) => ({ ...date, endsAt: date.startsAt + 90 * EVENTS_DAY }))
    await f.change({ type: "calendar", calendar: long })
    await f.publish()
    // Twenty days at a time, so each stored date starts and keeps running for 90 days
    for (let step = 0; step < 4; step++) {
        f.advance(20 * EVENTS_DAY)
        await f.cleanup()
    }
    const started = (await rows(f)).filter((row) => row.state === "started")
    assert.ok(started.length > 60)
    await f.change({ type: "content", title: "Still going", description: "" })
    assert.equal((await f.event()).title, "Still going")
    const tooLong = await f.manage({
        type: "calendar",
        eventNo: 1,
        expectedRevision: (await f.event()).revision,
        calendar: {
            ...f.calendar(f.now() + 2 * HOUR),
            recurrence: { type: "daily", interval: 1 },
            durationMinutes: 180 * 1440 + 1,
            dates: f.calendar(f.now() + 2 * HOUR, 26).dates.map((date) => ({
                ...date,
                endsAt: date.startsAt + (180 * 1440 + 1) * 60000,
            })),
        },
    } as EventsManageOperation)
    assert.equal(tooLong.status, 400)
})
test("A single date may last a year, and making it a repeat checks the 180 days again", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    const season = (recurrence: object, count = 1) => {
        const value = f.calendar(f.now() + 2 * HOUR, count)
        return {
            ...value,
            recurrence,
            durationMinutes: 365 * 1440,
            dates: value.dates.map((date) => ({ ...date, endsAt: date.startsAt + 365 * EVENTS_DAY })),
        }
    }
    await f.change({ type: "calendar", calendar: season({ type: "none" }) })
    assert.equal((await f.event()).calendar.durationMinutes, 365 * 1440)
    const repeat = await f.manage({
        type: "calendar",
        eventNo: 1,
        expectedRevision: (await f.event()).revision,
        calendar: season({ type: "daily", interval: 1, count: 2 }, 2),
    } as EventsManageOperation)
    assert.equal(repeat.status, 400)
    assert.equal((await f.event()).calendar.recurrence.type, "none")
})
test("A repeat's reminder can come up to 179 days before its date, and is queued when the date is stored", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    const set = async (value: number[]) =>
        f.manage({
            type: "reminders",
            eventNo: 1,
            expectedRevision: (await f.event()).revision,
            offsets: value,
        } as EventsManageOperation)
    // A single date takes a longer reminder, and making it a repeat is refused with the reason
    await read(await set([179 * 1440 + 1]))
    const once = f.calendar(),
        start = once.dates[0]!.startsAt
    const repeat = await f.manage({
        type: "calendar",
        eventNo: 1,
        expectedRevision: (await f.event()).revision,
        calendar: { ...once, recurrence: { type: "daily", interval: 200 } },
    } as EventsManageOperation)
    assert.equal(repeat.status, 400)
    assert.equal(
        (await repeat.json()).error,
        "A reminder of a repeat comes at most 257760 minutes (179 days) before a date, since NeonFlux stores a repeat's later date once it is 180 days ahead",
    )
    await read(await set([179 * 1440]))
    // Every 200 days: The second date is stored once the first starts, and its reminder comes 179 days before it
    await f.change({ type: "calendar", calendar: { ...once, recurrence: { type: "daily", interval: 200 } } })
    await status(await set([179 * 1440 + 1]), 400)
    await f.publish()
    f.advance(3 * HOUR)
    await f.cleanup()
    const queued = (await f.db.run((c) => c.db.query("eventDeliveries").collect())).filter(
        (row) => row.state === "queued",
    )
    assert.deepEqual(
        queued.map((row) => [row.offsetMinutes, row.dueAt]),
        [[179 * 1440, start + 200 * EVENTS_DAY - 179 * EVENTS_DAY]],
    )
})
test("A single date far ahead takes a reminder a year before it, and one already past is skipped", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    const start = f.now() + 500 * EVENTS_DAY
    await f.change({ type: "calendar", calendar: f.calendar(start) })
    await f.change({ type: "reminders", offsets: [600 * 1440, 365 * 1440] })
    await f.publish()
    const queued = (await f.db.run((c) => c.db.query("eventDeliveries").collect())).filter(
        (row) => row.state === "queued",
    )
    // The 600-day reminder would have come before the date was set, so only the one a year ahead is queued
    assert.deepEqual(
        queued.map((row) => [row.offsetMinutes, row.dueAt]),
        [[365 * 1440, start - 365 * EVENTS_DAY]],
    )
})
test("A repeat's reminders reach as far as its 26 stored dates, and a longer one is refused with that reason", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create()
    const start = (await f.event()).calendar.dates[0].startsAt
    const daily = (recurrence: EventsCalendar["recurrence"]) => ({ ...f.calendar(start, 26), recurrence })
    const attempt = async (operation: Record<string, unknown>) =>
        f.manage({ ...operation, eventNo: 1, expectedRevision: (await f.event()).revision } as EventsManageOperation)
    const refused = async (operation: Record<string, unknown>) => {
        const answer = await attempt(operation)
        assert.equal(answer.status, 400)
        assert.equal(
            (await answer.json()).error,
            "A reminder of this repeat comes at most 36000 minutes (25 days) before a date, since NeonFlux stores its next 26 dates and adds each later date with its reminders as an earlier one starts",
        )
    }
    assert.equal(eventsReminderMaxMinutes(daily({ type: "daily", interval: 1 })), 25 * 1440)
    assert.equal(eventsReminderMaxMinutes(daily({ type: "daily", interval: 2 })), 51 * 1440)
    assert.equal(eventsReminderMaxMinutes(daily({ type: "weekly", interval: 1 })), 179 * 1440)
    assert.equal(eventsReminderMaxMinutes(daily({ type: "daily", interval: 1, count: 26 })), 179 * 1440)
    assert.equal(eventsReminderMaxMinutes(daily({ type: "daily", interval: 1, count: 27 })), 25 * 1440)
    // A single date takes a 30-day reminder, and making it a daily repeat without an end is refused
    await f.change({ type: "reminders", offsets: [30 * 1440] })
    await refused({ type: "calendar", calendar: daily({ type: "daily", interval: 1 }) })
    // 26 daily dates are all stored at once, so the 30-day reminder comes for each
    await f.change({ type: "calendar", calendar: daily({ type: "daily", interval: 1, count: 26 }) })
    await refused({ type: "calendar", calendar: daily({ type: "daily", interval: 1, count: 27 }) })
    await f.change({ type: "reminders", offsets: [25 * 1440] })
    await f.change({ type: "calendar", calendar: daily({ type: "daily", interval: 1 }) })
    await refused({ type: "reminders", offsets: [25 * 1440 + 1, 60] })
    // Of the first 26 dates only the last is 25 days ahead at publishing. The 25-day reminder of the 27th date is queued when the
    // first date starts and the backend stores the 27th
    await f.publish()
    f.advance(3 * HOUR)
    await f.cleanup()
    const queued = (await f.db.run((c) => c.db.query("eventDeliveries").collect())).filter(
        (row) => row.state === "queued",
    )
    assert.deepEqual(
        queued.map((row) => row.dueAt).sort((a, b) => a - b),
        [start + 25 * EVENTS_DAY - 25 * EVENTS_DAY, start + 26 * EVENTS_DAY - 25 * EVENTS_DAY],
    )
})
test("An event can have 20 reminders on each of its 26 dates, and a change requeues them all", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create("daily", f.now() + 2 * HOUR)
    const offsets = Array.from({ length: 20 }, (_, i) => i + 1)
    await f.change({ type: "reminders", offsets })
    const start = (await f.event()).calendar.dates[0].startsAt
    await f.change({
        type: "calendar",
        calendar: { ...f.calendar(start, 26), recurrence: { type: "daily", interval: 1 } },
    })
    await f.publish()
    const queued = async () =>
        (await f.db.run((c) => c.db.query("eventDeliveries").collect())).filter((row) => row.state === "queued")
    assert.equal((await queued()).length, 26 * 20)
    await f.change({ type: "content", title: "Renamed", description: "" })
    const after = await queued()
    assert.equal(after.length, 26 * 20)
    assert.ok(after.every((row) => row.revision === (after[0]!.revision as number)))
})
test("A member's replies are read in pages, so any number of kept replies still shows the soonest", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create("first")
    await f.publish(1)
    await f.create("second", f.now() + 3 * HOUR)
    await f.publish(2)
    // Replies kept on 250 dates of the first event that are gone fill more than one page
    await f.db.run(async (c) => {
        for (let i = 0; i < 250; i++)
            await c.db.insert("eventRsvps", {
                serverId: "1",
                eventNo: 1,
                occurrenceNo: 1000 + i,
                userId: "20",
                joinedAt: "2025-01-01T00:00:00.000Z",
                membershipGeneration: 1,
                revision: 1,
                choice: "going",
                allocation: "none",
                acceptedCreatedAt: 0,
                acceptedMessageId: String(5000 + i),
                observedAt: 0,
                createdAt: 0,
            })
    })
    await read(
        await f.http("/events/rsvp", {
            ...f.source(),
            context: f.context("20"),
            eventNo: 2,
            occurrenceNo: (await f.dates(2))[0].occurrenceNo,
            choice: "going",
        }),
    )
    const first = await read(await f.query({ type: "mine" }, f.context("20")))
    assert.deepEqual(first.entries, [])
    assert.ok(first.nextCursor)
    const next = await read(await f.query({ type: "mine", cursor: first.nextCursor }, f.context("20")))
    assert.deepEqual(
        next.entries.map((e: { name: string }) => e.name),
        ["second"],
    )
    assert.equal(next.nextCursor, undefined)
})
test("A day's source receipts never block an RSVP, however many a server holds", async (t) => {
    const f = fixture(t)
    await daily(f, 2, { type: "daily", interval: 1, count: 2 })
    const [first] = await rows(f)
    await f.db.run(async (c) => {
        const state = (await c.db.query("eventSettings").first())!
        await c.db.patch(state._id, { receipts: 60000 })
    })
    await rsvpFor(f, first!.occurrenceNo, "going", "20")
    assert.equal((await f.db.run((c) => c.db.query("eventSettings").first()))!.receipts, 60001)
})
test("Replies kept on ended dates never block a new RSVP, however many a server holds", async (t) => {
    const f = fixture(t)
    await daily(f, 2, { type: "daily", interval: 1, count: 2 })
    const [first] = await rows(f)
    // The server's reply count stands for 60,000 replies kept on ended dates
    await f.db.run(async (c) => {
        const state = (await c.db.query("eventSettings").first())!
        await c.db.patch(state._id, { rsvps: 60000 })
    })
    await rsvpFor(f, first!.occurrenceNo, "going", "20")
    assert.equal((await f.db.run((c) => c.db.query("eventSettings").first()))!.rsvps, 60001)
})
test("A member who changes a reply between notice pages is still told only once", async (t) => {
    const f = fixture(t),
        start = await daily(f, 3, { type: "daily", interval: 1, count: 3 })
    const [first, second] = await rows(f)
    const members = Array.from({ length: 12 }, (_, i) => String(20 + i))
    for (const userId of members) await rsvpFor(f, first!.occurrenceNo, "going", userId)
    await rsvpFor(f, second!.occurrenceNo, "maybe", "20")
    await f.change({
        type: "calendar",
        calendar: { ...f.calendar(start + HOUR, 3), recurrence: { type: "daily", interval: 1, count: 3 } },
    })
    const claim = async () => (await read(await f.work({ type: "notice-claim" }))).page
    const claimed = (await claim()).targets.map((target: any) => target.userId)
    assert.ok(claimed.includes("20"))
    // Member 20 changes the first date to Not going before the next page
    await rsvpFor(f, first!.occurrenceNo, "not-going", "20")
    for (let page = await claim(); page; page = await claim())
        claimed.push(...page.targets.map((target: any) => target.userId))
    assert.deepEqual(claimed, members)
})
test("A change while a notice is going out gets its own notice afterwards, so no member hears of one change twice", async (t) => {
    const f = fixture(t),
        start = await daily(f, 3, { type: "daily", interval: 1, count: 3 })
    const [first, second] = await rows(f)
    const members = Array.from({ length: 12 }, (_, i) => String(20 + i))
    for (const userId of members) await rsvpFor(f, first!.occurrenceNo, "going", userId)
    await rsvpFor(f, second!.occurrenceNo, "maybe", "20")
    await rsvpFor(f, second!.occurrenceNo, "going", "50")
    const claim = async () => (await read(await f.work({ type: "notice-claim" }))).page
    const moveTo = (occurrenceNo: number, at: number) =>
        f.change({
            type: "move",
            occurrenceNo,
            fold: "reject",
            date: {
                localMinute: new Date(at).toISOString().slice(0, 16),
                startsAt: at,
                endsAt: at + HOUR,
                offsetMinutes: 0,
            },
        })
    await moveTo(first!.occurrenceNo, start + HOUR)
    const page = await claim()
    assert.deepEqual(
        page.targets.map((target: any) => target.userId),
        members.slice(0, 10),
    )
    // The second date moves while the first notice is half sent
    await moveTo(second!.occurrenceNo, start + EVENTS_DAY + HOUR)
    const rest = await claim()
    assert.equal(rest.revision, page.revision)
    assert.deepEqual(
        rest.targets.map((target: any) => target.userId),
        members.slice(10),
    )
    const next = await claim()
    assert.notEqual(next.revision, page.revision)
    assert.deepEqual(
        next.targets.map((target: any) => [target.userId, target.dates.map((date: any) => date.occurrenceNo)]),
        [
            ["20", [second!.occurrenceNo]],
            ["50", [second!.occurrenceNo]],
        ],
    )
    assert.equal(await claim(), undefined)
    await read(await f.work({ type: "notice-outcome", eventNo: 1, revision: next.revision, sent: 2, failed: 0 }))
    assert.deepEqual((await f.event()).notice, { sent: 2, failed: 0, done: true })
})
test("Notices wait while events are off, and cancelling an event tells its members once instead of the notice before", async (t) => {
    const f = fixture(t),
        start = await daily(f, 2, { type: "daily", interval: 1, count: 2 })
    const [first] = await rows(f)
    await rsvpFor(f, first!.occurrenceNo, "going", "20")
    await f.change({
        type: "calendar",
        calendar: { ...f.calendar(start + HOUR, 2), recurrence: { type: "daily", interval: 1, count: 2 } },
    })
    await read(await f.manage({ type: "settings", expectedRevision: 2, enabled: false }))
    assert.equal((await read(await f.work({ type: "notice-claim" }))).page, undefined)
    await read(await f.manage({ type: "settings", expectedRevision: 3, enabled: true }))
    await f.change({ type: "cancel" })
    const { page } = await read(await f.work({ type: "notice-claim", cancelled: true }))
    assert.equal(page.cancelled, true)
    assert.deepEqual(
        page.targets.map((target: any) => [
            target.userId,
            target.dates.map((date: any) => [date.cancelled, date.fromStartsAt]),
        ]),
        // The time members know is the one from before the change nobody was told of
        [["20", [[true, start]]]],
    )
    assert.equal((await read(await f.work({ type: "notice-claim", cancelled: true }))).page, undefined)
    assert.equal((await f.db.run((c) => c.db.query("events").unique()))!.noticeDueAt, undefined)
})
test("A date moved again names the time each member knows, and one moved back before anyone was told tells nobody", async (t) => {
    const f = fixture(t),
        start = await daily(f, 1, { type: "none" })
    const [date] = await rows(f),
        members = Array.from({ length: 12 }, (_, i) => String(20 + i))
    for (const userId of members) await rsvpFor(f, date!.occurrenceNo, "going", userId)
    const moveTo = (at: number) =>
        f.change({
            type: "move",
            occurrenceNo: date!.occurrenceNo,
            fold: "reject",
            date: {
                localMinute: new Date(at).toISOString().slice(0, 16),
                startsAt: at,
                endsAt: at + HOUR,
                offsetMinutes: 0,
            },
        })
    const claim = async () =>
        ((await read(await f.work({ type: "notice-claim" }))).page?.targets ?? []).map((target: any) => [
            target.userId,
            target.dates[0].fromStartsAt - start,
            target.dates[0].startsAt - start,
        ])
    await moveTo(start + HOUR)
    await moveTo(start)
    assert.deepEqual(await claim(), [])
    // Ten of twelve are told of the first move before the second is made
    await moveTo(start + HOUR)
    assert.deepEqual(
        await claim(),
        members.slice(0, 10).map((userId) => [userId, 0, HOUR]),
    )
    await moveTo(start + 2 * HOUR)
    // The other two hear of the latest time only, and the ten of what changed since
    assert.deepEqual(
        await claim(),
        members.slice(10).map((userId) => [userId, 0, 2 * HOUR]),
    )
    assert.deepEqual(
        await claim(),
        members.slice(0, 10).map((userId) => [userId, HOUR, 2 * HOUR]),
    )
    assert.deepEqual(await claim(), [])
})
test("Cancelled and completed events stop counting toward the 50", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    for (let i = 0; i < 50; i++)
        await read(await f.manage({ type: "create", name: `event-${i}`, title: "Gathering", channelId: "30" }))
    const extra = () => f.manage({ type: "create", name: "extra", title: "Gathering", channelId: "30" })
    await status(await extra(), 429)
    await f.change({ type: "calendar", calendar: f.calendar() }, 1)
    await f.publish(1)
    await f.change({ type: "cancel" }, 1)
    await read(await extra())
    await f.change({ type: "calendar", calendar: f.calendar() }, 2)
    await f.publish(2)
    f.advance(4 * HOUR)
    await f.cleanup()
    assert.equal((await read(await f.query({ type: "status" }))).definitions, 49)
    assert.equal((await f.event(2)).state, "completed")
})
test("Cancelled and completed events stored before they stopped counting leave room for live ones", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    for (let i = 0; i < 50; i++)
        await read(await f.manage({ type: "create", name: `event-${i}`, title: "Gathering", channelId: "30" }))
    // The old rule cancelled and completed events without releasing them, so the counter still holds both
    await f.db.run(async (ctx) => {
        for (const [eventNo, state] of [
            [1, "cancelled"],
            [2, "completed"],
        ] as const) {
            const row = await ctx.db
                .query("events")
                .withIndex("by_number", (q) => q.eq("serverId", "1").eq("eventNo", eventNo))
                .unique()
            await ctx.db.patch(row!._id, { state })
        }
    })
    assert.equal((await read(await f.query({ type: "status" }))).definitions, 48)
    const create = (name: string) => f.manage({ type: "create", name, title: "Gathering", channelId: "30" })
    await read(await create("first"))
    await read(await create("second"))
    await status(await create("third"), 429)
    assert.equal((await read(await f.query({ type: "status" }))).definitions, 50)
})

test("Creating and changing an event numbered past the first 1,000 has audit Details", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    const first = await f.create("first")
    // 1,000 cancelled copies before the next event, so its number sorts after the first 1,000 the audit view reads of a list
    await f.db.run(async (ctx) => {
        const { _id, _creationTime, ...row } = (await ctx.db
            .query("events")
            .withIndex("by_number", (q) => q.eq("serverId", "1").eq("eventNo", first))
            .unique())!
        for (let eventNo = first + 1; eventNo <= first + 1000; eventNo++)
            await ctx.db.insert("events", { ...row, eventNo, name: `copy${eventNo}`, state: "cancelled" })
        const settings = (await ctx.db
            .query("eventSettings")
            .withIndex("by_server", (q) => q.eq("serverId", "1"))
            .unique())!
        await ctx.db.patch(settings._id, { nextEventNo: first + 1001 })
    })
    const created = (await read(await f.manage({ type: "create", name: "late", title: "Late", channelId: "30" }))).event
    assert.equal(created.eventNo, first + 1001)
    await f.change({ type: "content", title: "Later", description: "" }, created.eventNo)
    const changes = await f.db.run(async (ctx) =>
        Promise.all(
            (await ctx.db.query("auditLogEntries").order("desc").take(2)).map(
                async (entry) =>
                    (
                        await ctx.db
                            .query("auditLogChanges")
                            .filter((q) => q.eq(q.field("entryId"), entry._id))
                            .first()
                    )?.changes ?? [],
            ),
        ),
    )
    // Entries are named by the event's name. A created event shows only what it brings
    assert.deepEqual(changes[0], [{ path: "events[late].title", before: "Late", after: "Later" }])
    assert.deepEqual(
        changes[1]!.filter((row) => !row.path.startsWith("events[late].")),
        [],
    )
    assert.ok(changes[1]!.some((row) => row.path === "events[late].eventNo" && row.after === created.eventNo))
})

test("Card index lists published open event cards and reaction RSVPs switch, promote waitlist and preserve command RSVPs", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    const eventNo = await f.create("gather", f.now() + 2 * 3600000, 1)
    // Draft event is omitted from card-index
    const beforePublish = await read(await f.http("/events/work", { serverId: "1", operation: { type: "card-index" } }))
    assert.deepEqual(beforePublish, { type: "card-index", cards: [] })

    await f.publish(eventNo)
    const indexed = await read(await f.http("/events/work", { serverId: "1", operation: { type: "card-index" } }))
    assert.equal(indexed.type, "card-index")
    assert.equal(indexed.cards.length, 1)
    const card = indexed.cards[0]
    assert.deepEqual([card.eventNo, card.channelId, card.cardChannelId], [eventNo, "30", "30"])
    assert.ok(card.messageId)

    const reactRsvp = (
        userId: string,
        choice: "going" | "maybe" | "not-going" | "none",
        removing?: "going" | "maybe" | "not-going",
        cardChannelId = card.cardChannelId,
        messageId = card.messageId,
    ) =>
        f.http("/events/rsvp", {
            serverId: "1",
            messageId,
            createdAt: f.now(),
            context: f.context(userId),
            eventNo,
            choice,
            reaction: { cardChannelId, ...(removing ? { removing } : {}) },
        })

    // Wrong card message ID is rejected with 404
    await status(await reactRsvp("20", "going", undefined, card.cardChannelId, "999999"), 404)

    // Two members react Going on the same card message without receipt conflicts; first takes seat, second is waitlisted
    const first = await read(await reactRsvp("20", "going"))
    assert.equal(first.accepted, true)
    assert.equal(first.rsvp.allocation, "seat")
    const second = await read(await reactRsvp("21", "going"))
    assert.equal(second.accepted, true)
    assert.equal(second.rsvp.allocation, "waitlist")

    // Duplicate same reaction is a no-op
    assert.equal((await read(await reactRsvp("20", "going"))).accepted, false)

    // First member switches Going -> Not going in the same millisecond: frees seat and wakes waitlist promotion
    const switched = await read(await reactRsvp("20", "not-going"))
    assert.equal(switched.accepted, true)
    assert.equal(switched.rsvp.choice, "not-going")
    assert.equal(switched.rsvp.allocation, "none")
    assert.equal(switched.occurrence.going, 0)
    assert.equal(switched.occurrence.waitlisted, 1)

    const head = await f.head()
    assert.equal(head.claimed, true)
    assert.equal(head.binding.userId, "21")
    const promoted = await read(await f.promote(head.binding, f.context("21")))
    assert.equal(promoted.promoted, true)

    // Removing a mismatched emoji does not clear; removing the matching emoji clears to none
    assert.equal((await read(await reactRsvp("20", "none", "going"))).accepted, false)
    const cleared = await read(await reactRsvp("20", "none", "not-going"))
    assert.equal(cleared.accepted, true)
    assert.equal(cleared.rsvp.choice, "none")

    // Command-set RSVP is never cleared by removing a reaction
    await f.rsvp("maybe", "22", 1)
    assert.equal((await read(await reactRsvp("22", "none", "maybe"))).accepted, false)
    assert.equal((await f.own("22", eventNo)).choice, "maybe")

    // Cancelling the event removes it from card-index
    await f.change({ type: "cancel" }, eventNo)
    const afterCancel = await read(await f.http("/events/work", { serverId: "1", operation: { type: "card-index" } }))
    assert.deepEqual(afterCancel, { type: "card-index", cards: [] })
})

test("Reactions a card got while the bot was away are named once, and one that answered an earlier date is not", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    const eventNo = await f.create("weekly", f.now() + 2 * 3600000, null)
    const { dates, ...single } = f.calendar(f.now() + 2 * 3600000)
    await f.change(
        {
            type: "calendar",
            calendar: {
                ...single,
                recurrence: { type: "weekly", interval: 1, count: 10 },
                dates: Array.from({ length: 10 }, (_, week) => {
                    const startsAt = dates[0]!.startsAt + week * 7 * EVENTS_DAY
                    return {
                        localMinute: new Date(startsAt).toISOString().slice(0, 16),
                        startsAt,
                        endsAt: startsAt + 3600000,
                        offsetMinutes: 0,
                    }
                }),
            },
        },
        eventNo,
    )
    await f.publish(eventNo)
    const card = (await read(await f.work({ type: "card-index" }))).cards[0],
        bound = { eventNo, messageId: card.messageId as string }
    const react = async (userId: string, choice: string) =>
        read(
            await f.http("/events/rsvp", {
                ...bound,
                serverId: "1",
                createdAt: f.now(),
                context: f.context(userId),
                choice,
                reaction: { cardChannelId: card.cardChannelId },
            }),
        )
    const missed = async (...held: [userId: string, choice: string][]) =>
        (
            await read(
                await f.work({
                    type: "card-missed",
                    ...bound,
                    held: held.map(([userId, choice]) => ({ userId, choice })),
                }),
            )
        ).userIds
    const answers = async () => (await read(await f.work({ type: "card-answers", ...bound }))).answers
    await react("20", "going")
    await f.rsvp("maybe", "21", eventNo)
    // 20 kept the answer, 21 answered by command, 22 is new and 20 may also have switched
    assert.deepEqual(await missed(["20", "going"], ["21", "going"], ["22", "going"]), ["22"])
    assert.deepEqual(await missed(["20", "maybe"]), ["20"])
    assert.deepEqual(await answers(), [{ userId: "20", choice: "going" }])
    assert.deepEqual(
        await read(
            await f.work({ type: "card-missed", eventNo, messageId: "999", held: [{ userId: "22", choice: "going" }] }),
        ),
        { type: "card-missed", userIds: [] },
    )
    // On the next date the old reaction is still on the card and answers nothing, while a new one does
    f.advance(EVENTS_DAY)
    assert.deepEqual(await answers(), [])
    assert.deepEqual(await missed(["20", "going"], ["22", "going"]), ["22"])
    // Once the answers of earlier dates are deleted, a reaction without an answer may be old
    for (let day = 0; day < 40; day++) {
        f.advance(EVENTS_DAY)
        await f.cleanup()
    }
    assert.deepEqual(await missed(["20", "going"], ["22", "going"]), [])
    await react("20", "going")
    assert.deepEqual(await missed(["20", "maybe"]), ["20"])
})

test("Chat destination moves a draft event to another channel and rejects published events", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create("drafted", f.now() + 3600000)
    const draft = await f.event(1)
    const moved = await read(
        await f.manage(
            { type: "destination", eventNo: 1, expectedRevision: draft.revision, channelId: "31" },
            f.context("10", undefined, "31"),
        ),
    )
    assert.equal(moved.event.channelId, "31")
    await read(
        await f.manage(
            { type: "publish", eventNo: 1, expectedRevision: moved.event.revision },
            f.context("10", undefined, "31"),
        ),
    )
    const published = await f.event(1)
    await status(
        await f.manage(
            { type: "destination", eventNo: 1, expectedRevision: published.revision, channelId: "30" },
            f.context("10", undefined, "30"),
        ),
        409,
    )
})

const claimCard = async (f: ReturnType<typeof fixture>) => (await read(await f.work({ type: "card-claim" }))).card
const cardDone = async (f: ReturnType<typeof fixture>, card: any, outcome = "shown", cleared = true) =>
    read(
        await f.work({
            type: "card-done",
            eventNo: card.eventNo,
            postNo: card.postNo,
            generation: card.generation,
            outcome,
            cleared,
        }),
    )
const reactTo = async (
    f: ReturnType<typeof fixture>,
    eventNo: number,
    userId: string,
    choice: string,
    removing?: string,
) => {
    const card = (await read(await f.work({ type: "card-index" }))).cards.find((c: any) => c.eventNo === eventNo)
    return read(
        await f.http("/events/rsvp", {
            serverId: "1",
            messageId: card.messageId,
            createdAt: f.now(),
            context: f.context(userId),
            eventNo,
            choice,
            reaction: { cardChannelId: card.cardChannelId, ...(removing ? { removing } : {}) },
        }),
    )
}
test("When a date of a repeat starts, its card moves on to the next one, and reactions the bot took off clear no answer", async (t) => {
    const f = fixture(t)
    await daily(f, 3, { type: "daily", interval: 1, count: 3 })
    const [first, second, third] = await rows(f)
    await reactTo(f, 1, "20", "going")
    assert.equal(await claimCard(f), undefined)
    // The first date starts, and one member answers for the second before the bot gets to the card
    f.advance(first!.date.startsAt - f.now())
    assert.equal((await reactTo(f, 1, "21", "going")).occurrence.occurrenceNo, second!.occurrenceNo)
    const card = await claimCard(f)
    assert.equal(card.reset, true)
    const shown = card.content.embed.fields.find((field: any) => field.name === "Next date").value
    assert.ok(shown.includes(`<t:${second!.date.startsAt / 1000}:f>`))
    assert.equal(await claimCard(f), undefined)
    // Meanwhile nothing else edits the card, since both would expect another text on it
    const during = await f.manage({
        type: "content",
        eventNo: 1,
        expectedRevision: (await f.event()).revision,
        title: "New",
        description: "",
    })
    assert.equal(during.status, 409)
    f.advance(1000)
    assert.deepEqual(await cardDone(f, card), { type: "progress", recorded: true })
    const answers = async () =>
        (await read(await f.work({ type: "card-answers", eventNo: 1, messageId: card.messageId }))).answers
    assert.deepEqual(await answers(), [])
    f.advance(1000)
    await reactTo(f, 1, "22", "maybe")
    assert.deepEqual(await answers(), [{ userId: "22", choice: "maybe" }])
    // 20 answered the first date the same way. On the cleared card a ✅ is a new one, but only when it was read after the clearing
    const missed = async (readAt?: number) =>
        (
            await read(
                await f.work({
                    type: "card-missed",
                    eventNo: 1,
                    messageId: card.messageId,
                    held: [{ userId: "20", choice: "going" }],
                    ...(readAt === undefined ? {} : { readAt }),
                }),
            )
        ).userIds
    assert.deepEqual([await missed(), await missed(f.now() - 5000), await missed(f.now())], [[], [], ["20"]])
    // A later change by staff expects the text the bot wrote
    const change = await f.change({ type: "content", title: "Renamed", description: "" })
    assert.deepEqual(change.grant.expectedContent.embed.fields[0].value, shown)
    await f.apply(change.grant)
    // The last date has none after it, so its card stays as it is
    f.advance(second!.date.startsAt - f.now())
    const last = await claimCard(f)
    assert.ok(JSON.stringify(last.content).includes(`<t:${third!.date.startsAt / 1000}:f>`))
    await cardDone(f, last)
    f.advance(third!.date.startsAt - f.now())
    assert.equal(await claimCard(f), undefined)
})
test("A card the bot could not change is tried again with growing waits, and one without its message no more", async (t) => {
    const f = fixture(t)
    await daily(f, 3, { type: "daily", interval: 1, count: 3 })
    const [first] = await rows(f)
    await reactTo(f, 1, "20", "going")
    f.advance(first!.date.startsAt - f.now())
    await cardDone(f, await claimCard(f), "failed", false)
    assert.equal(await claimCard(f), undefined)
    f.advance(60000)
    await cardDone(f, await claimCard(f), "failed", false)
    f.advance(60000)
    assert.equal(await claimCard(f), undefined)
    f.advance(60000)
    // A claim that never reported is free again after a minute
    assert.ok(await claimCard(f))
    f.advance(60000)
    // Without Manage messages the old reactions stay, so they keep saying nothing about the next date
    const card = await claimCard(f)
    await cardDone(f, card, "shown", false)
    f.advance(1000)
    const held = {
        type: "card-missed",
        eventNo: 1,
        messageId: card.messageId,
        held: [{ userId: "20", choice: "going" }],
    }
    assert.deepEqual((await read(await f.work({ ...held, readAt: f.now() }))).userIds, [])
    f.advance(EVENTS_DAY)
    await cardDone(f, await claimCard(f), "gone", false)
    f.advance(EVENTS_DAY)
    assert.equal(await claimCard(f), undefined)
})
test("The card of a cancelled event says so, also while events are off, and an older bot is not told what it cannot read", async (t) => {
    const f = fixture(t)
    await daily(f, 2, { type: "daily", interval: 1, count: 2 })
    const [first, second] = await rows(f)
    await rsvpFor(f, first!.occurrenceNo, "going", "20")
    await rsvpFor(f, second!.occurrenceNo, "maybe", "20")
    await rsvpFor(f, second!.occurrenceNo, "not-going", "21")
    await f.change({ type: "cancel" })
    await read(await f.manage({ type: "settings", expectedRevision: 2, enabled: false }))
    const card = await claimCard(f)
    assert.equal(card.reset, false)
    assert.deepEqual(
        card.content.embed.fields.map((field: any) => field.name),
        ["Cancelled"],
    )
    await cardDone(f, card, "shown", false)
    assert.equal(await claimCard(f), undefined)
    await read(await f.manage({ type: "settings", expectedRevision: 3, enabled: true }))
    const { page } = await read(await f.work({ type: "notice-claim" }))
    assert.equal("cancelled" in page, false)
    assert.deepEqual(
        page.targets.map((target: any) => [target.userId, target.dates.length]),
        [["20", 2]],
    )
})
test("A deleted card is posted again with its answers, and only once its first post is settled", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create("gather", f.now() + 2 * HOUR, null)
    const { grant } = await f.publish(1, false)
    const repost = async (postNo: number) =>
        f.manage({ type: "repost", eventNo: 1, expectedRevision: (await f.event()).revision, postNo })
    await status(await repost(grant.postNo), 409)
    await f.apply(grant)
    await reactTo(f, 1, "20", "going")
    await reactTo(f, 1, "21", "going")
    await status(await repost(grant.postNo + 1), 409)
    const again = await read(await repost(grant.postNo))
    assert.equal(again.grant.action, "send")
    assert.notEqual(again.grant.postNo, grant.postNo)
    await f.apply(again.grant)
    const occurrence = (await f.dates())[0]
    assert.equal(occurrence.going, 2)
    // An answer from the old card counts on. A reaction on the new one takes it over, and only then taking it off clears it
    const card = (await read(await f.work({ type: "card-index" }))).cards[0]
    assert.notEqual(card.messageId, grant.messageId)
    assert.deepEqual(
        (await read(await f.work({ type: "card-answers", eventNo: 1, messageId: card.messageId }))).answers,
        [],
    )
    f.advance(1000)
    await reactTo(f, 1, "20", "none", "going")
    await reactTo(f, 1, "21", "going")
    f.advance(1000)
    await reactTo(f, 1, "21", "none", "going")
    assert.equal((await f.dates())[0].going, 1)
})
test("A reposted card in a forum gets a post of its own", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create("gather", f.now() + 2 * HOUR, null)
    const { grant } = await f.publish(1, false)
    const inPost = async (value: any, threadId: string) => {
        assert((await read(await f.dispatch(value))).claimed)
        await read(
            await f.http("/publishing/outcome", {
                serverId: "1",
                postNo: value.postNo,
                attemptId: value.attemptId,
                generation: value.generation,
                sourceId: value.sourceId,
                claimToken: "a".repeat(32),
                outcome: "sent",
                messageId: threadId,
                threadId,
            }),
        )
    }
    await inPost(grant, "7001")
    assert.equal((await f.event()).postId, "7001")
    const again = await f.change({ type: "repost", postNo: grant.postNo })
    assert.deepEqual([again.grant.channelId, again.grant.forumPostName], ["30", "Gathering"])
    await inPost(again.grant, "7002")
    assert.equal((await f.event()).postId, "7002")
})
test("A reminder mentions the members with a seat, unless staff turned that off, and its record keeps no name once it was sent", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create("gather", f.now() + 30 * 60000, 2)
    await f.change({ type: "reminders", offsets: [20, 10] })
    await f.publish()
    for (const userId of ["20", "21", "22"]) await f.rsvp("going", userId)
    await f.rsvp("maybe", "23")
    f.advance(10 * 60000)
    const { grant } = await read(await f.reserve(f.deliveryBinding((await f.due())[0])))
    assert.equal(grant.content.content.split("\n").at(-1), "<@20> <@21>")
    await f.apply(grant)
    const stored = await f.db.run(async (c) => [
        ...(await c.db.query("publishingAttempts").collect()),
        ...(await c.db.query("publishingPosts").collect()),
    ])
    assert.ok(!JSON.stringify(stored).includes("<@"))
    // Only an answer that was asked for names the setting, which an older bot could not read
    const settings = async (asked: boolean) =>
        (await read(await f.query({ type: "settings", ...(asked ? { mentions: true } : {}) }))).settings
    assert.deepEqual(
        [await settings(false), (await settings(true)).mentions],
        [{ enabled: true, revision: 2, threads: false }, true],
    )
    const off = await read(await f.manage({ type: "mentions", expectedRevision: 2, enabled: false }))
    assert.equal(off.settings.mentions, false)
    f.advance(10 * 60000)
    const second = (await read(await f.reserve(f.deliveryBinding((await f.due())[0])))).grant
    assert.ok(!second.content.content.includes("<@"))
})
test("A reminder that never reached Fluxer is tried again while it has time, and leaves no post behind", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create("gather", f.now() + 20 * 60000, null)
    await f.change({ type: "reminders", offsets: [10] })
    await f.publish()
    f.advance(10 * 60000)
    const posts = () => f.db.run(async (c) => (await c.db.query("publishingPosts").collect()).length)
    const { grant } = await read(await f.reserve(f.deliveryBinding((await f.due())[0])))
    await read(await f.outcome(grant, "failed", false))
    assert.deepEqual([(await f.due()).length, await posts()], [0, 1])
    f.advance(60000)
    const again = (await read(await f.reserve(f.deliveryBinding((await f.due())[0])))).grant
    await f.apply(again)
    assert.equal(await posts(), 2)
})
test("The event list starts with the next date and leaves out what is over, which has a list of its own", async (t) => {
    const f = fixture(t),
        now = f.now()
    await read(await f.enable())
    for (const [name, hours] of [
        ["late", 5],
        ["soon", 2],
        ["over", 1],
        ["dropped", 3],
        ["sketch", 4],
    ] as const)
        await f.create(name, now + hours * HOUR, null)
    for (const eventNo of [1, 2, 3, 4]) await f.publish(eventNo)
    await f.change({ type: "cancel" }, 4)
    f.advance(2.5 * HOUR)
    await f.cleanup()
    const list = async (operation: object, userId = "10") =>
        (await read(await f.query({ type: "agenda", ...operation }, f.context(userId)))).events.map((event: any) => [
            event.name,
            event.state,
            event.startsAt === undefined ? undefined : (event.startsAt - now) / HOUR,
        ])
    assert.deepEqual(await list({}), [
        ["soon", "started", 2],
        ["late", "open", 5],
        ["sketch", "draft", 4],
    ])
    assert.deepEqual(
        (await list({}, "20")).map(([name]: any) => name),
        ["soon", "late"],
    )
    assert.deepEqual(await list({ past: true }), [
        ["dropped", "cancelled", undefined],
        ["over", "completed", undefined],
    ])
    assert.deepEqual(await list({ past: true, beforeEventNo: 4 }), [["over", "completed", undefined]])
})
test("Reactions on a card count while an edit of it failed or was not confirmed", async (t) => {
    const f = fixture(t)
    await read(await f.enable())
    await f.create("gather", f.now() + 2 * HOUR, null)
    await f.publish()
    const { grant } = await f.change({ type: "content", title: "Renamed", description: "" })
    assert.equal((await reactTo(f, 1, "20", "going")).accepted, true)
    assert((await read(await f.dispatch(grant))).claimed)
    await read(await f.outcome(grant, "failed"))
    assert.equal((await reactTo(f, 1, "21", "going")).accepted, true)
})
