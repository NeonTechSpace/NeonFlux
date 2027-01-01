import type { DashboardConfigurationFamily } from "@neonflux/contracts/dashboard"
import type { Id } from "./_generated/dataModel.js"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import { followKey } from "./configurationScopeRevisions.ts"

export type ScopedConfigurationFamily = DashboardConfigurationFamily | "general" | "analytics" | "roles" | "metadata"

const lower = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim().toLowerCase() : undefined)
const record = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const ROLE_SECTION_KEYS = {
    reaction: ["panelsEnabled"],
    autorole: ["autoroleEnabled", "humansOnly", "autoroleIds", "reservations"],
    verification: ["verificationEnabled", "turnstileEnabled", "verificationKickEnabled", "verificationKickHours"],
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
            // Binding a panel that one command set up also turns its module on
            if (panel && type === "panel-bind" && op.activate)
                return [`panel:${panel}`, "settings:reaction", "settings:verification"]
            if (panel) return [`panel:${panel}`]
            return ["*"]
        }
        case "metadata": {
            if (type === "module" || type === "webhook-posts" || type === "join-pings" || type === "channels")
                return ["settings"]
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
            if (type === "settings" || type === "threads" || type === "mentions") return ["settings"]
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
        case "feeds": {
            const keys = [op.provider, ...(Array.isArray(op.also) ? op.also : [])].map((provider) =>
                followKey({ ...op, provider }),
            )
            return keys.every((key) => key !== undefined) ? keys.map((key) => `item:${key}`) : ["*"]
        }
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
        case "links":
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

/** What a request changes, finer than its locks: Each setting of a patch, and otherwise the kind of change made to the item it names */
export function requestTargets(family: ScopedConfigurationFamily, operation: unknown): string[] {
    const raw = record(operation),
        op = family === "responses" && raw.operation ? record(raw.operation) : raw,
        keys = Object.keys(record(op.patch))
    return configurationScopes(family, operation).flatMap((scope) =>
        keys.length
            ? keys.map((key) => `${scope}:${key}`)
            : // A log route is set and cleared by several kinds of requests
              [family === "metadata" && scope !== "settings" ? scope : `${scope}:${String(op.type)}`],
    )
}
/** The failed requests of a section that later applied ones made up for. rows are its newest requests, newest first */
export function retriedRequests<T extends { state: string }>(rows: readonly T[], targets: (row: T) => string[]) {
    const applied = new Set<string>(),
        retried = new Set<T>()
    for (const row of rows) {
        if (row.state === "applied") for (const target of targets(row)) applied.add(target)
        else if ((row.state === "failed" || row.state === "conflict") && targets(row).every((key) => applied.has(key)))
            retried.add(row)
    }
    return retried
}

/** How many of its last requests a section keeps, up to a day */
export const RETAINED_REQUESTS = 200
interface SectionRequests {
    order(order: "asc" | "desc"): {
        take(count: number): Promise<
            Array<{
                _id: Id<"dashboardConfigurationJobs"> | Id<"dashboardMetadataJobs">
                state: string
                requestNo?: number | undefined
            }>
        >
    }
}
/**
 * The number of a section's next request, counted on from its newest one. The oldest finished requests go once RETAINED_REQUESTS came
 * after them, so many changes in a day never stop the next one. This reads three requests, since one can hold a long list
 */
export async function numberRequest(ctx: MutationCtx, requests: () => SectionRequests): Promise<number> {
    const [newest] = await requests().order("desc").take(1),
        requestNo = (newest?.requestNo ?? 0) + 1
    for (const row of await requests().order("asc").take(2))
        if (row.state !== "queued" && (row.requestNo ?? 0) <= requestNo - RETAINED_REQUESTS)
            await ctx.db.delete(row._id)
    return requestNo
}
