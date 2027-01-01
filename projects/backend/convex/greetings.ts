import { participationProtection } from "./roleClaims.ts"
import { v } from "convex/values"
import { changeConfiguration } from "./configurationChange.ts"
import {
    GreetingsDiscoverRequest,
    GreetingsManageRequest,
    GreetingsMemberRequest,
    GreetingsObserveRequest,
    GreetingsPendingRequest,
    GreetingsPolicyRequest,
    GreetingsQueryRequest,
    type GreetingsDiscoverResult,
    type GreetingsManageResult,
    type GreetingsMemberResult,
    type GreetingsObserveResult,
    type GreetingsPendingResult,
    type GreetingsPolicyResult,
    type GreetingsQueryResult,
    type GreetingsRoute,
    type GreetingsRouteSettings,
} from "@neonflux/contracts/greetings"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import { internalMutation } from "./_generated/server.js"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import { defconHoldsAutomation } from "./schedulesStore.ts"
import { internal } from "./_generated/api.js"
import { config as moderationConfig, readSettings as readModeration, requireAdministrator } from "./moderationStore.ts"
import { canonicalPublishingContent } from "./publishingDomain.ts"
import { applyPublishingConfiguration, currentTemplate } from "./publishing.ts"
import { bumpConfigurationRevision } from "./configurationRevision.ts"
import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import { canonicalJson, decode, fail, requireServer, fresh, integer, name, source } from "./validation.ts"
import {
    defaultGreetings,
    greetingMember,
    greetingPlaceholders,
    greetingRoutes,
    greetingTemplate,
    renderGreeting,
    GREETING_DAY,
    GREETING_BATCH,
    GREETING_HELD,
    GREETING_LONG_HELD,
    GREETING_VERIFY,
} from "./greetingsDomain.ts"
import { onboardingChecklist, withChecklist } from "./onboarding.ts"
import {
    currentGreeting,
    finishGreeting,
    greetingMemberRow,
    greetingState,
    publicGreetingDelivery,
    publicGreetingMember,
    readGreetingSettings,
    wakeGreetings,
} from "./greetingLifecycle.ts"
/** The rules panel members can accept now, or undefined while verification is off or no rules are posted */
async function openRules(ctx: MutationCtx | QueryCtx, serverId: string) {
    const config = await ctx.db
            .query("roleSettings")
            .withIndex("by_server", (q) => q.eq("serverId", serverId))
            .unique(),
        panel = await ctx.db
            .query("rolePanels")
            .withIndex("by_server_kind", (q) => q.eq("serverId", serverId).eq("kind", "verification"))
            .unique()
    return config?.config.verificationEnabled && panel?.enabled && !panel.withdrawing && panel.published
        ? { panel, published: panel.published }
        : undefined
}
async function nextGeneration(ctx: MutationCtx, serverId: string) {
    const row = await greetingState(ctx, serverId),
        next = integer(row.nextGeneration, 1, Number.MAX_SAFE_INTEGER - 1)
    await ctx.db.patch(row._id, { nextGeneration: next + 1 })
    return next
}
async function cancelEpoch(ctx: MutationCtx, member: Doc<"greetingMembers">) {
    for (const destination of greetingRoutes) {
        const row = await ctx.db
            .query("greetingDeliveries")
            .withIndex("by_epoch_route", (q) =>
                q
                    .eq("serverId", member.serverId)
                    .eq("userId", member.userId)
                    .eq("joinedAt", member.joinedAt)
                    .eq("route", destination),
            )
            .unique()
        if (row?.active && row.claimedAt === undefined) await finishGreeting(ctx, row, "cancelled", "membership", true)
    }
}
// A route follows its template by name, so an edit reaches the next greeting. A template that is gone or no longer valid
// for the route, such as one with a placeholder the route cannot fill, leaves the copy saved when the route was configured
export async function followedTemplate(
    ctx: MutationCtx | QueryCtx,
    serverId: string,
    destination: GreetingsRoute,
    config: { content: PublishingContent; templateName?: string; templateRevision?: number },
) {
    const row = config.templateName ? await currentTemplate(ctx, serverId, config.templateName) : null
    if (row)
        try {
            return { revision: row.revision, content: greetingTemplate(row.content, destination) }
        } catch {}
    return { revision: config.templateRevision, content: config.content }
}
async function admit(ctx: MutationCtx, member: Doc<"greetingMembers">, destination: GreetingsRoute) {
    const settings = await greetingState(ctx, member.serverId),
        config = settings.config.routes[destination],
        now = Date.now()
    if (
        !config.enabled ||
        !config.content ||
        !config.templateName ||
        !config.templateRevision ||
        (destination !== "goodbye" && Date.parse(member.joinedAt) < settings.activatedAt[destination])
    )
        return false
    const old = await ctx.db
        .query("greetingDeliveries")
        .withIndex("by_epoch_route", (q) =>
            q
                .eq("serverId", member.serverId)
                .eq("userId", member.userId)
                .eq("joinedAt", member.joinedAt)
                .eq("route", destination),
        )
        .unique()
    if (old) return false
    const deliveryNo = integer(settings.nextDeliveryNo, 1, Number.MAX_SAFE_INTEGER - 1)
    await ctx.db.patch(settings._id, { nextDeliveryNo: deliveryNo + 1 })
    const template = await followedTemplate(ctx, member.serverId, destination, {
        content: config.content,
        templateName: config.templateName,
        templateRevision: config.templateRevision,
    })
    let content = template.content,
        rendered = true
    try {
        content = renderGreeting(template.content, destination, member.serverId, member, config.channelId)
    } catch {
        rendered = false
    }
    // The newcomer checklist goes with the greeting of its route
    if (rendered)
        content = withChecklist(content, await onboardingChecklist(ctx, member.serverId, destination, config.timing))
    const waiting = destination !== "goodbye" && config.timing === "verified"
    await ctx.db.insert("greetingDeliveries", {
        serverId: member.serverId,
        deliveryNo,
        route: destination,
        routeRevision: config.revision,
        templateName: config.templateName,
        templateRevision: template.revision!,
        content,
        userId: member.userId,
        joinedAt: member.joinedAt,
        memberGeneration: member.generation,
        timing: config.timing,
        state: rendered ? (waiting ? "waiting" : "ready") : "failed",
        active: rendered,
        createdAt: now,
        pendingExpiresAt: now + (waiting ? GREETING_VERIFY : GREETING_DAY),
        nextCheckAt: now,
        ...(config.channelId ? { channelId: config.channelId } : {}),
        ...(waiting && rendered ? { reason: "verification" as const } : {}),
        ...(!rendered
            ? {
                  reason: "eligibility" as const,
                  noDispatch: true as const,
                  finishedAt: now,
                  expiresAt: now + settings.config.retentionDays * GREETING_DAY,
              }
            : {}),
    })
    return true
}
export const invalidate = internalMutation({
    args: { serverId: v.string(), route: v.union(v.literal("welcome"), v.literal("dm"), v.literal("goodbye")) },
    handler: async (ctx, args) => {
        requireServer(args.serverId)
        const config = (await greetingState(ctx, args.serverId)).config.routes[args.route]
        const rows = await ctx.db
            .query("greetingDeliveries")
            .withIndex("by_route_unclaimed", (q) =>
                q
                    .eq("serverId", args.serverId)
                    .eq("route", args.route)
                    .eq("active", true)
                    .eq("claimedAt", undefined)
                    .lt("routeRevision", config.revision),
            )
            .take(GREETING_BATCH)
        for (const row of rows) await finishGreeting(ctx, row, "cancelled", "configuration", true)
        if (rows.length === GREETING_BATCH) await ctx.scheduler.runAfter(0, internal.greetings.invalidate, args)
        return { cancelled: rows.length }
    },
})
export const manage = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<GreetingsManageResult> => {
        const input = decode(GreetingsManageRequest, request),
            now = Date.now(),
            identity = source(input, now),
            op = input.operation
        const who = await requireAdministrator(
            ctx,
            identity.serverId,
            input.actor,
            op.type === "clear" || (op.type === "module" && op.enabled === false),
        )
        // A redelivered command message is applied once
        const receipt = await ctx.db
            .query("greetingReceipts")
            .withIndex("by_source", (q) => q.eq("serverId", identity.serverId).eq("messageId", identity.messageId))
            .unique()
        if (receipt) return { duplicate: true, settings: (await greetingState(ctx, identity.serverId)).config }
        await ctx.db.insert("greetingReceipts", {
            serverId: identity.serverId,
            messageId: identity.messageId,
            expiresAt: now + GREETING_DAY,
        })
        return changeConfiguration(
            ctx,
            identity.serverId,
            "greetings",
            {
                kind: "chat",
                createdAt: identity.createdAt,
                actor: { userId: who.userId, source: "command" },
                operation: op,
            },
            () => applyGreetingConfiguration(ctx, identity.serverId, op, now),
        )
    },
})
export const member = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<GreetingsMemberResult> => {
        const { serverId, userId } = decode(GreetingsMemberRequest, request)
        const row = await greetingMemberRow(ctx, serverId, userId)
        return { member: row && row.expiresAt > Date.now() ? publicGreetingMember(row) : null }
    },
})
/** What the bot keeps in memory, so member events cost nothing while no greeting could come of them */
export const policy = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<GreetingsPolicyResult> => {
        const { serverId } = decode(GreetingsPolicyRequest, request),
            { welcome, dm, goodbye } = ((await readGreetingSettings(ctx, serverId))?.config ?? defaultGreetings())
                .routes
        return {
            welcome: welcome.enabled,
            dm: dm.enabled,
            goodbye: goodbye.enabled,
            verified: [welcome, dm].some((route) => route.enabled && route.timing === "verified"),
            rulesOpen: (await openRules(ctx, serverId)) !== undefined,
        }
    },
})
export const query = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<GreetingsQueryResult> => {
        const input = decode(GreetingsQueryRequest, request),
            serverId = input.serverId,
            op = input.operation
        const who = await requireAdministrator(ctx, serverId, input.actor, op.type !== "preview")
        if (op.type === "settings")
            return {
                type: "settings",
                settings: (await readGreetingSettings(ctx, serverId))?.config ?? defaultGreetings(),
            }
        if (op.type === "member") {
            const row = await greetingMemberRow(ctx, serverId, op.userId)
            return { type: "member", member: row && row.expiresAt > Date.now() ? publicGreetingMember(row) : null }
        }
        if (op.type === "delivery") {
            const row = await ctx.db
                .query("greetingDeliveries")
                .withIndex("by_number", (q) => q.eq("serverId", serverId).eq("deliveryNo", op.deliveryNo))
                .unique()
            if (!row) fail(404, "That delivery was not found. Check the delivery number", "REFUSED")
            return { type: "delivery", delivery: publicGreetingDelivery(row) }
        }
        if (op.type === "deliveries") {
            const before = op.beforeDeliveryNo ?? Number.MAX_SAFE_INTEGER
            const rows = await ctx.db
                .query("greetingDeliveries")
                .withIndex("by_number", (q) => q.eq("serverId", serverId).lt("deliveryNo", before))
                .order("desc")
                .take(11)
            return {
                type: "deliveries",
                deliveries: rows.slice(0, 10).map(publicGreetingDelivery),
                ...(rows.length > 10 ? { nextBeforeDeliveryNo: rows[9]!.deliveryNo } : {}),
            }
        }
        if (op.userId !== who.userId) fail(403, "Preview uses the invoking member")
        const destination = op.route,
            config = ((await readGreetingSettings(ctx, serverId))?.config ?? defaultGreetings()).routes[destination]
        if (!config.content)
            fail(404, "That greeting is not configured yet. Configure its template and channel first", "REFUSED")
        const template = await followedTemplate(ctx, serverId, destination, {
            content: config.content,
            ...(config.templateName ? { templateName: config.templateName } : {}),
        })
        const content = withChecklist(
            renderGreeting(
                template.content,
                destination,
                serverId,
                { userId: who.userId, userName: op.userName, serverName: op.serverName },
                op.channelId,
            ),
            await onboardingChecklist(ctx, serverId, destination, config.timing),
        )
        return { type: "preview", content, canonicalContent: canonicalPublishingContent(content) }
    },
})
export const observe = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<GreetingsObserveResult> => {
        const input = decode(GreetingsObserveRequest, request),
            serverId = input.serverId,
            op = input.operation
        const now = Date.now(),
            observedAt = integer(op.observedAt, now - 60000, now + 1000)
        if (op.type === "join") {
            const current = greetingMember(op.member),
                raw = op.eventJoinedAt
            fresh(Date.parse(raw), now)
            if (current.joinedAt !== raw || current.isBot) fail(403, "Greeting join is not eligible")
            const enabled = (await readGreetingSettings(ctx, serverId))?.config.routes
            if (!enabled || !Object.values(enabled).some((r) => r.enabled))
                return { recorded: false, member: null, admitted: 0 }
            const old = await greetingMemberRow(ctx, serverId, current.userId)
            if (old && (observedAt < old.observedAt || Date.parse(raw) < Date.parse(old.joinedAt)))
                fail(409, "Greeting observation is stale")
            if (old?.joinedAt === raw) return { recorded: false, member: publicGreetingMember(old), admitted: 0 }
            if (old) await cancelEpoch(ctx, old)
            const generation = await nextGeneration(ctx, serverId),
                value = {
                    serverId,
                    userId: current.userId,
                    userName: current.userName,
                    serverName: current.serverName,
                    joinedAt: raw,
                    generation,
                    present: true,
                    observedAt,
                    expiresAt: now + 365 * GREETING_DAY,
                }
            const id = old ? old._id : await ctx.db.insert("greetingMembers", value)
            if (old) await ctx.db.patch(id, value)
            const member = (await ctx.db.get(id))!
            let admitted = 0
            let protectedAdmission = false
            try {
                await participationProtection(ctx, serverId, current.userId, current.timeoutUntil)
            } catch {
                protectedAdmission = true
            }
            let suppressDm = false
            if (!protectedAdmission && enabled.dm.enabled) {
                const modSettings = moderationConfig(await readModeration(ctx, serverId))
                const burstWindowMs = Math.max(modSettings.joinWindowSeconds * 1000, 300000)
                const burstCase = await ctx.db
                    .query("moderationCases")
                    .withIndex("by_server_incident", (q) =>
                        q
                            .eq("serverId", serverId)
                            .eq("incident", "join-burst")
                            .gte("createdAt", now - burstWindowMs),
                    )
                    .first()
                suppressDm = burstCase !== null
            }
            if (!protectedAdmission)
                for (const destination of ["welcome", "dm"] as const) {
                    if (destination === "dm" && suppressDm) continue
                    if (await admit(ctx, member, destination)) admitted++
                }
            return { recorded: true, member: publicGreetingMember(member), admitted }
        }
        if (op.type === "present") {
            const current = greetingMember(op.member),
                old = await greetingMemberRow(ctx, serverId, current.userId)
            if (!old || old.expiresAt <= now) return { recorded: false, member: null, admitted: 0 }
            if (op.expectedGeneration !== old.generation || observedAt < old.observedAt)
                fail(409, "Greeting observation is stale")
            if (current.isBot || current.joinedAt !== old.joinedAt) {
                await cancelEpoch(ctx, old)
                await ctx.db.patch(old._id, {
                    present: false,
                    observedAt,
                    expiresAt: now + GREETING_DAY,
                    generation: await nextGeneration(ctx, serverId),
                })
            } else {
                const woken = await wakeGreetings(ctx, serverId, current.userId, current.joinedAt)
                // Most changes of a member have nothing to do with a greeting, so they are no news
                if (old.present && !woken && old.userName === current.userName && old.serverName === current.serverName)
                    return { recorded: false, member: publicGreetingMember(old), admitted: 0 }
                if (!old.present) await cancelEpoch(ctx, old)
                await ctx.db.patch(old._id, {
                    present: true,
                    observedAt,
                    userName: current.userName,
                    serverName: current.serverName,
                    ...(!old.present ? { generation: await nextGeneration(ctx, serverId) } : {}),
                })
            }
            return { recorded: true, member: publicGreetingMember((await ctx.db.get(old._id))!), admitted: 0 }
        }
        if (op.type === "absent") {
            const old = await greetingMemberRow(ctx, serverId, op.userId)
            if (!old || old.expiresAt <= now) return { recorded: false, member: null, admitted: 0 }
            if (op.expectedGeneration !== old.generation || op.joinedAt !== old.joinedAt || observedAt < old.observedAt)
                fail(409, "Greeting observation is stale")
            if (!old.present) return { recorded: false, member: publicGreetingMember(old), admitted: 0 }
            await cancelEpoch(ctx, old)
            await ctx.db.patch(old._id, {
                present: false,
                generation: await nextGeneration(ctx, serverId),
                observedAt,
                expiresAt: now + GREETING_DAY,
            })
            const member = (await ctx.db.get(old._id))!
            let permitted = true
            try {
                await participationProtection(ctx, serverId, member.userId, null)
            } catch {
                permitted = false
            }
            const admitted = permitted && (await admit(ctx, member, "goodbye"))
            return { recorded: true, member: publicGreetingMember(member), admitted: admitted ? 1 : 0 }
        }
        const userId = op.userId,
            old = await greetingMemberRow(ctx, serverId, userId)
        if (old && old.expiresAt > now) return { recorded: false, member: publicGreetingMember(old), admitted: 0 }
        // A member who joined before greetings recorded them has no join epoch, so the departure time keys the goodbye
        const value = {
            serverId,
            userId,
            userName: op.userName,
            serverName: op.serverName,
            joinedAt: new Date(observedAt).toISOString(),
            generation: await nextGeneration(ctx, serverId),
            present: false,
            observedAt,
            expiresAt: now + GREETING_DAY,
        }
        if (old) await ctx.db.patch(old._id, value)
        const id = old ? old._id : await ctx.db.insert("greetingMembers", value),
            member = (await ctx.db.get(id))!
        let permitted = true
        try {
            await participationProtection(ctx, serverId, userId, null)
        } catch {
            permitted = false
        }
        const admitted = permitted && (await admit(ctx, member, "goodbye"))
        return { recorded: true, member: publicGreetingMember(member), admitted: admitted ? 1 : 0 }
    },
})
export const pending = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<GreetingsPendingResult> => {
        const input = decode(GreetingsPendingRequest, request),
            { serverId, userId } = input
        const now = Date.now(),
            scanAt = input.scanAt === undefined ? now : integer(input.scanAt, now - GREETING_DAY, now + 1000)
        const base =
            userId === undefined
                ? ctx.db
                      .query("greetingDeliveries")
                      .withIndex("by_ready", (q) =>
                          q.eq("serverId", serverId).eq("state", "ready").lte("nextCheckAt", scanAt),
                      )
                : ctx.db
                      .query("greetingDeliveries")
                      .withIndex("by_member_state", (q) =>
                          q
                              .eq("serverId", serverId)
                              .eq("userId", userId)
                              .eq("state", "ready")
                              .lte("nextCheckAt", scanAt),
                      )
        // While DEFCON is below 3 every reservation would be refused, so no candidate is handed out and the bot reads nothing from
        // Fluxer for it. Any greeting that waits sets the next check ten minutes ahead, since only DEFCON can change the answer.
        // Their 24 hours end as ever, through retention
        const held = await defconHoldsAutomation(ctx, serverId)
        const page = held
                ? { page: [], isDone: true as const, continueCursor: "" }
                : await base.paginate({ numItems: 10, cursor: input.cursor ?? null }),
            settings = await readGreetingSettings(ctx, serverId)
        const after = held ? 0 : now
        const next =
            userId === undefined
                ? await ctx.db
                      .query("greetingDeliveries")
                      .withIndex("by_ready", (q) =>
                          q.eq("serverId", serverId).eq("state", "ready").gt("nextCheckAt", after),
                      )
                      .first()
                : await ctx.db
                      .query("greetingDeliveries")
                      .withIndex("by_member_state", (q) =>
                          q.eq("serverId", serverId).eq("userId", userId).eq("state", "ready").gt("nextCheckAt", after),
                      )
                      .first()
        const waiting =
            userId === undefined
                ? await ctx.db
                      .query("greetingDeliveries")
                      .withIndex("by_ready", (q) => q.eq("serverId", serverId).eq("state", "waiting"))
                      .first()
                : await ctx.db
                      .query("greetingDeliveries")
                      .withIndex("by_member_state", (q) =>
                          q.eq("serverId", serverId).eq("userId", userId).eq("state", "waiting"),
                      )
                      .first()
        const nextDue = held
            ? next || waiting
                ? now + GREETING_HELD
                : Infinity
            : Math.min(next?.nextCheckAt ?? Infinity, waiting?.nextCheckAt ?? Infinity)
        return {
            scanAt,
            candidates: page.page.map((row) => ({
                deliveryId: row._id,
                route: row.route,
                routeRevision: row.routeRevision,
                userId: row.userId,
                joinedAt: row.joinedAt,
                memberGeneration: row.memberGeneration,
                hasEmbed: Boolean(row.content.embed),
                ...(row.channelId ? { channelId: row.channelId } : {}),
            })),
            nextClaimAt: settings?.nextClaimAt ?? 0,
            ...(Number.isFinite(nextDue) ? { nextCheckAt: nextDue } : {}),
            ...(!page.isDone ? { nextCursor: page.continueCursor } : {}),
        }
    },
})

