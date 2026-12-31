import { v } from "convex/values"
import { action, internalMutation, internalQuery, mutation } from "./_generated/server.js"
import { requireServed, serviceMutation, serviceQuery } from "./serviceGuard.ts"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import { internal } from "./_generated/api.js"
import type { VerificationRide, VerificationView } from "../verification-contracts.js"
import {
    VerificationClaimRequest,
    VerificationDeliveryRequest,
    VerificationIssueRequest,
    VerificationReadyRequest,
    VerificationRequestRequest,
    VerificationReviewRequest,
    type VerificationClaimResult,
    type VerificationDeliveryResult,
    type VerificationIssueResult,
    type VerificationReady,
    type VerificationReadyResult,
    type VerificationReviewResult,
} from "@neonflux/contracts/verification"
import { serverPrefix } from "./generalSettings.ts"
import { storedCookieSession, verifiedDashboardIdentity } from "./dashboard.ts"
import {
    verificationHash,
    VERIFICATION_ATTEMPTS,
    VERIFICATION_ISSUE_COOLDOWN,
    VERIFICATION_LINK_TTL,
    VERIFICATION_RETRY_WAIT,
    VERIFICATION_SOLVE_TTL,
} from "./captchaDomain.ts"
import {
    beginRide,
    calmDraw,
    createMotionCaptcha,
    motionChallenge,
    rideMotion,
    rideOn,
    rideWorthChecking,
} from "./motionCaptcha.ts"
import { MOTION_CAPTCHA_LOOP, MOTION_CAPTCHA_VERSION, isSparkPath } from "@neonflux/contracts/motion-captcha"
import { memberContext } from "./rolesDomain.ts"
import { rolePanel } from "./rolesStore.ts"
import { requireAdministrator } from "./moderationStore.ts"
import { participationAvailability, rolePolicy } from "./roleClaims.ts"
import { decode, fail, fresh, requireServer } from "./validation.ts"
import { ringWork } from "./workSignal.ts"
import { asksTurnstile, verifyTurnstileToken } from "./turnstile.ts"

type Read = MutationCtx | QueryCtx
/** What a link answers while the server raised DEFCON or turned verification off. The website shows its own text for it */
const VERIFICATION_PAUSED = "Verification is paused"
const clearedCaptcha = { motionSeed: undefined, motionDraw: undefined }
async function rowById(ctx: Read, challengeId: string) {
    const id = ctx.db.normalizeId("verificationLinks", challengeId),
        row = id ? await ctx.db.get(id) : null
    if (!row) fail(404, "Verification request not found")
    return row
}
async function current(ctx: Read, row: Doc<"verificationLinks">) {
    // Public verification actions reach this without a bot request, so it checks the installation itself
    await requireServed(ctx, row.serverId)
    const policy = await rolePolicy(ctx, row.serverId),
        panel = await rolePanel(ctx, row.serverId, row.panelName)
    // The link works again once this ends, so the website tells it apart from one that is of no use any more
    if (!policy.settings.verificationEnabled || policy.defcon !== 3) fail(403, VERIFICATION_PAUSED)
    // Links bind to the posted rules message and its revision, so unrelated role settings and panel edits leave them valid
    if (
        panel.kind !== "verification" ||
        !panel.enabled ||
        panel.withdrawing ||
        panel.published?.revision !== row.rulesRevision ||
        panel.published.messageId !== row.publishedMessageId
    )
        fail(403, "Verification unavailable or rules changed")
    return policy.settings
}
/** Whether no try is left. A last one that was left without an end, such as by a reload, cannot be taken up again */
const outOfTries = (row: Doc<"verificationLinks">) =>
    row.status === "failed" || (row.status === "started" && row.attempts >= VERIFICATION_ATTEMPTS)
/** When a member without a try left can get the next link, counted from the start of the check */
const retryAt = (row: Doc<"verificationLinks">) =>
    (row.solveExpiresAt ?? row.createdAt + VERIFICATION_SOLVE_TTL) - VERIFICATION_SOLVE_TTL + VERIFICATION_RETRY_WAIT
const waitsOutTries = (row: Doc<"verificationLinks">, now: number) => outOfTries(row) && now < retryAt(row)
/**
 * Whether the member has to wait before the next link because of this one. A link that never reached their direct messages leaves them
 * with nothing to go on with
 */
