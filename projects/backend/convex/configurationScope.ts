import type { DashboardConfigurationFamily } from "@neonflux/contracts/dashboard"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"

export type ScopedConfigurationFamily = DashboardConfigurationFamily | "general" | "analytics" | "roles" | "metadata"

const lower = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim().toLowerCase() : undefined)
const record = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const ROLE_SECTION_KEYS = {
    reaction: ["panelsEnabled"],
    autorole: ["autoroleEnabled", "humansOnly", "autoroleIds", "reservations"],
    verification: ["verificationEnabled", "advancedVerificationEnabled"],
} as const

/**
 * Deterministic concurrency scope keys touched by a configuration operation. "*" indicates a family-wide exclusive lock.
 * Two operations conflict on locks only when their scope sets overlap
 */
export function configurationScopes(family: ScopedConfigurationFamily, operation: unknown): string[] {
    const raw = record(operation)
    const op = family === "responses" && raw.operation ? record(raw.operation) : raw
    const type = typeof op.type === "string" ? op.type : ""
    const patch = record(op.patch)

    switch (family) {
        case "general":
        case "analytics":
            return ["settings"]
        case "roles": {
            if (type === "settings") {
                const scopes = new Set<string>()
                for (const key of Object.keys(patch)) {
                    if ((ROLE_SECTION_KEYS.reaction as readonly string[]).includes(key)) scopes.add("settings:reaction")
                    else if ((ROLE_SECTION_KEYS.autorole as readonly string[]).includes(key))
                        scopes.add("settings:autorole")
                    else if ((ROLE_SECTION_KEYS.verification as readonly string[]).includes(key))
                        scopes.add("settings:verification")
                }
                return scopes.size ? [...scopes] : ["settings"]
            }
            if (type === "autorole-withdraw" || type === "autorole-retire") return ["settings:autorole"]
            const panel = lower(op.name)
            if (panel) return [`panel:${panel}`]
            return ["*"]
        }
        case "metadata": {
            if (type === "module" || type === "webhook-posts" || type === "channels") return ["settings"]
            if (type === "route" || type === "clear") {
                const category = lower(op.category)
                return category ? [`route:${category}`] : ["settings"]
            }
            if (type === "event-route" || type === "event-clear") {
                const eventType = lower(op.eventType)
                return eventType ? [`event-route:${eventType}`] : ["settings"]
            }
            if (type === "routes-batch") {
                const scopes = new Set<string>()
                if (op.enabled !== undefined) scopes.add("settings")
                if (Array.isArray(op.routes)) {
                    for (const item of op.routes) {
                        const category = lower(record(item).category)
                        if (category) scopes.add(`route:${category}`)
                    }
                }
                return scopes.size ? [...scopes] : ["*"]
            }
            return ["*"]
        }
        case "moderation": {
            if (type === "settings") return patch.defcon !== undefined ? ["*"] : ["settings"]
            if (type === "private-role") return ["settings"]
            if (type === "rule-create") {
                const ruleName = lower(record(op.rule).name)
                return ruleName ? [`rule:${ruleName}`] : ["*"]
            }
            if (type === "rule-update" || type === "rule-delete" || type === "rule-toggle") {
                const ruleName = lower(op.name)
                return ruleName ? [`rule:${ruleName}`] : ["*"]
            }
            if (type === "watchlist-add" || type === "watchlist-remove") {
                const userId = lower(op.userId)
                return userId ? [`watchlist:${userId}`] : ["*"]
            }
            return ["*"]
        }
        case "responses": {
            const kind = lower(raw.kind) ?? "custom"
            if (type === "module" || type === "settings") return ["settings"]
            const defName = lower(op.name) ?? lower(record(op.definition).name)
            return defName ? [`def:${kind}:${defName}`] : ["*"]
        }
        case "publishing": {
            if (type === "settings") return ["settings"]
            if (typeof op.postNo === "number") return [`post:${op.postNo}`]
            const scopes: string[] = []
            const fromKind = lower(op.kind),
                fromName = lower(op.name)
            if (fromKind && fromName) scopes.push(`draft:${fromKind}:${fromName}`)
            const toKind = lower(op.toKind) ?? fromKind,
                toName = lower(op.toName)
            if (toKind && toName) scopes.push(`draft:${toKind}:${toName}`)
            return scopes.length ? [...new Set(scopes)] : ["*"]
        }
        case "tickets": {
            if (type === "settings") return ["settings"]
            const catName = lower(op.name) ?? lower(op.categoryName)
            return catName ? [`category:${catName}`] : ["*"]
        }
        case "events": {
            if (type === "settings" || type === "threads") return ["settings"]
            if (type === "create") return ["event:create"]
            if (typeof op.eventNo === "number") return [`event:${op.eventNo}`]
            return ["*"]
        }
        case "schedules": {
            if (type === "settings") return ["settings"]
            if (type === "create") return ["schedule:create"]
            if (typeof op.scheduleNo === "number") return [`schedule:${op.scheduleNo}`]
            return ["*"]
        }
        case "milestones": {
            if (type === "settings" || type === "module") return ["settings"]
            const kind = lower(op.kind)
            return kind ? [`route:${kind}`] : ["*"]
        }
        case "cleanup": {
            if (type === "module" || type === "exclude" || type === "exclusions") return ["settings"]
            const channelId = lower(op.channelId)
            return channelId ? [`policy:${channelId}`] : ["*"]
        }
        case "greetings": {
            const route = lower(op.route)
            return route ? [`route:${route}`] : ["settings"]
        }
        case "voice": {
            const channelId = lower(op.channelId) ?? "new"
            return [`generator:${channelId}`]
        }
        case "commandrules": {
            const cmd = lower(op.command)
            return cmd ? [`cmd:${cmd}`] : ["*"]
        }
        case "rolepicker": {
            if (type === "module" || type === "access-set" || type === "access-add" || type === "access-remove")
                return ["settings"]
            if (type === "menu-set") return ["*"]
            const menuName = lower(op.name)
            return menuName ? [`menu:${menuName}`] : ["*"]
        }
        case "temproles": {
            const roleId = lower(op.roleId)
            return roleId ? [`role:${roleId}`] : ["settings"]
        }
        case "sticky": {
            const channelId = lower(op.channelId)
            return [`sticky:${channelId ?? "settings"}`]
        }
        case "helpdesk": {
            if (type === "settings" || type === "forum-add" || type === "forum-remove") return ["settings"]
            const answerName = lower(op.name)
            return answerName ? [`answer:${answerName}`] : ["*"]
        }
        case "youtube":
        case "twitch":
        case "feeds":
        case "counters":
        case "boards": {
            if (type === "module" || type === "settings" || type === "ignore") return ["settings"]
            const key =
                lower(op.name) ??
                lower(op.channelId) ??
                lower(op.handle) ??
                lower(op.login) ??
                lower(op.url) ??
                lower(op.sourceId) ??
                lower(op.id)
            return key ? [`item:${key}`] : ["*"]
        }
        case "giveaways": {
            if (type === "settings") return ["settings"]
            if (type === "start") return ["giveaway:start"]
            if (typeof op.giveawayNo === "number") return [`giveaway:${op.giveawayNo}`]
            return ["*"]
        }
        case "presets":
        case "lockdown":
        case "memberlist":
        case "sidebar":
            return ["*"]
        case "leveling": {
            if (type === "reset-server") return ["*"]
            if (type === "reset-member" || type === "adjust") {
                const userId = lower(op.userId)
                return userId ? [`member:${userId}`] : ["*"]
            }
            return ["settings"]
        }
        case "suggestions": {
            if (typeof op.suggestionNo === "number") return [`suggestion:${op.suggestionNo}`]
            return ["settings"]
        }
        case "antinuke":
        case "jail":
        case "rights":
        case "nickname":
        case "onboarding":
        case "lfg":
        case "alerts":
        case "reminders":
        case "showcase":
        case "profile":
            return ["settings"]
    }
}