export const discover = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<GreetingsDiscoverResult> => {
        const input = decode(GreetingsDiscoverRequest, request),
            { serverId, userId } = input
        const now = Date.now(),
            scanAt = input.scanAt === undefined ? now : integer(input.scanAt, now - GREETING_DAY, now + 1000)
        const scan =
            userId === undefined
                ? ctx.db
                      .query("greetingDeliveries")
                      .withIndex("by_ready", (q) =>
                          q.eq("serverId", serverId).eq("state", "waiting").lte("nextCheckAt", scanAt),
                      )
                : ctx.db
                      .query("greetingDeliveries")
                      .withIndex("by_member_state", (q) =>
                          q
                              .eq("serverId", serverId)
                              .eq("userId", userId)
                              .eq("state", "waiting")
                              .lte("nextCheckAt", scanAt),
                      )
        const page = await scan.paginate({ numItems: 10, cursor: input.cursor ?? null })
        // A verified greeting cannot become ready while rules verification is off, so it is checked less often until it is on
        const open = await openRules(ctx, serverId)
        let queued = 0
        for (const row of page.page) {
            if (!(await currentGreeting(ctx, row)).valid) continue
            const ack =
                    open &&
                    (await ctx.db
                        .query("roleAcknowledgments")
                        .withIndex("by_server_member", (q) =>
                            q.eq("serverId", serverId).eq("userId", row.userId).eq("joinedAt", row.joinedAt),
                        )
                        .unique()),
                roleId = open?.published.mappings[0]?.roleId
            const accepted =
                open &&
                ack &&
                roleId &&
                ack.panelName === open.panel.name &&
                ack.rulesRevision === open.published.revision
            // Accepting the rules makes the greeting ready at once, so until then nothing new comes of asking every minute
            await ctx.db.patch(row._id, {
                nextCheckAt:
                    now + (accepted ? 60000 : now - row.createdAt < GREETING_DAY ? GREETING_HELD : GREETING_LONG_HELD),
            })
            if (!accepted) continue
            const owner = await ctx.db
                .query("roleOwnership")
                .withIndex("by_server_member_role", (q) =>
                    q
                        .eq("serverId", serverId)
                        .eq("userId", row.userId)
                        .eq("joinedAt", row.joinedAt)
                        .eq("roleId", roleId),
                )
                .unique()
            if (!owner || owner.status !== "idle") continue
            const refs = await ctx.db
                .query("roleReferences")
                .withIndex("by_owner", (q) => q.eq("ownershipId", owner._id))
                .take(101)
            if (
                refs.length > 100 ||
                !refs.some((r) => r.desired && r.consumerKey === `panel:${open.panel.name}:${open.published.revision}`)
            )
                continue
            // This only schedules a candidate, fresh native access is still required at reservation and dispatch
            await ctx.db.patch(row._id, { state: "ready", nextCheckAt: now })
            queued++
        }
        return {
            scanAt,
            examined: page.page.length,
            queued,
            ...(!page.isDone ? { nextCursor: page.continueCursor } : {}),
        }
    },
})

