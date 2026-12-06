import { cutText } from "@neonflux/contracts/common"
import { v } from "convex/values"
import type { Id } from "./_generated/dataModel.js"
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server.js"
import { internal } from "./_generated/api.js"
import { isServed } from "./serviceGuard.ts"
import { ringWork } from "./workSignal.ts"
import { twitchSource, twitchSubscription } from "./twitchStore.ts"
import {
    twitchConfig,
    twitchSignatureMatches,
    hubBackoff,
    TWITCH_CALLBACK_PATH,
    TWITCH_RETENTION_MS,
} from "./twitchDomain.ts"
import { twitchMode } from "./twitchValidators.ts"

// EventSub is shared by broadcaster, never polled for streams. The sweep only maintains subscriptions and retries failed requests
const BATCH = 100,
    TWITCH_REQUEST_TIMEOUT_MS = 12000,
    TWITCH_RATE_LIMIT_MIN_MS = 5000,
    TWITCH_RATE_LIMIT_MAX_MS = 6 * 3600000
const followed = async (ctx: MutationCtx, id: string) =>
    !!(await ctx.db
        .query("twitchSubscriptions")
        .withIndex("by_source", (q) => q.eq("twitchChannelId", id))
        .first())
export const leases = internalMutation({
    args: {},
    handler: async (ctx) => {
        const now = Date.now(),
            due = await ctx.db
                .query("twitchSources")
                .withIndex("by_due", (q) => q.gte("dueAt", 0).lte("dueAt", now))
                .take(25)
        for (const row of due) {
            const mode = (await followed(ctx, row.twitchChannelId)) ? row.mode : "unsubscribe"
            if (
                mode === "unsubscribe" &&
                !row.subscriptionId &&
                (!row.login || row.requestedAt === undefined || !/^\d+$/.test(row.twitchChannelId))
            ) {
                await ctx.db.delete(row._id)
                continue
            }
            if (row.verifiedAt !== undefined && mode === "subscribe") {
                await ctx.db.patch(row._id, { dueAt: undefined })
                continue
            }
            if (row.stopped && mode === "subscribe") {
                await ctx.db.patch(row._id, { dueAt: undefined })
                continue
            }
            await ctx.db.patch(row._id, { mode, failures: row.failures + 1, requestedAt: now, dueAt: now + 3600000 })
            await ctx.scheduler.runAfter(0, internal.twitchHub.request, { twitchChannelId: row.twitchChannelId, mode })
        }
        if (due.length === 25) await ctx.scheduler.runAfter(0, internal.twitchHub.leases, {})
    },
})
/** Randomness belongs in the action, and the source keeps its first secret through retries */
export const prepare = internalMutation({
    args: { twitchChannelId: v.string(), mode: twitchMode, secret: v.string() },
    handler: async (ctx, args) => {
        const row = await twitchSource(ctx, args.twitchChannelId)
        if (!row || row.mode !== args.mode || (row.stopped && args.mode === "subscribe")) return null
        if (!row.secret) await ctx.db.patch(row._id, { secret: args.secret })
        return { ...row, secret: row.secret ?? args.secret }
    },
})
type TwitchConfig = NonNullable<ReturnType<typeof twitchConfig>>
type CachedAppToken = { token: string; expiresAt: number }
// Tokens live only in memory inside a warm action isolate, never stored or logged
const appTokens = new Map<string, CachedAppToken>()
const appTokenRequests = new Map<string, Promise<string>>()
const tokenKey = (config: TwitchConfig) => `${config.clientId}\0${config.clientSecret}`
function raceSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) return Promise.reject(signal.reason)
    return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(signal.reason)
        signal.addEventListener("abort", onAbort, { once: true })
        promise.then(
            (value) => {
                signal.removeEventListener("abort", onAbort)
                resolve(value)
            },
            (error) => {
                signal.removeEventListener("abort", onAbort)
                reject(error)
            },
        )
    })
}
async function appToken(config: TwitchConfig, signal: AbortSignal): Promise<string> {
    const key = tokenKey(config),
        now = Date.now(),
        cached = appTokens.get(key)
    if (cached && cached.expiresAt > now) return cached.token
    if (cached) appTokens.delete(key)
    const inflight = appTokenRequests.get(key)
    if (inflight) return raceSignal(inflight, signal)
    const pending = (async () => {
        const response = await fetch("https://id.twitch.tv/oauth2/token", {
            method: "POST",
            signal,
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                client_id: config.clientId,
                client_secret: config.clientSecret,
                grant_type: "client_credentials",
            }).toString(),
        })
        if (!response.ok) throw new Error("Twitch credentials could not be accepted")
        const data = (await response.json()) as { access_token?: string; expires_in?: unknown }
        if (!data.access_token) throw new Error("Twitch credentials could not be accepted")
        if (typeof data.expires_in === "number" && Number.isFinite(data.expires_in) && data.expires_in > 120) {
            const margin = Math.min(300, Math.floor(data.expires_in / 4))
            appTokens.set(key, {
                token: data.access_token,
                expiresAt: Date.now() + (data.expires_in - margin) * 1000,
            })
        }
        return data.access_token
    })()
    appTokenRequests.set(key, pending)
    try {
        return await pending
    } finally {
        if (appTokenRequests.get(key) === pending) appTokenRequests.delete(key)
    }
}
function invalidateAppToken(config: TwitchConfig, token: string) {
    const key = tokenKey(config)
    if (appTokens.get(key)?.token === token) appTokens.delete(key)
}
async function helixClient(config: TwitchConfig, signal: AbortSignal) {
    let token = await appToken(config, signal)
    const send = (path: string, init: RequestInit | undefined, bearer: string) =>
        fetch(`https://api.twitch.tv/helix/${path}`, {
            ...init,
            headers: {
                "Client-Id": config.clientId,
                Authorization: `Bearer ${bearer}`,
                "Content-Type": "application/json",
                ...(init?.headers as Record<string, string> | undefined),
            },
            signal,
        })
    return async (path: string, init?: RequestInit) => {
        const response = await send(path, init, token)
        if (response.status !== 401) return response
        invalidateAppToken(config, token)
        token = await appToken(config, signal)
        return send(path, init, token)
    }
}
// Twitch disables a subscription whose callback keeps failing, and its revocation message can be lost in the same outage, so nothing
// here would ever learn of it. Every six hours a deployment with verified subscriptions reads Twitch's list of enabled ones, page by
// page, and subscribes again for any that is gone. A failed or unfinished read changes nothing and waits for the next check
const AUDIT_PAGES = 100
export const verifiedPage = internalQuery({
    args: { cursor: v.union(v.string(), v.null()) },
    handler: async (ctx, { cursor }) => {
        const page = await ctx.db
            .query("twitchSources")
            .withIndex("by_verified", (q) => q.eq("mode", "subscribe").gte("verifiedAt", 0))
            .paginate({ cursor, numItems: 200 })
        return {
            ...page,
            page: page.page.flatMap((row) =>
                row.subscriptionId
                    ? [{ twitchChannelId: row.twitchChannelId, subscriptionId: row.subscriptionId }]
                    : [],
            ),
        }
    },
})
async function markLost(
    ctx: MutationCtx,
    item: { twitchChannelId: string; subscriptionId: string },
    checkedAt: number,
    now: number,
) {
    const row = await twitchSource(ctx, item.twitchChannelId)
    // One verified after the list was read may be newer than that list, so only the same older subscription counts as gone
    if (
        !row ||
        row.mode !== "subscribe" ||
        row.subscriptionId !== item.subscriptionId ||
        row.verifiedAt === undefined ||
        row.verifiedAt >= checkedAt
    )
        return false
    await ctx.db.patch(row._id, {
        verifiedAt: undefined,
        lastError: "Twitch stopped this subscription. NeonFlux is subscribing again",
        failures: 0,
        dueAt: now,
    })
    return true
}
export const lost = internalMutation({
    args: { twitchChannelId: v.string(), subscriptionId: v.string(), checkedAt: v.number() },
    handler: async (ctx, args) => {
        if (await markLost(ctx, args, args.checkedAt, Date.now()))
            await ctx.scheduler.runAfter(0, internal.twitchHub.leases, {})
    },
})
export const lostBatch = internalMutation({
    args: {
        items: v.array(v.object({ twitchChannelId: v.string(), subscriptionId: v.string() })),
        checkedAt: v.number(),
    },
    handler: async (ctx, args) => {
        const now = Date.now()
        let changed = false
        for (const item of args.items) if (await markLost(ctx, item, args.checkedAt, now)) changed = true
        if (changed) await ctx.scheduler.runAfter(0, internal.twitchHub.leases, {})
    },
})
export const audit = internalAction({
    args: {},
    handler: async (ctx) => {
        const config = twitchConfig()
        if (!config) return
        const first = await ctx.runQuery(internal.twitchHub.verifiedPage, { cursor: null })
        if (!first.page.length && first.isDone) return
        const checkedAt = Date.now(),
            controller = new AbortController(),
            timer = setTimeout(() => controller.abort(), 30000),
            enabled = new Set<string>()
        try {
            const api = await helixClient(config, controller.signal),
                prefix = `${config.callbackOrigin}${TWITCH_CALLBACK_PATH}?channel=`
            let after: string | undefined,
                finished = false
            for (let pages = 0; pages < AUDIT_PAGES && !finished; pages++) {
                const response = await api(
                    `eventsub/subscriptions?status=enabled${after ? `&after=${encodeURIComponent(after)}` : ""}`,
                )
                if (!response.ok) return
                const list = (await response.json()) as {
                    data: RemoteSubscription[]
                    pagination?: { cursor?: string }
                }
                for (const item of list.data)
                    if (
                        item.type === "stream.online" &&
                        item.version === "1" &&
                        typeof item.transport?.callback === "string" &&
                        item.transport.callback.startsWith(prefix)
                    )
                        enabled.add(item.id)
                after = list.pagination?.cursor
                finished = !after
            }
            if (!finished) return
        } catch {
            return
        } finally {
            clearTimeout(timer)
        }
        let page = first
        for (;;) {
            const missing = page.page.filter((source) => !enabled.has(source.subscriptionId))
            if (missing.length) await ctx.runMutation(internal.twitchHub.lostBatch, { items: missing, checkedAt })
            if (page.isDone) return
            page = await ctx.runQuery(internal.twitchHub.verifiedPage, { cursor: page.continueCursor })
        }
    },
})
type RemoteSubscription = {
    id: string
    type: string
    version: string
    status: string
    condition?: { broadcaster_user_id?: string }
    transport?: { method?: string; callback?: string }
}
class TwitchRequestError extends Error {
    stopped: boolean
    retryAt: number | undefined
    constructor(message: string, options?: { stopped?: boolean; retryAt?: number }) {
        super(message)
        this.stopped = options?.stopped ?? false
        this.retryAt = options?.retryAt
    }
}
function twitchRetryAt(headers: Headers, now: number): number | undefined {
    const retry = headers.get("retry-after"),
        reset = Number(headers.get("ratelimit-reset") ?? NaN)
    const seconds = retry === null ? NaN : Number(retry)
    const times = [
        Number.isFinite(seconds) ? now + seconds * 1000 : retry === null ? NaN : Date.parse(retry),
        Number.isFinite(reset) ? reset * 1000 : NaN,
    ].filter((time) => Number.isFinite(time) && time > now)
    if (!times.length) return undefined
    const delay = Math.min(Math.max(Math.max(...times) - now, TWITCH_RATE_LIMIT_MIN_MS), TWITCH_RATE_LIMIT_MAX_MS)
    return now + delay
}
function twitchHttpError(response: Response, fallback: string, quota = false) {
    if (response.status === 429) {
        const retryAt = twitchRetryAt(response.headers, Date.now()),
            rateLimited =
                !quota ||
                response.headers.get("ratelimit-remaining")?.trim() === "0" ||
                response.headers.has("retry-after")
        return rateLimited
            ? new TwitchRequestError("Twitch rate limit reached", { ...(retryAt !== undefined ? { retryAt } : {}) })
            : new TwitchRequestError("Twitch subscription limit reached", { stopped: true })
    }
    return new TwitchRequestError(fallback)
}
export const request = internalAction({
    args: { twitchChannelId: v.string(), mode: twitchMode },
    handler: async (ctx, args) => {
        const config = twitchConfig()
        if (!config) return
        const random = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
            byte.toString(16).padStart(2, "0"),
        ).join("")
        const row = await ctx.runMutation(internal.twitchHub.prepare, { ...args, secret: random })
        if (!row) return
        const controller = new AbortController(),
            timer = setTimeout(() => controller.abort(), TWITCH_REQUEST_TIMEOUT_MS)
        let error: string | undefined,
            stopped = false,
            subscriptionId: string | undefined,
            retryAt: number | undefined
        try {
            const api = await helixClient(config, controller.signal)
            if (args.mode === "subscribe" && (!/^\d+$/.test(args.twitchChannelId) || !row.login)) {
                const response = await api(
                    `users?${/^\d+$/.test(args.twitchChannelId) ? "id" : "login"}=${encodeURIComponent(args.twitchChannelId.replace(/^pending:/, ""))}`,
                )
                if (!response.ok) throw twitchHttpError(response, "Twitch could not look up this login")
                const user = (
                    (await response.json()) as { data: { id: string; login: string; display_name: string }[] }
                ).data[0]
                if (!user) {
                    error = "This Twitch login does not exist. Remove it and add a current login"
                    stopped = true
                } else {
                    await ctx.runMutation(internal.twitchHub.resolved, {
                        pending: args.twitchChannelId,
                        id: user.id,
                        login: user.login,
                        title: user.display_name,
                    })
                    return
                }
            } else {
                const callback = `${config.callbackOrigin}${TWITCH_CALLBACK_PATH}?channel=${args.twitchChannelId}`
                const matchingRemoteIds = async () => {
                    const response = await api(`eventsub/subscriptions?user_id=${args.twitchChannelId}`)
                    if (!response.ok) throw twitchHttpError(response, "Twitch subscriptions could not be read")
                    const list = (await response.json()) as { data: RemoteSubscription[] }
                    return list.data
                        .filter(
                            (item) =>
                                item.type === "stream.online" &&
                                item.version === "1" &&
                                item.condition?.broadcaster_user_id === args.twitchChannelId &&
                                typeof item.transport?.callback === "string" &&
                                item.transport.callback === callback,
                        )
                        .map((item) => item.id)
                }
                const deleteRemote = async (id: string) => {
                    // An enabled subscription has no renewal. Reaching here means confirmation was lost, a revocation arrived, or the last follower left
                    const response = await api(`eventsub/subscriptions?id=${encodeURIComponent(id)}`, {
                        method: "DELETE",
                    })
                    if (!response.ok && response.status !== 404)
                        throw twitchHttpError(response, "Twitch could not remove the subscription")
                    await ctx.runMutation(internal.twitchHub.deleted, {
                        twitchChannelId: args.twitchChannelId,
                        subscriptionId: id,
                    })
                }
                if (row.subscriptionId) await deleteRemote(row.subscriptionId)
                else if (args.mode === "unsubscribe" || row.failures > 1) {
                    // Looking up this broadcaster's subscriptions recovers a create whose answer or challenge was lost
                    for (const id of await matchingRemoteIds()) await deleteRemote(id)
                }
                if (args.mode === "subscribe") {
                    const create = () =>
                        api("eventsub/subscriptions", {
                            method: "POST",
                            body: JSON.stringify({
                                type: "stream.online",
                                version: "1",
                                condition: { broadcaster_user_id: args.twitchChannelId },
                                transport: { method: "webhook", callback, secret: row.secret },
                            }),
                        })
                    let response = await create()
                    if (response.status === 409) {
                        const stale = await matchingRemoteIds()
                        if (stale.length) {
                            for (const id of stale) await deleteRemote(id)
                            response = await create()
                        }
                    }
                    if (!response.ok) throw twitchHttpError(response, "Twitch turned down the subscription", true)
                    subscriptionId = ((await response.json()) as { data: RemoteSubscription[] }).data[0]?.id
                    if (!subscriptionId) throw new Error("Twitch returned no subscription")
                }
            }
        } catch (cause) {
            if (cause instanceof TwitchRequestError && !controller.signal.aborted) {
                error = cause.message
                stopped = cause.stopped
                retryAt = cause.retryAt
            } else {
                error =
                    cause instanceof Error && !controller.signal.aborted ? cause.message : "Twitch could not be reached"
            }
        } finally {
            clearTimeout(timer)
        }
        await ctx.runMutation(internal.twitchHub.requested, {
            ...args,
            ...(subscriptionId ? { subscriptionId } : {}),
            ...(error ? { error } : {}),
            ...(retryAt !== undefined ? { retryAt } : {}),
            stopped,
        })
    },
})
async function clearLoginCollisions(ctx: MutationCtx, login: string, keepId?: Id<"twitchSources">) {
    const rows = await ctx.db
        .query("twitchSources")
        .withIndex("by_login", (q) => q.eq("login", login))
        .take(5)
    for (const other of rows) if (other._id !== keepId) await ctx.db.patch(other._id, { login: undefined })
}
/** Resolve a login once, then migrate bounded pages to the one numeric source shared by all servers */
export const resolved = internalMutation({
    args: { pending: v.string(), id: v.string(), login: v.string(), title: v.string() },
    handler: async (ctx, args) => {
        const pending = await twitchSource(ctx, args.pending)
        if (!pending || pending.mode !== "subscribe") return
        if (!/^\d{1,25}$/.test(args.id) || !/^[a-z0-9_]{1,25}$/.test(args.login)) throw new Error("Invalid Twitch user")
        const now = Date.now()
        if (args.pending === args.id) {
            await clearLoginCollisions(ctx, args.login, pending._id)
            await ctx.db.patch(pending._id, {
                login: args.login,
                title: cutText(args.title, 256),
                failures: 0,
                dueAt: now,
            })
            await ctx.scheduler.runAfter(0, internal.twitchHub.leases, {})
            return
        }
        const source = await twitchSource(ctx, args.id)
        await clearLoginCollisions(ctx, args.login, source?._id)
        if (!source)
            await ctx.db.insert("twitchSources", {
                twitchChannelId: args.id,
                login: args.login,
                title: cutText(args.title, 256),
                mode: "subscribe",
                failures: 0,
                dueAt: now,
                createdAt: now,
            })
        else
            await ctx.db.patch(source._id, {
                login: args.login,
                title: cutText(args.title, 256),
                ...(source.mode === "unsubscribe" || source.stopped
                    ? { mode: "subscribe" as const, dueAt: now, failures: 0, lastError: undefined, stopped: false }
                    : {}),
            })
        const page = await ctx.db
            .query("twitchSubscriptions")
            .withIndex("by_source", (q) => q.eq("twitchChannelId", args.pending))
            .take(BATCH)
        for (const row of page) {
            const exists = await twitchSubscription(ctx, row.serverId, args.id)
            if (!exists) await ctx.db.patch(row._id, { twitchChannelId: args.id })
            else {
                // A renamed streamer the server already follows: This add is the newer one, so its destination wins
                await ctx.db.patch(exists._id, {
                    channelId: row.channelId,
                    enabled: row.enabled,
                    problem: row.problem,
                    updatedAt: row.updatedAt,
                    updatedBy: row.updatedBy,
                })
                await ctx.db.delete(row._id)
            }
        }
        if (page.length === BATCH) await ctx.scheduler.runAfter(0, internal.twitchHub.resolved, args)
        else {
            await ctx.db.delete(pending._id)
            await ctx.scheduler.runAfter(0, internal.twitchHub.leases, {})
        }
    },
})
/** A replacement challenge may arrive before the create request returns */
export const deleted = internalMutation({
    args: { twitchChannelId: v.string(), subscriptionId: v.string() },
    handler: async (ctx, args) => {
        const row = await twitchSource(ctx, args.twitchChannelId)
        if (row?.subscriptionId === args.subscriptionId)
            await ctx.db.patch(row._id, { subscriptionId: undefined, verifiedAt: undefined })
    },
})
export const requested = internalMutation({
    args: {
        twitchChannelId: v.string(),
        mode: twitchMode,
        error: v.optional(v.string()),
        stopped: v.boolean(),
        subscriptionId: v.optional(v.string()),
        retryAt: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
        const row = await twitchSource(ctx, args.twitchChannelId)
        if (!row) return
        if (!args.error && args.mode === "unsubscribe") {
            if (row.mode === "unsubscribe") await ctx.db.delete(row._id)
            else {
                await ctx.db.patch(row._id, { subscriptionId: undefined, verifiedAt: undefined, dueAt: Date.now() })
                await ctx.scheduler.runAfter(0, internal.twitchHub.leases, {})
            }
            return
        }
        const subscriptionPatch = args.subscriptionId ? { subscriptionId: args.subscriptionId } : {}
        if (row.mode !== args.mode) {
            await ctx.db.patch(row._id, { ...subscriptionPatch, dueAt: Date.now() })
            await ctx.scheduler.runAfter(0, internal.twitchHub.leases, {})
            return
        }
        if (row.verifiedAt !== undefined && row.verifiedAt >= (row.requestedAt ?? 0)) {
            if (args.subscriptionId && !row.subscriptionId)
                await ctx.db.patch(row._id, { subscriptionId: args.subscriptionId })
            return
        }
        if (row.verifiedAt !== undefined && !args.error) {
            if (args.subscriptionId && row.subscriptionId !== args.subscriptionId)
                await ctx.db.patch(row._id, { subscriptionId: args.subscriptionId })
            return
        }
        const now = Date.now()
        const dueAt = args.stopped
            ? undefined
            : args.retryAt !== undefined && args.retryAt > now
              ? row.failures > 1
                  ? Math.max(args.retryAt, now + hubBackoff(row.failures))
                  : args.retryAt
              : now + (args.error ? hubBackoff(row.failures) : 3600000)
        await ctx.db.patch(row._id, { ...subscriptionPatch, lastError: args.error, stopped: args.stopped, dueAt })
        if (dueAt !== undefined) await ctx.scheduler.runAt(dueAt, internal.twitchHub.leases, {})
    },
})
const TWITCH_REVOCATION_MESSAGES: Record<string, string> = {
    notification_failures_exceeded: "Twitch stopped sending alerts after repeated delivery errors",
    webhook_callback_verification_failed: "Twitch could not verify the alert callback",
    beta_maintenance: "Twitch paused alerts for maintenance",
    user_removed: "Twitch removed or closed this channel",
    authorization_revoked: "Twitch revoked authorization for this alert",
    version_removed: "Twitch retired this alert subscription version",
    moderator_removed: "Twitch stopped alerts because moderator access was removed",
    chat_user_banned: "Twitch stopped alerts because the account was banned",
}