const holdsNextLink = (row: Doc<"verificationLinks">, now: number) =>
    row.createdAt > now - VERIFICATION_ISSUE_COOLDOWN &&
    !outOfTries(row) &&
    // Failed before it was solved means that the link did not arrive, and after that, that the role did not
    !(row.deliveryOutcome === "failed" && row.solvedAt === undefined)
const deliveryDeadline = (row: Doc<"verificationLinks">) => (row.solveExpiresAt ?? 0) + 180000
async function view(ctx: Read, row: Doc<"verificationLinks">, turnstile = false): Promise<VerificationView> {
    const expired =
        (row.status === "issued" && Date.now() >= row.linkExpiresAt) ||
        (row.status === "started" && Date.now() >= (row.solveExpiresAt ?? 0)) ||
        ((row.status === "solved" || row.status === "redeemed") &&
            !row.deliveryOutcome &&
            Date.now() >= deliveryDeadline(row))
    return {
        challengeId: row._id,
        serverId: row.serverId,
        panelName: row.panelName,
        prefix: await serverPrefix(ctx, row.serverId),
        status: expired ? "expired" : outOfTries(row) ? "failed" : row.status,
        linkExpiresAt: row.linkExpiresAt,
        expiresAt: row.solveExpiresAt ?? row.linkExpiresAt,
        attemptsRemaining: Math.max(0, VERIFICATION_ATTEMPTS - row.attempts),
        ...(!expired && outOfTries(row) ? { retryAt: retryAt(row) } : {}),
        ...(turnstile && row.status === "issued" && !expired ? { turnstile: true as const } : {}),
        ...((expired || row.status === "expired") && row.solvedAt !== undefined ? { deliveryExpired: true } : {}),
        ...(row.deliveryOutcome ? { deliveryOutcome: row.deliveryOutcome } : {}),
    }
}
/** A view with what draws the field that waits. Only the actions see it, which put the picture in its place */
type Undrawn = { view: VerificationView; field?: { seed: string; draw: number } }
async function undrawn(ctx: Read, row: Doc<"verificationLinks">, turnstile = false): Promise<Undrawn> {
    const shown = await view(ctx, row, turnstile)
    return {
        view: shown,
        ...(shown.status === "started" && row.motionSeed && row.motionDraw !== undefined
            ? { field: { seed: row.motionSeed, draw: row.motionDraw } }
            : {}),
    }
}
/** The picture is drawn in an action, since a query or mutation has one second for all it does */
const drawn = ({ view, field }: Undrawn): VerificationView =>
    field ? { ...view, ...motionChallenge(field.seed, field.draw) } : view