/** The name of the template that holds the text a route was given in one step */
const OWN_TEMPLATE: Record<GreetingsRoute, string> = { welcome: "welcome", dm: "welcome-dm", goodbye: "goodbye" }
/** How many names are tried for that template before the change is refused */
const OWN_TEMPLATE_TRIES = 20
/**
 * Saves a route's text as a template of its own. The template the route follows is changed only when it has the route's own name, holds
 * nothing but text and no other greeting follows it. Any other template stays as it is, and the text gets a free name
 */
async function saveGreetingText(
    ctx: MutationCtx,
    serverId: string,
    destination: GreetingsRoute,
    routes: Record<GreetingsRoute, GreetingsRouteSettings>,
    text: string,
    now: number,
) {
    const unknown = [...text.matchAll(/\{([^{}]+)\}/g)].find((m) => !greetingPlaceholders(destination).includes(m[1]!))
    if (unknown)
        fail(
            400,
            `This greeting cannot fill in ${unknown[0].slice(0, 40)}. Use ${greetingPlaceholders(destination)
                .map((key) => `{${key}}`)
                .join(", ")}`,
            "REFUSED",
        )
    const own = OWN_TEMPLATE[destination],
        followed = routes[destination].templateName,
        shared = greetingRoutes.some((route) => route !== destination && routes[route].templateName === followed)
    const current =
        followed && !shared && new RegExp(`^${own}(?:-\\d+)?$`).test(followed)
            ? await currentTemplate(ctx, serverId, followed)
            : null
    const base = { kind: "template" as const, content: { content: text } }
    let saved
    if (current && !current.content.embed)
        saved = await applyPublishingConfiguration(
            ctx,
            serverId,
            { ...base, type: "draft-set", name: current.name, expectedRevision: current.revision },
            now,
        )
    else {
        let free: string | undefined
        for (let at = 1; at <= OWN_TEMPLATE_TRIES && !free; at++) {
            const candidate = at === 1 ? own : `${own}-${at}`
            if (!(await currentTemplate(ctx, serverId, candidate))) free = candidate
        }
        if (!free)
            fail(
                409,
                `Templates ${own} to ${own}-${OWN_TEMPLATE_TRIES} all exist. Delete one with !publish template delete, then try again`,
                "REFUSED",
            )
        saved = await applyPublishingConfiguration(ctx, serverId, { ...base, type: "draft-create", name: free }, now)
    }
    if (saved.duplicate || saved.type !== "draft") fail(503, "Greeting template unavailable")
    await bumpConfigurationRevision(ctx, serverId, "publishing")
    return saved.draft
}