function twitchRevocationMessage(reason: string): string {
    return TWITCH_REVOCATION_MESSAGES[reason] ?? "Twitch stopped alerts for this channel"
}

/** A valid callback is recorded quickly. Metadata and fan-out run after the HTTP acknowledgement */
export const notify = internalMutation({
    args: {
        twitchChannelId: v.string(),
        signature: v.union(v.string(), v.null()),
        messageId: v.string(),
        timestamp: v.string(),
        messageType: v.string(),
        body: v.bytes(),
    },
    handler: async (ctx, args): Promise<{ status: number; challenge?: string }> => {
        const row = await twitchSource(ctx, args.twitchChannelId)
        if (!row?.secret) return { status: 404 }
        if (!(await twitchSignatureMatches(row.secret, args.signature, args.messageId, args.timestamp, args.body)))
            return { status: 403 }
        let payload: {
            subscription?: RemoteSubscription
            challenge?: string
            event?: {
                id: string
                type: string
                broadcaster_user_id: string
                broadcaster_user_login: string
                broadcaster_user_name: string
                started_at: string
            }
        }
        try {
            payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(args.body))
        } catch {
            return { status: 400 }
        }
        const subscription = payload?.subscription
        if (
            !subscription ||
            subscription.type !== "stream.online" ||
            subscription.version !== "1" ||
            subscription.condition?.broadcaster_user_id !== row.twitchChannelId ||
            typeof subscription.id !== "string"
        )
            return { status: 400 }
        if (row.mode !== "subscribe") return { status: 204 }
        if (row.subscriptionId && row.subscriptionId !== subscription.id) return { status: 204 }
        const now = Date.now()
        if (args.messageType === "webhook_callback_verification") {
            if (typeof payload.challenge !== "string" || !payload.challenge || payload.challenge.length > 4096)
                return { status: 400 }
            if (row.subscriptionId === subscription.id && row.verifiedAt !== undefined)
                return { status: 200, challenge: payload.challenge }
            await ctx.db.patch(row._id, {
                subscriptionId: subscription.id,
                verifiedAt: now,
                lastError: undefined,
                stopped: false,
                failures: 0,
                dueAt: undefined,
            })
            return { status: 200, challenge: payload.challenge }
        }
        if (args.messageType === "revocation") {
            // Message type is a header outside the HMAC, so an enabled notification cannot be relabelled as a revocation
            if (
                !subscription.status ||
                subscription.status === "enabled" ||
                subscription.status === "webhook_callback_verification_pending"
            )
                return { status: 400 }
            const reason = typeof subscription.status === "string" ? subscription.status.slice(0, 200) : "unknown",
                nextError = twitchRevocationMessage(reason)
            if (row.verifiedAt === undefined && row.lastError === nextError) return { status: 204 }
            const retrying = [
                "notification_failures_exceeded",
                "webhook_callback_verification_failed",
                "beta_maintenance",
            ].includes(reason)
            const dueAt = retrying ? now + hubBackoff(row.failures + 1) : undefined
            await ctx.db.patch(row._id, {
                lastError: nextError,
                verifiedAt: undefined,
                stopped: !retrying,
                dueAt,
            })
            if (dueAt !== undefined) await ctx.scheduler.runAt(dueAt, internal.twitchHub.leases, {})
            return { status: 204 }
        }
        const event = payload.event
        if (args.messageType !== "notification") return { status: 400 }
        if (!event || event.type !== "live") return { status: 204 }
        const publishedAt = Date.parse(event.started_at)
        if (
            !/^\d{1,30}$/.test(event.id) ||
            event.broadcaster_user_id !== row.twitchChannelId ||
            !/^[a-z0-9_]{1,25}$/.test(event.broadcaster_user_login) ||
            typeof event.broadcaster_user_name !== "string" ||
            !Number.isFinite(publishedAt) ||
            publishedAt > now + 60000
        )
            return { status: 400 }
        const seen = await ctx.db
            .query("twitchStreams")
            .withIndex("by_stream", (q) => q.eq("streamId", event.id))
            .unique()
        if (seen) return { status: 204 }
        await clearLoginCollisions(ctx, event.broadcaster_user_login, row._id)
        await ctx.db.patch(row._id, {
            lastNotificationAt: now,
            login: event.broadcaster_user_login,
            title: cutText(event.broadcaster_user_name, 256),
        })
        await ctx.db.insert("twitchStreams", {
            streamId: event.id,
            twitchChannelId: row.twitchChannelId,
            title: `${cutText(event.broadcaster_user_name, 256)} is live`,
            publishedAt,
            seenAt: now,
            expiresAt: now + TWITCH_RETENTION_MS,
        })
        await ctx.scheduler.runAfter(0, internal.twitchHub.enrich, {
            twitchChannelId: row.twitchChannelId,
            streamId: event.id,
        })
        return { status: 204 }
    },
})
function streamThumbnail(url: string | undefined, streamId: string) {
    if (!url?.startsWith("https://")) return undefined
    const sized = url.replace("{width}", "1280").replace("{height}", "720")
    const tagged = sized.includes("?") ? sized : `${sized}?stream=${encodeURIComponent(streamId)}`
    return tagged.length <= 2048 ? tagged : sized.slice(0, 2048)
}
/** One best-effort read, with two seconds for token and stream together, never retried */
export const enrich = internalAction({
    args: { twitchChannelId: v.string(), streamId: v.string() },
    handler: async (ctx, args) => {
        const config = twitchConfig()
        let details: { title?: string; game?: string; thumbnail?: string } = {}
        if (config) {
            const controller = new AbortController(),
                timer = setTimeout(() => controller.abort(), 2000)
            try {
                const api = await helixClient(config, controller.signal),
                    response = await api(`streams?user_id=${args.twitchChannelId}`)
                if (response.ok) {
                    const streams = (
                        (await response.json()) as {
                            data: {
                                id: string
                                type: string
                                title: string
                                game_name: string
                                thumbnail_url: string
                            }[]
                        }
                    ).data
                    const stream = streams.find((item) => item.id === args.streamId && item.type === "live")
                    if (stream) {
                        const thumbnail = streamThumbnail(stream.thumbnail_url, args.streamId)
                        details = {
                            ...(stream.title ? { title: cutText(stream.title, 1000) } : {}),
                            ...(stream.game_name ? { game: cutText(stream.game_name, 256) } : {}),
                            ...(thumbnail ? { thumbnail } : {}),
                        }
                    } else if (!streams.length) {
                        // EventSub can fire a few seconds before Helix indexes the live stream, so fall back to channel metadata
                        const channelResponse = await api(`channels?broadcaster_id=${args.twitchChannelId}`)
                        if (channelResponse.ok) {
                            const channel = (
                                (await channelResponse.json()) as {
                                    data: { title?: string; game_name?: string }[]
                                }
                            ).data[0]
                            if (channel)
                                details = {
                                    ...(channel.title ? { title: cutText(channel.title, 1000) } : {}),
                                    ...(channel.game_name ? { game: cutText(channel.game_name, 256) } : {}),
                                }
                        }
                    }
                }
            } catch {
                /* Metadata is optional, so a failed read still posts the alert */
            } finally {
                clearTimeout(timer)
            }
        }
        await ctx.runMutation(internal.twitchHub.fanOutPage, { streamId: args.streamId, afterServerId: "", ...details })
    },
})
export const fanOutPage = internalMutation({
    args: {
        streamId: v.string(),
        afterServerId: v.string(),
        title: v.optional(v.string()),
        game: v.optional(v.string()),
        thumbnail: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
        let stream = await ctx.db
            .query("twitchStreams")
            .withIndex("by_stream", (q) => q.eq("streamId", args.streamId))
            .unique()
        if (!stream) return
        const details = {
            ...(args.title ? { title: args.title } : {}),
            ...(args.game ? { game: args.game } : {}),
            ...(args.thumbnail ? { thumbnail: args.thumbnail } : {}),
        }
        if (Object.keys(details).length) {
            await ctx.db.patch(stream._id, details)
            stream = { ...stream, ...details }
        }
        const now = Date.now(),
            page = await ctx.db
                .query("twitchSubscriptions")
                .withIndex("by_source", (q) =>
                    q.eq("twitchChannelId", stream!.twitchChannelId).gt("serverId", args.afterServerId),
                )
                .take(BATCH)
        let created = 0
        for (const row of page) {
            if (
                !row.enabled ||
                row.createdAt > stream.publishedAt ||
                now - stream.publishedAt >= 86400000 ||
                !(await isServed(ctx, row.serverId)) ||
                (await ctx.db
                    .query("twitchDeliveries")
                    .withIndex("by_stream", (q) =>
                        q
                            .eq("serverId", row.serverId)
                            .eq("twitchChannelId", row.twitchChannelId)
                            .eq("streamId", args.streamId),
                    )
                    .unique())
            )
                continue
            await ctx.db.insert("twitchDeliveries", {
                serverId: row.serverId,
                twitchChannelId: row.twitchChannelId,
                streamId: args.streamId,
                title: stream.title,
                ...(stream.game ? { game: stream.game } : {}),
                ...(stream.thumbnail ? { thumbnail: stream.thumbnail } : {}),
                state: "queued",
                nextCheckAt: now,
                createdAt: now,
                expiresAt: now + TWITCH_RETENTION_MS,
            })
            created++
        }
        if (created) await ringWork(ctx)
        if (page.length === BATCH)
            await ctx.scheduler.runAfter(0, internal.twitchHub.fanOutPage, {
                streamId: args.streamId,
                afterServerId: page.at(-1)!.serverId,
            })
    },
})