const identityArgs = { userId: v.string(), sessionId: v.string() }
async function owned(ctx: Read, userId: string, sessionId: string, challengeId?: string, linkHash?: string) {
    const identity = ctx.db.normalizeId("dashboardSessions", sessionId),
        session = identity ? await ctx.db.get(identity) : null,
        now = Date.now()
    if (
        !session ||
        session.userId !== userId ||
        (session.idleAt ?? session.expiresAt) <= now ||
        session.lifetimeAt <= now
    )
        fail(401, "Sign in again")
    const row = challengeId
        ? await rowById(ctx, challengeId)
        : await ctx.db
              .query("verificationLinks")
              .withIndex("by_hash", (q) => q.eq("linkHash", linkHash!))
              .unique()
    // The website tells a member signed in as another account to switch accounts, which a new link would not fix
    if (row && row.userId !== userId) fail(403, "Verification request belongs to another account")
    if (!row || (row.sessionId !== undefined && row.sessionId !== sessionId))
        fail(403, "Verification request belongs to another session")
    return { row, turnstile: asksTurnstile(await current(ctx, row)) }
}
export const inspectPrivate = internalQuery({
    args: { ...identityArgs, linkHash: v.string() },
    handler: async (ctx, args): Promise<Undrawn> => {
        const { row, turnstile } = await owned(ctx, args.userId, args.sessionId, undefined, args.linkHash)
        return undrawn(ctx, row, turnstile)
    },
})
export const inspectChallenge = internalQuery({
    args: { ...identityArgs, challengeId: v.string() },
    handler: async (ctx, args): Promise<VerificationView> =>
        view(ctx, (await owned(ctx, args.userId, args.sessionId, args.challengeId)).row),
})
export const startPrivate = internalMutation({
    args: {
        ...identityArgs,
        linkHash: v.string(),
        turnstilePassed: v.boolean(),
        motionSeed: v.string(),
        motionDraw: v.number(),
    },
    handler: async (ctx, args): Promise<Undrawn> => {
        const { row, turnstile } = await owned(ctx, args.userId, args.sessionId, undefined, args.linkHash)
        if (row.status !== "issued") return undrawn(ctx, row)
        const now = Date.now()
        if (now >= row.linkExpiresAt) {
            await ctx.db.patch(row._id, { status: "expired" })
            return undrawn(ctx, { ...row, status: "expired" })
        }
        // The server may have turned Cloudflare on since the page was read
        if (turnstile && !args.turnstilePassed) fail(400, "Complete the Turnstile verification")
        await ctx.db.patch(row._id, {
            status: "started",
            sessionId: args.sessionId,
            startedAt: now,
            // The link arrived after all, and from here on this says whether the role did
            deliveryOutcome: undefined,
            solveExpiresAt: now + VERIFICATION_SOLVE_TTL,
            motionSeed: args.motionSeed,
            motionDraw: args.motionDraw,
        })
        return undrawn(ctx, (await ctx.db.get(row._id))!)
    },
})
async function rideOwner(ctx: MutationCtx, sessionToken: string, challengeId: string) {
    const session = await storedCookieSession(ctx, sessionToken),
        row = await rowById(ctx, challengeId),
        kept = await ctx.db
            .query("dashboardSessionSecrets")
            .withIndex("by_session", (q) => q.eq("sessionId", session._id))
            .unique()
    if (!kept || row.userId !== session.userId || row.sessionId !== session._id)
        fail(403, "Verification request belongs to another session")
    return { row, kept }
}
/**
 * One try of the visual check, from its beginning to its end. The page sends where the spark was and gets back the light and the motion up
 * to a moment ahead, so where the whirl goes next is unknown to it until the ride so far was checked. It is a mutation the website server
 * calls with the cookie session, without asking Fluxer, because it runs several times a second and only on a check that was just started
 */
