import type {
    DashboardConfigurationExecuteInput,
    DashboardConfigurationFamily,
    DashboardConfigurationNativeTarget,
} from "@neonflux/contracts/dashboard"
import type { PublishingKind } from "@neonflux/contracts/publishing-base"
import { SidebarDashboardContext } from "@neonflux/contracts/sidebar"
import { VoiceDashboardContext } from "@neonflux/contracts/voice"
import type { QueryCtx, MutationCtx } from "./_generated/server.js"
import { configurationOperation, configurationCritical } from "./configurationDomain.ts"
import { decode, object, fail, requireId } from "./validation.ts"
import { alertInviteList } from "./alertsDomain.ts"
import { antiNukeRestoreContext } from "./antiNukeDomain.ts"
import { lockdownPlanContext } from "./lockdownDomain.ts"
import { jailSetupContext } from "./jailDomain.ts"
import { rightsOperation } from "./rightsDomain.ts"
import { rightsOwnerOnly } from "@neonflux/contracts/rights"
import { validateEventCalendar } from "./eventsDomain.ts"
import { resolveCivilInstant } from "./civilDomain.ts"
import { cleanupContext } from "./cleanupDomain.ts"
import { readLinkPreviewSettings } from "./linkPreviews.ts"
import { cleanupAuthority } from "./cleanupStore.ts"
import { ticketContext } from "./ticketDomain.ts"
import { validateScheduleCalendar } from "./schedulesDomain.ts"
import { actor, administrator, authorize } from "./moderationDomain.ts"
import { config as moderationConfig, readSettings } from "./moderationStore.ts"
import { composerContext } from "./publishingContext.ts"
import { currentTemplate } from "./publishing.ts"
import { followedTemplate } from "./greetings.ts"
import { followedMilestoneTemplate } from "./milestonesStore.ts"

type Read = QueryCtx | MutationCtx
const sameIds = (ids: unknown, saved: readonly string[] = []) =>
    Array.isArray(ids) && new Set(ids).size === new Set(saved).size && saved.every((id) => ids.includes(id))