// Dashboard jobs carry the same operation as chat
export async function applyGreetingConfiguration(
    ctx: MutationCtx,
    serverId: string,
    value: unknown,
    now: number,
): Promise<GreetingsManageResult> {
    const op = decode(GreetingsManageRequest.fields.operation, value),
        state = await greetingState(ctx, serverId)
    const config = structuredClone(state.config),
        activatedAt = { ...state.activatedAt }
    if (op.type === "settings") {
        if (op.claimsPerMinute !== undefined) config.claimsPerMinute = op.claimsPerMinute
        if (op.retentionDays !== undefined) config.retentionDays = op.retentionDays
    } else {
        const destination = op.route,
            current = config.routes[destination],
            revision = integer(current.revision, 1, Number.MAX_SAFE_INTEGER - 1) + 1
        if (op.type === "clear") {
            config.routes[destination] = { revision, enabled: false, timing: "join" }
            activatedAt[destination] = 0
        } else if (op.type === "module") {
            const enabled = op.enabled
            if (enabled && (!current.content || (destination !== "dm" && !current.channelId)))
                fail(409, "That greeting is not configured yet. Configure its template and channel first", "REFUSED")
            config.routes[destination] = { ...current, enabled, revision }
            if (enabled) activatedAt[destination] = now
        } else if (op.type === "mentions") {
            // Greetings that wait keep their text, so they stay, and whom they notify is read as they go out
            const { mentions: _mentions, ...route } = current
            config.routes[destination] = { ...route, ...(op.enabled ? { mentions: true as const } : {}) }
        } else if (op.type === "set") {
            const template = await saveGreetingText(ctx, serverId, destination, config.routes, op.text, now)
            config.routes[destination] = {
                revision,
                enabled: true,
                timing: destination === "goodbye" ? "join" : (op.timing ?? current.timing),
                templateName: template.name,
                templateRevision: template.revision,
                content: greetingTemplate(template.content, destination),
                ...(op.channelId !== undefined ? { channelId: op.channelId } : {}),
                ...(current.mentions ? { mentions: true as const } : {}),
            }
            activatedAt[destination] = now
        } else {
            // A route that keeps its saved template version keeps its saved content, even after the template changed
            const kept =
                current.content &&
                current.templateName === name(op.templateName) &&
                current.templateRevision === op.expectedTemplateRevision
                    ? { name: current.templateName, revision: current.templateRevision, content: current.content }
                    : undefined
            const template =
                kept ??
                (await ctx.db
                    .query("publishingDrafts")
                    .withIndex("by_server_kind_name", (q) =>
                        q.eq("serverId", serverId).eq("kind", "template").eq("name", name(op.templateName)),
                    )
                    .unique())
            if (!template) fail(404, "That template was not found. Check the saved template name", "REFUSED")
            if (template.revision !== op.expectedTemplateRevision) fail(409, "Greeting template changed")
            config.routes[destination] = {
                revision,
                enabled: current.enabled,
                timing: op.timing ?? "join",
                templateName: template.name,
                templateRevision: template.revision,
                content: kept ? kept.content : greetingTemplate(template.content, destination),
                ...(op.channelId !== undefined ? { channelId: op.channelId } : {}),
                ...(current.mentions ? { mentions: true as const } : {}),
            }
            activatedAt[destination] = now
        }
        if (op.type !== "mentions")
            await ctx.scheduler.runAfter(0, internal.greetings.invalidate, { serverId, route: destination })
    }
    await ctx.db.patch(state._id, { config, activatedAt })
    return { duplicate: false, settings: config }
}