export const ride = mutation({
    args: {
        sessionToken: v.string(),
        challengeId: v.string(),
        /** Begins a try, going on from this frame of the waiting field */
        from: v.optional(v.number()),
        /** Goes on with the ride a beginning answered with */
        ride: v.optional(v.number()),
        /** The first frame the page has not received */
        frames: v.optional(v.number()),
        path: v.optional(v.array(v.object({ x: v.number(), y: v.number(), t: v.number() }))),
    },
    handler: async (ctx, args): Promise<VerificationRide> => {
        const { row, kept } = await rideOwner(ctx, args.sessionToken, args.challengeId),
            now = Date.now(),
            { motionSeed: seed, motionDraw: draw } = row,
            found = kept.verificationRide?.challengeId === row._id ? kept.verificationRide : undefined
        if (row.status !== "started" || !seed || draw === undefined || now >= (row.solveExpiresAt ?? 0))
            return { light: 0, view: await view(ctx, row) }
        if (args.from !== undefined) {
            if (!Number.isInteger(args.from) || args.from < 0 || args.from >= MOTION_CAPTCHA_LOOP)
                fail(400, "Invalid ride")
            await current(ctx, row)
            // A beginning whose answer got lost is repeated as it was. Any other is the next try, so a link draws at most one way for each try
            if (found?.t === 0 && found.from === args.from && found.attempt === row.attempts)
                return {
                    ride: found.startedAt,
                    light: found.light,
                    motion: rideMotion(seed, found.attempt, found, 0),
                }
            if (row.attempts >= VERIFICATION_ATTEMPTS) return { light: 0, view: await view(ctx, row) }
            const attempt = row.attempts + 1,
                begun = beginRide(seed, draw, attempt, args.from, now)
            await ctx.db.patch(row._id, { attempts: attempt })
            await ctx.db.patch(kept._id, { verificationRide: { challengeId: row._id, attempt, ...begun } })
            return { ride: now, light: begun.light, motion: rideMotion(seed, attempt, begun, 0) }
        }
        const { path, frames = 0 } = args
        if (!isSparkPath(path) || !Number.isInteger(frames) || frames < 0) fail(400, "Invalid ride")
        // Checks of a ride that ended or was replaced change nothing
        if (!found || found.startedAt !== args.ride || found.attempt !== row.attempts)
            return { light: 0, view: await view(ctx, row) }
        const { challengeId, attempt, ...before } = found,
            repeated = path[path.length - 1]!.t <= before.t
        if (!repeated && !rideWorthChecking(before, path)) fail(400, "Invalid ride")
        const { ride: after, end, whirl } = rideOn(seed, attempt, before, path, now)
        if (!end) {
            if (!repeated) await ctx.db.patch(kept._id, { verificationRide: { challengeId, attempt, ...after } })
            return { light: Math.round(after.light * 100) / 100, motion: rideMotion(seed, attempt, after, frames) }
        }
        if (end === "won") await current(ctx, row)
        const status = end === "won" ? "solved" : attempt >= VERIFICATION_ATTEMPTS ? "failed" : "started"
        await ctx.db.patch(kept._id, { verificationRide: undefined })
        await ctx.db.patch(row._id, {
            status,
            ...(end === "won" ? { solvedAt: now } : {}),
            ...(status !== "started" ? clearedCaptcha : {}),
        })
        // A solved proof waits for the bot to grant the verification role
        if (end === "won") await ringWork(ctx)
        return {
            light: Math.round(after.light * 100) / 100,
            whirl: { x: Math.round(whirl.x), y: Math.round(whirl.y) },
            view: await view(ctx, (await ctx.db.get(row._id))!),
        }
    },
})
export const inspect = action({
    args: { sessionToken: v.string(), linkToken: v.string() },
    handler: async (ctx, args): Promise<VerificationView> => {
        const identity = await verifiedDashboardIdentity(ctx, args.sessionToken)
        return drawn(
            await ctx.runQuery(internal.verification.inspectPrivate, {
                ...identity,
                linkHash: await verificationHash(args.linkToken),
            }),
        )
    },
})
export const start = action({
    args: {
        sessionToken: v.string(),
        linkToken: v.string(),
        turnstileToken: v.optional(v.string()),
        version: v.optional(v.number()),
    },
    handler: async (ctx, args): Promise<VerificationView> => {
        const identity = await verifiedDashboardIdentity(ctx, args.sessionToken)
        const binding = { ...identity, linkHash: await verificationHash(args.linkToken) }
        const { view: existing }: Undrawn = await ctx.runQuery(internal.verification.inspectPrivate, binding)
        if (existing.status === "expired") return existing
        // A page from before the whirl gets a started check without a picture, which it answers with a request to reload. Nothing is
        // stored, so the link still works after that
        if (args.version !== MOTION_CAPTCHA_VERSION)
            return { ...existing, status: "started", expiresAt: Date.now() + VERIFICATION_SOLVE_TTL }
        // Decided here and not by the page: Cloudflare is asked exactly when the server's settings and the host's keys say so
        const turnstilePassed = existing.turnstile === true
        if (turnstilePassed) await verifyTurnstileToken(args.turnstileToken ?? "")
        const { motionSeed } = createMotionCaptcha(() => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32)
        return drawn(
            await ctx.runMutation(internal.verification.startPrivate, {
                ...binding,
                turnstilePassed,
                motionSeed,
                motionDraw: calmDraw(motionSeed),
            }),
        )
    },
})
/** Takes the finished path of a page from before the whirl, which reads an answer without a picture as a request to reload */
export const answer = action({
    args: { sessionToken: v.string(), challengeId: v.string(), path: v.any() },
    handler: async (ctx, args): Promise<VerificationView> =>
        ctx.runQuery(internal.verification.inspectChallenge, {
            ...(await verifiedDashboardIdentity(ctx, args.sessionToken)),
            challengeId: args.challengeId,
        }),
})

