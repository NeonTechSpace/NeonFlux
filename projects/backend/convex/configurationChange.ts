import type { MutationCtx } from "./_generated/server.js"
import type { DashboardConfigurationFamily } from "@neonflux/contracts/dashboard"
import { auditedChange, type RecordAuditOptions } from "./auditLog.ts"
import { fail, type AuditActor } from "./validation.ts"
import { bumpConfigurationRevision } from "./configurationRevision.ts"
import { configurationScopes, hasOverlappingActiveDashboardJob } from "./configurationScope.ts"
import {
    deleteScopeFieldRevisions,
    deletedScopeKeys,
    extractChangedFieldKeys,
    recordScopeFieldRevisions,
    sourceFromAuditActor,
    type FieldChangeSource,
} from "./configurationScopeRevisions.ts"
import { configurationData, type AuditFocus } from "./configurationSnapshot.ts"
import { eventSettings } from "./eventsStore.ts"
import { giveawaySettingsRow } from "./giveawaysStore.ts"
import { scheduleSettings } from "./schedulesStore.ts"

export type ConfigurationChange = {
    kind: "chat" | "dashboard"
    createdAt: number
    actor: AuditActor
    operation: unknown
    fieldSource?: FieldChangeSource
    fieldKeys?: readonly string[]
    auditOptions?: RecordAuditOptions
}

/**
 * The entries of a family's long lists that an operation changes, which have no bound on their count: Watchlist entries by
 * member, drafts and templates by kind and name, events and schedules by number and ticket categories by name. A create takes
 * the next number
 */
async function auditFocus(
    ctx: MutationCtx,
    serverId: string,
    family: DashboardConfigurationFamily,
    operation: unknown,
): Promise<AuditFocus> {
    const op = (operation ?? {}) as Record<string, unknown>
    const text = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase() : undefined)
    switch (family) {
        case "responses": {
            const inner =
                op.operation && typeof op.operation === "object" ? (op.operation as Record<string, unknown>) : op
            if (inner.type === "module" || inner.type === "settings") return { definitions: [] }
            const kind = text(op.kind)
            const defName = text(inner.name) ?? text((inner.definition as Record<string, unknown> | undefined)?.name)
            return kind && defName && inner.toName === undefined ? { definitions: [[kind, defName]] } : {}
        }
        case "moderation": {
            if (op.type === "settings" || op.type === "private-role") return { rules: [], watchlist: [] }
            if ((op.type === "watchlist-add" || op.type === "watchlist-remove") && typeof op.userId === "string")
                return { rules: [], watchlist: [op.userId] }
            if (op.type === "rule-create") {
                const ruleName = text((op.rule as Record<string, unknown> | undefined)?.name)
                return ruleName ? { rules: [ruleName], watchlist: [] } : { watchlist: [] }
            }
            if (op.type === "rule-update" || op.type === "rule-delete" || op.type === "rule-toggle") {
                const ruleName = text(op.name)
                return ruleName ? { rules: [ruleName], watchlist: [] } : { watchlist: [] }
            }
            if (op.type === "preset") return { watchlist: [] }
            return {}
        }
        case "publishing": {
            if (op.type === "settings") return { drafts: [], posts: [] }
            const named = [
                [text(op.kind), text(op.name)],
                [text(op.toKind) ?? text(op.kind), text(op.toName)],
            ].filter((pair): pair is [string, string] => pair[0] !== undefined && pair[1] !== undefined)
            const posts = typeof op.postNo === "number" ? [op.postNo] : undefined
            return {
                ...(named.length || posts ? { drafts: named } : {}),
                ...(posts ? { posts } : {}),
            }
        }
        case "cleanup": {
            if (op.type === "module" || op.type === "exclude" || op.type === "exclusions") return { policies: [] }
            return typeof op.channelId === "string" ? { policies: [op.channelId] } : {}
        }
        case "suggestions":
            return typeof op.suggestionNo === "number" ? { suggestions: [op.suggestionNo] } : {}
        case "events":
            if (typeof op.eventNo === "number") return { events: [op.eventNo] }
            if (op.type === "create") return { events: [(await eventSettings(ctx, serverId))?.nextEventNo ?? 1] }
            return op.type === "settings" || op.type === "threads" || op.type === "mentions" || op.type === "preset"
                ? { events: [] }
                : {}
        case "schedules":
            if (typeof op.scheduleNo === "number") return { schedules: [op.scheduleNo] }
            if (op.type === "create")
                return { schedules: [(await scheduleSettings(ctx, serverId))?.nextScheduleNo ?? 1] }
            return op.type === "settings" ? { schedules: [] } : {}
        case "temproles":
            return op.type === "settings" || op.type === "role" ? { grants: false } : {}
        case "giveaways":
            if (typeof op.giveawayNo === "number") return { giveaways: [op.giveawayNo] }
            return {
                giveaways: op.type === "start" ? [(await giveawaySettingsRow(ctx, serverId))?.nextGiveawayNo ?? 1] : [],
            }
        case "tickets": {
            // A settings change names no category, so it reads none
            if (op.type === "preset") {
                const names = Array.isArray(op.categoryNames)
                    ? op.categoryNames.map(text).filter((item): item is string => item !== undefined)
                    : []
                return { ticketCategories: names }
            }
            const name = text(op.name) ?? text(op.categoryName)
            return { ticketCategories: name === undefined ? [] : [name] }
        }
        default:
            return {}
    }
}

// Every chat and website change to a configuration family runs through here. It applies the change, bumps the family
// revision and records the change in the audit log from the family's dashboard view before and after, so a new family
// or operation is recorded without code of its own
export async function changeConfiguration<T>(
    ctx: MutationCtx,
    serverId: string,
    family: DashboardConfigurationFamily,
    change: ConfigurationChange,
    apply: () => Promise<T>,
): Promise<T> {
    if (
        change.kind === "chat" &&
        (await hasOverlappingActiveDashboardJob(ctx, serverId, family, configurationScopes(family, change.operation)))
    )
        fail(409, "A dashboard change to this setting is currently applying")
    const focus = await auditFocus(ctx, serverId, family, change.operation)
    return auditedChange(
        ctx,
        serverId,
        change.actor,
        family,
        change.operation,
        async () => {
            const data: Record<string, unknown> = (await configurationData(ctx, serverId, family, {}, true, focus)).data
            // A focused list holds only the named entries, so one without them is left out rather than read as an emptied list
            for (const list of Object.keys(focus))
                if (Array.isArray(data[list]) && !data[list].length) delete data[list]
            if (focus.grants === false) delete data.more
            return data
        },
        async () => {
            const result = await apply()
            const nextRev = await bumpConfigurationRevision(ctx, serverId, family)
            const deleted = deletedScopeKeys(family, change.operation)
            if (deleted.length) {
                for (const scopeKey of deleted) await deleteScopeFieldRevisions(ctx, serverId, family, scopeKey)
            } else {
                const keys = change.fieldKeys ?? extractChangedFieldKeys(family, change.operation)
                if (keys.length) {
                    const scopes = configurationScopes(family, change.operation).map((scope) =>
                        scope === "*" ? "settings" : scope,
                    )
                    const fieldActor = {
                        actorId: change.actor.userId,
                        ...(change.actor.name ? { actorName: change.actor.name } : {}),
                        source: sourceFromAuditActor(change.actor, change.fieldSource),
                        at: Date.now(),
                    }
                    for (const scopeKey of [...new Set(scopes)]) {
                        await recordScopeFieldRevisions(ctx, serverId, family, scopeKey, nextRev, keys, fieldActor)
                    }
                }
            }
            return result
        },
        change.auditOptions,
    )
}