export async function configurationNativeTarget(
    ctx: Read,
    serverId: string,
    family: DashboardConfigurationFamily,
    value: unknown,
): Promise<DashboardConfigurationNativeTarget> {
    const raw = object(configurationOperation(family, value)),
        op = family === "responses" ? object(raw.operation) : raw,
        target: { -readonly [K in keyof DashboardConfigurationNativeTarget]: DashboardConfigurationNativeTarget[K] } =
            {}
    const channels = new Set<string>(),
        roles = new Set<string>(),
        add = (value: unknown, set: Set<string>) => {
            if (Array.isArray(value)) value.forEach((id) => set.add(requireId(id)))
        }
    const patch = op.patch === undefined ? {} : object(op.patch)
    // Who counts as staff is the owner's or an Administrator's choice, as in chat, so a manager cannot make their own role staff.
    // A form saves its role lists whole, so only a list that differs from the saved one counts
    let staffChange = false
    if (family === "moderation" && patch.staffRoleIds !== undefined) {
        const saved = (await readSettings(ctx, serverId))?.config.staffRoleIds
        staffChange = Object.entries(object(patch.staffRoleIds)).some(
            ([scope, ids]) => !sameIds(ids, saved?.[scope as keyof typeof saved]),
        )
    }
    if (family === "responses") {
        const def = op.definition ? object(op.definition) : op
        add(def.channelIds, channels)
        add(def.roleIds, roles)
    }
    if (family === "moderation") {
        // Only added honeypots are checked, so a stored channel that was deleted since does not block the change
        if (Array.isArray(patch.honeypotChannelIds)) {
            const stored = new Set((await readSettings(ctx, serverId))?.config.honeypotChannelIds)
            add(
                patch.honeypotChannelIds.filter((id) => !stored.has(id)),
                channels,
            )
        }
        if (patch.logChannelId) channels.add(requireId(patch.logChannelId))
        if (patch.reportChannelId) channels.add(requireId(patch.reportChannelId))
        if (patch.staffRoleIds) Object.values(object(patch.staffRoleIds)).forEach((list) => add(list, roles))
        add(patch.probationExemptRoleIds, roles)
        const rule = op.rule ? object(op.rule) : patch
        add(rule.channelIds, channels)
        add(rule.exemptChannelIds, channels)
        add(rule.exemptRoleIds, roles)
        if (typeof op.roleId === "string") roles.add(requireId(op.roleId))
    }
    if (family === "rolepicker") {
        add(op.roleIds, roles)
        add(op.allowRoleIds, roles)
        add(op.blockRoleIds, roles)
    }
    // Clearing a deleted role's defaults needs no proof that the role exists. Member grants need Manage roles, and
    // add/set check the member and role fresh while remove still works after a role is deleted
    if (family === "temproles") {
        if (op.type === "role") {
            if (op.defaultSeconds !== null || op.maxSeconds !== null) roles.add(requireId(op.roleId))
        } else {
            target.requiresManageRoles = true
            if (op.type === "add" || op.type === "set") {
                target.userId = requireId(op.userId)
                roles.add(requireId(op.roleId))
            }
        }
    }
    if (family === "publishing") {
        if (op.type === "edit") {
            const postRow = await ctx.db
                .query("publishingPosts")
                .withIndex("by_server_post", (q) => q.eq("serverId", serverId).eq("postNo", Number(op.postNo)))
                .unique()
            const draftRow = await ctx.db
                .query("publishingDrafts")
                .withIndex("by_server_kind_name", (q) =>
                    q
                        .eq("serverId", serverId)
                        .eq("kind", op.kind as "draft" | "template")
                        .eq("name", String(op.name).trim().toLowerCase()),
                )
                .unique()
            if (postRow) {
                target.channelId = postRow.channelId
                target.hasEmbed = !draftRow || draftRow.content.embed !== undefined
            }
            target.requiresOwnerAdmin = true
        } else if (op.type === "resolve") {
            target.requiresOwnerAdmin = true
            if (op.outcome === "sent") {
                const postRow = await ctx.db
                    .query("publishingPosts")
                    .withIndex("by_server_post", (q) => q.eq("serverId", serverId).eq("postNo", Number(op.postNo)))
                    .unique()
                const attempt = postRow?.attemptId ? await ctx.db.get(postRow.attemptId) : null
                const messageId =
                    typeof op.messageId === "string"
                        ? requireId(op.messageId)
                        : (attempt?.messageId ?? postRow?.messageId)
                if (postRow && messageId)
                    target.publishingPost = { channelId: postRow.channelId, messageId, botId: postRow.botId }
            }
        }
    }
    if (family === "leveling") {
        add(patch.onlyChannelIds, channels)
        add(patch.excludedChannelIds, channels)
        add(patch.excludedRoleIds, roles)
        // A fixed level-up channel is checked like the other channels, so it must be in this server
        if (patch.levelUp && typeof object(patch.levelUp).channelId === "string")
            channels.add(requireId(object(patch.levelUp).channelId))
        if (Array.isArray(op.mappings)) op.mappings.forEach((map) => roles.add(requireId(object(map).roleId)))
        if (op.type === "adjust" || op.type === "reset-member" || op.type === "reset-server")
            target.requiresOwnerAdmin = true
    }
    if (family === "tickets") {
        const current =
            typeof op.name === "string"
                ? await ctx.db
                      .query("ticketCategories")
                      .withIndex("by_name", (q) => q.eq("serverId", serverId).eq("config.name", String(op.name)))
                      .unique()
                : null
        const fields = op.type === "category-create" ? op : patch
        if (["category-create", "category-update"].includes(String(op.type))) {
            target.parentId =
                fields.parentId === undefined
                    ? (current?.config.parentId ?? null)
                    : fields.parentId === null
                      ? null
                      : requireId(fields.parentId)
            add(fields.supportRoleIds ?? current?.config.supportRoleIds ?? [], roles)
            if (fields.supportRoleIds !== undefined && !sameIds(fields.supportRoleIds, current?.config.supportRoleIds))
                staffChange = true
        }
        if (op.type === "panel-post") {
            channels.add(requireId(op.channelId))
            target.requiresOwnerAdmin = true
        } else if (op.type === "panel-remove") {
            target.requiresOwnerAdmin = true
        }
    }
    if (family === "greetings" && !configurationCritical(family, raw)) {
        const row = await ctx.db
                .query("greetingSettings")
                .withIndex("by_server", (q) => q.eq("serverId", serverId))
                .unique(),
            route = String(op.route) as "welcome" | "dm" | "goodbye",
            saved = row?.config.routes[route]
        if (op.type === "configure" || (op.type === "module" && op.enabled === true)) {
            if (op.channelId || saved?.channelId) target.channelId = requireId(op.channelId ?? saved?.channelId)
            const templateName = typeof op.templateName === "string" ? op.templateName : saved?.templateName
            // A saved route posts what the greeting itself sends: its template's latest content while that is valid for the
            // route, otherwise the copy saved with it. A newly chosen template is checked as it is, and configuring validates it
            const content =
                saved?.content &&
                (op.type === "module" ||
                    (saved.templateName === String(templateName).trim().toLowerCase() &&
                        saved.templateRevision === op.expectedTemplateRevision))
                    ? (await followedTemplate(ctx, serverId, route, { ...saved, content: saved.content })).content
                    : ((templateName ? await currentTemplate(ctx, serverId, String(templateName)) : null)?.content ??
                      saved?.content)
            if (templateName || content) target.hasEmbed = !!content?.embed
        } else if (op.type === "set" && op.channelId !== undefined) {
            target.channelId = requireId(op.channelId)
            target.hasEmbed = false
        }
    }
    if (
        ["events", "schedules", "milestones", "suggestions", "cleanup"].includes(family) &&
        !configurationCritical(family, raw) &&
        op.type !== "settings" &&
        op.type !== "module" &&
        !(family === "cleanup" && (op.type === "exclude" || op.type === "exclusions"))
    ) {
        let saved: {
            ownerId?: string
            channelId?: string
            template?: { name: string; revision: number }
            content?: { embed?: unknown }
            configured?: boolean
            calendar?: { zone: string; durationMinutes?: number }
        } | null = null
        if (family === "events" && op.eventNo !== undefined) {
            saved = await ctx.db
                .query("events")
                .withIndex("by_number", (q) => q.eq("serverId", serverId).eq("eventNo", Number(op.eventNo)))
                .unique()
            if (op.type === "move" && saved?.calendar?.durationMinutes !== undefined)
                target.eventMove = { zone: saved.calendar.zone, durationMinutes: saved.calendar.durationMinutes }
        }
        if (family === "schedules" && op.scheduleNo !== undefined)
            saved = await ctx.db
                .query("schedules")
                .withIndex("by_number", (q) => q.eq("serverId", serverId).eq("scheduleNo", Number(op.scheduleNo)))
                .unique()
        const milestone =
            family === "milestones"
                ? await ctx.db
                      .query("milestoneRoutes")
                      .withIndex("by_kind", (q) =>
                          q.eq("serverId", serverId).eq("kind", op.kind as "birthday" | "anniversary"),
                      )
                      .unique()
                : null
        if (milestone) saved = milestone
        if (family === "suggestions")
            saved = await ctx.db
                .query("suggestionSettings")
                .withIndex("by_server", (q) => q.eq("serverId", serverId))
                .unique()
        if (family === "cleanup")
            saved = await ctx.db
                .query("cleanupPolicies")
                .withIndex("by_channel", (q) => q.eq("serverId", serverId).eq("channelId", String(op.channelId)))
                .unique()
        if (op.ownerId ?? saved?.ownerId) target.ownerId = requireId(op.ownerId ?? saved?.ownerId)
        if (op.channelId ?? saved?.channelId) target.channelId = requireId(op.channelId ?? saved?.channelId)
        target.hasEmbed = family !== "cleanup"
        // Schedules and celebrations may post plain text, so they need Embed links only for content with an embed: the
        // chosen template or draft when the operation binds a new one, otherwise the content saved with the schedule or route
        if (family === "schedules") {
            const source = (["create", "content"].includes(String(op.type)) && op.source) as
                { kind: PublishingKind; name: string; revision: number } | false
            const kept =
                source &&
                saved?.configured === true &&
                saved.template?.name === source.name &&
                saved.template.revision === source.revision
            const content =
                source && !kept
                    ? (
                          await ctx.db
                              .query("publishingDrafts")
                              .withIndex("by_server_kind_name", (q) =>
                                  q.eq("serverId", serverId).eq("kind", source.kind).eq("name", source.name),
                              )
                              .unique()
                      )?.content
                    : saved?.content
            target.hasEmbed = !content || content.embed !== undefined
        }
        // A saved route posts what the celebration itself sends: its template's latest content while that is valid for the
        // kind, otherwise the copy saved with the route. A newly chosen template is checked as it is, and configuring validates it
        if (family === "milestones") {
            const chosen = op.type === "configure" ? object(op.template) : undefined,
                keeps =
                    milestone?.configured &&
                    (!chosen ||
                        (milestone.template.name === String(chosen.name).trim().toLowerCase() &&
                            milestone.template.revision === chosen.revision))
            const content = keeps
                ? (await followedMilestoneTemplate(ctx, serverId, milestone.kind, milestone)).content
                : ((chosen ? await currentTemplate(ctx, serverId, String(chosen.name)) : null)?.content ??
                  saved?.content)
            target.hasEmbed = !content || content.embed !== undefined
        }
    }
    if (family === "voice") {
        if (op.type === "generator-set") {
            channels.add(requireId(op.channelId))
            if (typeof patch.categoryId === "string") channels.add(requireId(patch.categoryId))
        }
        if (op.type === "generator-add") {
            if (typeof op.categoryId === "string") channels.add(requireId(op.categoryId))
            if (typeof op.existingChannelId === "string") channels.add(requireId(op.existingChannelId))
        }
    }
    if (family === "sticky" && op.type === "set") channels.add(requireId(op.channelId))
    // Only added exempt channels are checked, so a stored channel that was deleted since does not block the change
    if (family === "lockdown" && op.type === "exempt" && op.exempt === true) channels.add(requireId(op.channelId))
    if (family === "jail") {
        if (op.type === "channel" || (op.type === "setup" && typeof op.channelId === "string"))
            channels.add(requireId(op.channelId))
        if (op.type === "role") roles.add(requireId(op.roleId))
    }
    // A grant needs a role NeonFlux can see, and a revoke must work for a role deleted since
    if (family === "rights" && op.type === "grant") roles.add(requireId(op.roleId))
    if (family === "commandrules" && op.type === "set") {
        add(op.channelIds, channels)
        add(op.roleIds, roles)
    }
    if (family === "youtube" && op.type === "add") channels.add(requireId(op.channelId))
    if (family === "twitch" && op.type === "add") channels.add(requireId(op.channelId))
    if (family === "feeds" && op.type === "add") channels.add(requireId(op.channelId))
    if (family === "boards" && typeof op.channelId === "string" && op.type !== "ignore")
        channels.add(requireId(op.channelId))
    if (family === "counters" && (op.type === "add" || op.type === "set")) channels.add(requireId(op.channelId))
    if (family === "counters" && op.type === "add" && typeof op.roleId === "string") roles.add(requireId(op.roleId))
    if (family === "giveaways" && op.type === "start") channels.add(requireId(op.channelId))
    if (family === "giveaways" && op.type === "settings" && typeof patch.requiredRoleId === "string")
        roles.add(requireId(patch.requiredRoleId))
    // Only added channels are checked, so an ignored channel that was deleted since does not block the change
    if (family === "links" && Array.isArray(patch.ignoredChannelIds)) {
        const stored = new Set((await readLinkPreviewSettings(ctx, serverId)).ignoredChannelIds)
        add(
            patch.ignoredChannelIds.filter((id) => !stored.has(id as string)),
            channels,
        )
    }
    if (family === "lfg")
        for (const key of ["channelId", "generatorChannelId"])
            if (typeof patch[key] === "string") channels.add(requireId(patch[key]))
    if (family === "sidebar" && op.type === "add" && typeof op.categoryId === "string")
        channels.add(requireId(op.categoryId))
    if (family === "memberlist") add(op.roleIds, roles)
    if (family === "showcase" || family === "profile") {
        if (typeof op.channelId === "string") channels.add(requireId(op.channelId))
        add(op.allowRoleIds, roles)
        add(op.blockRoleIds, roles)
    }
    if (family === "helpdesk") {
        if (op.type === "forum-add") channels.add(requireId(op.channelId))
        if (typeof op.guardChannelId === "string") channels.add(requireId(op.guardChannelId))
    }
    if (family === "onboarding") {
        if (op.type === "role" && op.roleId !== null) roles.add(requireId(op.roleId))
        if (Array.isArray(op.steps))
            op.steps.forEach((step) => {
                const row = object(step)
                if (row.type === "link") channels.add(requireId(row.channelId))
            })
    }
    if (
        op.type === "policy-delete" ||
        op.type === "forget" ||
        (family === "suggestions" && (op.type === "status" || (op.type === "configure" && op.channelId === null))) ||
        (family === "events" && op.type === "move") ||
        (family === "moderation" && patch.defcon !== undefined) ||
        (family === "memberlist" && op.type === "reset") ||
        family === "onboarding" ||
        family === "presets" ||
        // An alert action spends NeonFlux's own permissions, so only the owner or an Administrator turns one on
        (family === "alerts" && op.type === "action" && op.enabled === true) ||
        // Anti-nuke acts on staff with NeonFlux's own permissions, so all of it belongs to the owner or an Administrator
        family === "antinuke" ||
        // Jail and bot-only rights change who NeonFlux acts for and how, so they belong to the owner or an Administrator
        family === "jail" ||
        family === "rights" ||
        staffChange
    )
        target.requiresOwnerAdmin = true
    if (channels.size) target.channelIds = [...channels]
    if (roles.size) target.roleIds = [...roles]
    return target
}
export async function configurationNativeOperation(
    ctx: MutationCtx,
    serverId: string,
    family: DashboardConfigurationFamily,
    value: unknown,
    input: DashboardConfigurationExecuteInput,
) {
    const raw = configurationOperation(family, value),
        op = { ...object(raw) },
        target = await configurationNativeTarget(ctx, serverId, family, raw)
    const who = actor(input.actor)
    if (who.userId !== input.actorId || !who.nativePermissionAuthorized || input.managerAuthorized !== true)
        fail(403, "Fresh manager authority required")
    if (target.requiresOwnerAdmin && !administrator(who)) fail(403, "Owner or Administrator permission required")
    // Only the server owner chooses who may view private cases
    if (family === "moderation" && op.type === "private-role" && !who.isOwner)
        fail(403, "Only the server owner can choose which role may open cases", "REFUSED")
    // The same owner-only changes as in chat, from the bot's fresh read of the member who asked
    if (family === "rights" && rightsOwnerOnly(rightsOperation(raw)) && !who.isOwner)
        fail(
            403,
            "Only the server owner can make this change. An Administrator can turn rights off or revoke them",
            "REFUSED",
        )
    // A lockdown follows the rule of !security lock, whoever manages the server otherwise
    if (family === "lockdown")
        authorize(
            who,
            moderationConfig(await readSettings(ctx, serverId)),
            "security",
            op.type === "off" || op.type === "settle",
        )
    const proofs = input.references ?? []
    for (const [type, ids] of [
        [
            "channel",
            [
                ...(target.channelIds ?? []),
                ...(target.channelId ? [target.channelId] : []),
                ...(target.parentId ? [target.parentId] : []),
            ],
        ],
        ["role", target.roleIds ?? []],
    ] as const)
        for (const id of ids)
            if (
                !proofs.some(
                    (proof) =>
                        proof.id === id && proof.type === type && proof.serverId === serverId && proof.exists === true,
                )
            )
                fail(403, "Native configuration reference unavailable")
    let context:
        | ReturnType<typeof composerContext>
        | ReturnType<typeof cleanupContext>
        | ReturnType<typeof ticketContext>
        | undefined
    // The bot creates a dashboard generator's channel and returns it here. Other voice requests carry no native context
    // The same holds for the link channel of a dashboard link add request
    if (family === "voice" || family === "sidebar") {
        if (op.type === "generator-add" || op.type === "add")
            op.channelId = decode(
                family === "voice" ? VoiceDashboardContext : SidebarDashboardContext,
                input.context,
            ).channelId
        else if (input.context !== undefined) fail(400, "Unexpected native context")
    }
    // An invite refresh or revocation carries the page of invites the bot read afterwards, with their codes
    else if (family === "alerts" && (op.type === "invites-refresh" || op.type === "invite-revoke"))
        op.invites = alertInviteList(input.context, input.observedAt)
    // A lockdown carries the channels the bot read, and a restore what the bot did with the member's roles
    else if (family === "lockdown" && op.type === "on") op.plan = lockdownPlanContext(input.context)
    else if (family === "antinuke" && op.type === "restore") op.result = antiNukeRestoreContext(input.context)
    // A jail setup carries the role and channel the bot found or made
    else if (family === "jail" && op.type === "setup") Object.assign(op, jailSetupContext(input.context))
    else if (family === "tickets") {
        context = ticketContext(input.context)
        if (
            context.actor.userId !== input.actorId ||
            !context.botAuthorized ||
            (target.parentId && context.parentVerified !== true)
        )
            fail(403, "Ticket configuration authority mismatch")
    } else if (target.ownerId && target.channelId) {
        context = family === "cleanup" ? cleanupContext(input.context) : composerContext(input.context)
        if (
            context.actor.userId !== target.ownerId ||
            context.channelId !== target.channelId ||
            !administrator(context.actor) ||
            !context.actor.nativePermissionAuthorized ||
            !context.actorAuthorized ||
            !context.botAuthorized
        )
            fail(403, "Current action owner and destination required")
    } else if (
        ["events", "schedules", "milestones"].includes(family) &&
        target.channelId &&
        input.context !== undefined
    ) {
        context = composerContext(input.context)
        if (
            context.channelId !== target.channelId ||
            !administrator(context.actor) ||
            !context.actor.nativePermissionAuthorized ||
            !context.actorAuthorized ||
            !context.botAuthorized
        )
            fail(403, "Current administrator and destination required")
    } else if (family === "publishing" && op.type === "edit" && target.channelId) {
        context = composerContext(input.context)
        if (
            context.actor.userId !== input.actorId ||
            context.channelId !== target.channelId ||
            !administrator(context.actor) ||
            !context.actor.nativePermissionAuthorized ||
            !context.actorAuthorized ||
            !context.botAuthorized
        )
            fail(403, "Current administrator and destination required")
    } else if (family === "greetings" && target.channelId) {
        context = composerContext(input.context)
        if (context.actor.userId !== input.actorId || context.channelId !== target.channelId || !context.botAuthorized)
            fail(403, "Greeting destination unavailable")
    } else if (input.context !== undefined) fail(400, "Unexpected native context")
    if (family === "temproles" && (op.type === "add" || op.type === "set")) {
        if (!input.temporaryMember) fail(403, "Temporary role member context required")
        op.context = input.temporaryMember
    } else if (input.temporaryMember !== undefined) fail(400, "Unexpected temporary role member context")
    if (family === "tickets" && op.type === "panel-post") {
        if (!input.ticketPanelPost || input.ticketPanelPost.channelId !== op.channelId)
            fail(403, "Ticket panel post proof required")
        op.messageId = input.ticketPanelPost.messageId
    } else if (input.ticketPanelPost !== undefined) fail(400, "Unexpected ticket panel post")
    if (family === "publishing" && op.type === "resolve" && op.outcome === "sent") {
        if (!input.verifiedPublishing) fail(403, "Verified publishing message required")
        if (op.messageId !== undefined && input.verifiedPublishing.messageId !== op.messageId)
            fail(409, "Publishing message mismatch")
        op.messageId = input.verifiedPublishing.messageId
        op.channelId = input.verifiedPublishing.channelId
        op.botId = input.verifiedPublishing.botId
        op.content = input.verifiedPublishing.content
    } else if (input.verifiedPublishing !== undefined) fail(400, "Unexpected publishing verification")
    if (family === "events" && op.type === "move") {
        if (!target.eventMove || !input.eventDate) fail(403, "Resolved event date required")
        const resolved = resolveCivilInstant(
            String(op.localMinute),
            target.eventMove.zone,
            op.fold as "reject" | "earlier" | "later",
        )
        if (
            input.eventDate.localMinute !== String(op.localMinute) ||
            input.eventDate.startsAt !== resolved.instantAt ||
            input.eventDate.offsetMinutes !== resolved.offsetMinutes ||
            input.eventDate.endsAt - input.eventDate.startsAt !== target.eventMove.durationMinutes * 60000
        )
            fail(403, "Resolved event date mismatch")
        op.date = input.eventDate
        delete op.localMinute
    } else if (input.eventDate !== undefined) fail(400, "Unexpected event date proof")
    if (family === "cleanup" && target.ownerId && target.channelId && context)
        await cleanupAuthority(
            ctx,
            serverId,
            context as ReturnType<typeof cleanupContext>,
            target.channelId,
            target.ownerId,
        )
    if (op.ownerId !== undefined) delete op.ownerId
    if (
        (family === "tickets" && ["category-create", "category-update"].includes(String(op.type))) ||
        (family === "leveling" && op.type === "mappings") ||
        (family === "rolepicker" && op.type === "menu-set") ||
        (family === "onboarding" && op.type === "role" && op.roleId !== null)
    )
        op.roles = input.roles
    else if (input.roles !== undefined) fail(400, "Unexpected native role snapshots")
    if (family === "rolepicker") op.display = input.display
    else if (input.display !== undefined) fail(400, "Unexpected role names")
    if (op.calendar !== undefined) {
        const desired = object(op.calendar),
            resolved =
                family === "events" ? validateEventCalendar(input.calendar) : validateScheduleCalendar(input.calendar)
        const { dates, ...civil } = resolved
        if (JSON.stringify(desired) !== JSON.stringify(civil)) {
            for (const key of Object.keys(desired))
                if (JSON.stringify(desired[key]) !== JSON.stringify((civil as unknown as Record<string, unknown>)[key]))
                    fail(403, "Resolved calendar intent mismatch")
        }
        op.calendar = resolved
    } else if (input.calendar !== undefined) fail(400, "Unexpected calendar proof")
    return { operation: family === "responses" ? raw : op, context }
}