export const issue = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<VerificationIssueResult> => {
        const input = decode(VerificationIssueRequest, request)
        const now = Date.now(),
            { serverId } = input
        requireServer(serverId)
        fresh(input.createdAt, now)
        const member = memberContext(input.context),
            policy = await rolePolicy(ctx, serverId),
            panel = await rolePanel(ctx, serverId, input.panelName),
            published = panel.published
        if (published && published.revision !== input.revision) fail(409, "Role panel changed")
        await participationAvailability(ctx, serverId, member)
        if (
            member.isBot ||
            !policy.settings.verificationEnabled ||
            policy.defcon !== 3 ||
            panel.kind !== "verification" ||
            !panel.enabled ||
            panel.withdrawing ||
            published?.messageId !== input.messageId
        )
            fail(403, "Current verification reaction required")
        const previous = await ctx.db
            .query("verificationLinks")
            .withIndex("by_member", (q) => q.eq("serverId", serverId).eq("userId", member.userId))
            .order("desc")
            .take(32)
        if (previous.some((row) => waitsOutTries(row, now))) return { issued: false, outOfTries: true }
        if (
            previous.some(
                (row) =>
                    holdsNextLink(row, now) ||
                    (row.joinedAt === member.joinedAt &&
                        row.rulesRevision === published.revision &&
                        ((row.status === "started" && (row.solveExpiresAt ?? 0) > now && !outOfTries(row)) ||
                            ((row.status === "solved" || row.status === "redeemed") &&
                                row.deliveryOutcome === undefined))),
            )
        )
            return { issued: false }
        if (previous.length >= 32 || previous.filter((row) => row.createdAt > now - 3600000).length >= 5)
            fail(429, "Verification request limit reached. Contact server staff for assistance")
        // A cheap server-wide bound: at most 500 links per hour, read through the creation index
        if (
            (
                await ctx.db
                    .query("verificationLinks")
                    .withIndex("by_server", (q) => q.eq("serverId", serverId).gt("createdAt", now - 3600000))
                    .take(500)
            ).length >= 500
        )
            fail(
                429,
                "This server gave out as many verification links as it can in one hour. Try again later, or ask server staff",
                "REFUSED",
            )
        for (const row of previous)
            if (row.status === "issued" || row.status === "started")
                await ctx.db.patch(row._id, { status: "expired", ...clearedCaptcha })
        const linkHash = await verificationHash(input.linkToken),
            linkExpiresAt = now + VERIFICATION_LINK_TTL
        if (
            await ctx.db
                .query("verificationLinks")
                .withIndex("by_hash", (q) => q.eq("linkHash", linkHash))
                .unique()
        )
            fail(409, "Verification link collision")
        // The link's source ID names the link itself, which has an ID only once it is inserted
        const id = await ctx.db.insert("verificationLinks", {
            serverId,
            userId: member.userId,
            joinedAt: member.joinedAt,
            panelName: panel.name,
            rulesRevision: published.revision,
            publishedMessageId: published.messageId,
            linkHash,
            sourceId: "",
            createdAt: now,
            linkExpiresAt,
            expiresAt: now + 86400000,
            status: "issued",
            attempts: 0,
        })
        await ctx.db.patch(id, { sourceId: `verify_${id}` })
        await ctx.scheduler.runAt(now + 86400000, internal.verification.expire, { challengeId: id })
        return { issued: true, challengeId: id }
    },
})
export const ready = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<VerificationReadyResult> => {
        const { serverId } = decode(VerificationReadyRequest, request)
        const policy = await rolePolicy(ctx, serverId)
        if (!policy.settings.verificationEnabled || policy.defcon !== 3) return { requests: [] }
        // Redeemed proofs stay discoverable until the bot confirms the role or settles a departed member, so a restart between
        // role reservation and dispatch is retried within the same window
        const rows = [
            ...(await ctx.db
                .query("verificationLinks")
                .withIndex("by_ready", (q) =>
                    q.eq("serverId", serverId).eq("status", "solved").eq("deliveryOutcome", undefined),
                )
                .take(10)),
            ...(await ctx.db
                .query("verificationLinks")
                .withIndex("by_ready", (q) =>
                    q.eq("serverId", serverId).eq("status", "redeemed").eq("deliveryOutcome", undefined),
                )
                .take(10)),
        ]
            .sort((a, b) => a.createdAt - b.createdAt)
            .slice(0, 10)
        const requests: VerificationReady[] = []
        for (const row of rows) {
            const panel = await ctx.db
                .query("rolePanels")
                .withIndex("by_server_name", (q) => q.eq("serverId", serverId).eq("name", row.panelName))
                .unique()
            if (
                deliveryDeadline(row) <= Date.now() ||
                !panel?.enabled ||
                panel.withdrawing ||
                panel.published?.revision !== row.rulesRevision ||
                panel.published.messageId !== row.publishedMessageId
            ) {
                await ctx.db.patch(row._id, { status: "expired" })
                continue
            }
            requests.push({
                challengeId: row._id,
                userId: row.userId,
                joinedAt: row.joinedAt,
                panelName: row.panelName,
                revision: row.rulesRevision,
                messageId: row.publishedMessageId,
            })
        }
        return { requests }
    },
})
export const request = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<VerificationReady> => {
        const input = decode(VerificationRequestRequest, request),
            row = await rowById(ctx, input.challengeId)
        if (row.serverId !== input.serverId) fail(404, "Verification request not found")
        await current(ctx, row)
        return {
            challengeId: row._id,
            userId: row.userId,
            joinedAt: row.joinedAt,
            panelName: row.panelName,
            revision: row.rulesRevision,
            messageId: row.publishedMessageId,
        }
    },
})
export const review = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<VerificationReviewResult> => {
        const input = decode(VerificationReviewRequest, request),
            row = await rowById(ctx, input.challengeId),
            member = memberContext(input.context)
        const reviewer = await requireAdministrator(ctx, row.serverId, input.actor)
        if (
            row.serverId !== input.serverId ||
            row.userId !== member.userId ||
            row.joinedAt !== member.joinedAt ||
            member.isBot
        )
            fail(409, "Verification member or panel changed")
        await current(ctx, row)
        await participationAvailability(ctx, row.serverId, member)
        if (row.deliveryClaimedAt !== undefined || row.status === "redeemed" || row.status === "solved")
            fail(409, "Use existing role recovery for a claimed verification request")
        await ctx.db.patch(row._id, {
            status: "solved",
            solvedAt: Date.now(),
            solveExpiresAt: Date.now(),
            deliveryOutcome: undefined,
            reviewedBy: reviewer.userId,
            reviewedAt: Date.now(),
            ...clearedCaptcha,
        })
        await ringWork(ctx)
        return { reviewed: true }
    },
})
export const claim = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<VerificationClaimResult> => {
        const input = decode(VerificationClaimRequest, request),
            row = await rowById(ctx, input.challengeId),
            member = memberContext(input.context)
        if (row.serverId !== input.serverId || row.userId !== member.userId || row.joinedAt !== member.joinedAt)
            fail(409, "Verification member or panel changed")
        await current(ctx, row)
        await participationAvailability(ctx, row.serverId, member)
        if (
            (row.status !== "solved" && row.status !== "redeemed") ||
            row.deliveryOutcome !== undefined ||
            deliveryDeadline(row) <= Date.now()
        )
            return { claimed: false }
        await ctx.db.patch(row._id, { deliveryClaimedAt: Date.now() })
        return { claimed: true, sourceId: row.sourceId, createdAt: row.solvedAt! }
    },
})
export const delivery = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<VerificationDeliveryResult> => {
        // The bot records a confirmed role or a member who left, which ends discovery of this proof. A link that never reached the member's
        // direct messages is recorded as failed before anyone opened it. It stays valid, since Fluxer may have delivered it all the same
        const input = decode(VerificationDeliveryRequest, request),
            row = await rowById(ctx, input.challengeId)
        if (row.serverId !== input.serverId) fail(404, "Verification request not found")
        const unsent = row.status === "issued" && input.outcome === "failed"
        if (row.deliveryOutcome !== undefined || (row.status !== "solved" && row.status !== "redeemed" && !unsent))
            return { recorded: false }
        await ctx.db.patch(row._id, { deliveryOutcome: input.outcome })
        return { recorded: true }
    },
})
export const expire = internalMutation({
    args: { challengeId: v.id("verificationLinks") },
    handler: async (ctx, args) => {
        const row = await ctx.db.get(args.challengeId)
        if (row && row.expiresAt <= Date.now()) await ctx.db.delete(row._id)
    },
})