/**
 * Replaces the settings and the three routes, as a backup restore does. A route that changes gets the next revision, restarts its activation
 * clock when it holds a template, and cancels the deliveries still queued under the old revision, like configuring or clearing it does
 */
export async function replaceGreetingConfiguration(
    ctx: MutationCtx,
    serverId: string,
    next: {
        claimsPerMinute: number
        retentionDays: number
        routes: Record<GreetingsRoute, Omit<GreetingsRouteSettings, "revision">>
    },
    now: number,
) {
    const state = await greetingState(ctx, serverId),
        config = structuredClone(state.config),
        activatedAt = { ...state.activatedAt }
    config.claimsPerMinute = next.claimsPerMinute
    config.retentionDays = next.retentionDays
    for (const route of ["welcome", "dm", "goodbye"] as const) {
        const { revision, ...old } = config.routes[route]
        if (canonicalJson(old) === canonicalJson(next.routes[route])) continue
        config.routes[route] = {
            ...next.routes[route],
            revision: integer(revision, 1, Number.MAX_SAFE_INTEGER - 1) + 1,
        }
        activatedAt[route] = next.routes[route].content === undefined ? 0 : now
        await ctx.scheduler.runAfter(0, internal.greetings.invalidate, { serverId, route })
    }
    await ctx.db.patch(state._id, { config, activatedAt })
}