/** Whether two concurrency scope sets overlap */
export function scopesOverlap(a: readonly string[], b: readonly string[]): boolean {
    if (!a.length || !b.length) return true
    if (a.includes("*") || b.includes("*")) return true
    const set = new Set(a)
    return b.some((key) => set.has(key))
}

export const MAX_ACTIVE_DASHBOARD_JOBS = 20
const ACTIVE_JOB_SCAN_LIMIT = 25

/** Checks both overlap and active job count in one read for a dashboard enqueue mutation */
export async function activeDashboardJobStatus(
    ctx: QueryCtx | MutationCtx,
    serverId: string,
    family: DashboardConfigurationFamily | "roles" | "metadata",
    scopeKeys: readonly string[],
    now = Date.now(),
    options?: { allowConfiguredRoleWithdrawal?: boolean },
): Promise<{ overlapping: boolean; activeCount: number }> {
    if (family === "roles") {
        const [queued, configured] = await Promise.all([
            ctx.db
                .query("dashboardRoleJobs")
                .withIndex("by_work", (q) => q.eq("serverId", serverId).eq("state", "queued"))
                .take(ACTIVE_JOB_SCAN_LIMIT),
            ctx.db
                .query("dashboardRoleJobs")
                .withIndex("by_work", (q) => q.eq("serverId", serverId).eq("state", "configured"))
                .take(ACTIVE_JOB_SCAN_LIMIT),
        ])
        let activeCount = 0
        let overlapping = false
        for (const row of queued) {
            if (row.expiresAt <= now) continue
            activeCount++
            if (!overlapping && scopesOverlap(row.scopeKeys ?? ["*"], scopeKeys)) overlapping = true
        }
        for (const row of configured) {
            if (row.expiresAt <= now) continue
            activeCount++
            if (!overlapping && scopesOverlap(row.scopeKeys ?? ["*"], scopeKeys)) {
                if (options?.allowConfiguredRoleWithdrawal) {
                    const type =
                        row.operation && typeof row.operation === "object" && "type" in row.operation
                            ? String((row.operation as { type?: unknown }).type)
                            : ""
                    if (type === "panel-retire" || type === "panel-delete" || type === "autorole-retire") continue
                }
                overlapping = true
            }
        }
        return { overlapping, activeCount }
    }
    if (family === "metadata") {
        const rows = await ctx.db
            .query("dashboardMetadataJobs")
            .withIndex("by_work", (q) => q.eq("serverId", serverId).eq("state", "queued"))
            .take(ACTIVE_JOB_SCAN_LIMIT)
        let activeCount = 0
        let overlapping = false
        for (const row of rows) {
            if (row.expiresAt <= now) continue
            activeCount++
            if (!overlapping && scopesOverlap(row.scopeKeys ?? ["*"], scopeKeys)) overlapping = true
        }
        return { overlapping, activeCount }
    }
    const rows = await ctx.db
        .query("dashboardConfigurationJobs")
        .withIndex("by_family_work", (q) => q.eq("serverId", serverId).eq("family", family).eq("state", "queued"))
        .take(ACTIVE_JOB_SCAN_LIMIT)
    let activeCount = 0
    let overlapping = false
    for (const row of rows) {
        if (Math.max(row.expiresAt, row.leaseExpiresAt ?? 0) <= now) continue
        activeCount++
        if (!overlapping && scopesOverlap(row.scopeKeys ?? ["*"], scopeKeys)) overlapping = true
    }
    return { overlapping, activeCount }
}

/** Counts active in-flight dashboard jobs in one family up to ACTIVE_JOB_SCAN_LIMIT */
export async function activeDashboardJobCount(
    ctx: QueryCtx | MutationCtx,
    serverId: string,
    family: DashboardConfigurationFamily | "roles" | "metadata",
    now = Date.now(),
): Promise<number> {
    return (await activeDashboardJobStatus(ctx, serverId, family, [], now)).activeCount
}

/** Checks whether any active queued/configured dashboard job in the given family overlaps the incoming scope keys */
export async function hasOverlappingActiveDashboardJob(
    ctx: QueryCtx | MutationCtx,
    serverId: string,
    family: DashboardConfigurationFamily | "roles" | "metadata",
    scopeKeys: readonly string[],
    now = Date.now(),
    options?: { allowConfiguredRoleWithdrawal?: boolean },
): Promise<boolean> {
    return (await activeDashboardJobStatus(ctx, serverId, family, scopeKeys, now, options)).overlapping
}
