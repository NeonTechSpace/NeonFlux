import type { QueryCtx } from "./_generated/server.js"
import type { Doc, TableNames } from "./_generated/dataModel.js"
import { type ServiceDashboardWork, type ServiceWork, ServiceWorkKind } from "@neonflux/contracts/service"
import { isServed } from "./serviceGuard.ts"
import { cleanupSettings } from "./cleanupStore.ts"
import { eventSettings, lifecycle } from "./eventsStore.ts"
import { suggestionSettings } from "./suggestionsStore.ts"
import { readRolesSettings } from "./rolesStore.ts"
import { readReminderSettings } from "./remindersStore.ts"
import { readGiveawaySettings } from "./giveawaysStore.ts"
import { readBoardSettings } from "./boardsStore.ts"
import { fail } from "./validation.ts"

export const WORK_KINDS = ServiceWorkKind.literals
export const WORK_SERVERS_PER_KIND = 100
export const WORK_ROWS_PER_SOURCE = 100
// A dispatch reads at most this many document bytes across all sources, below Convex's 16 MiB read limit with room for the gate
// reads and next due times. Reads come in chunks no larger than what the remaining budget holds at Convex's 1 MiB document limit,
// so a source of large rows continues on the next page instead of failing the whole dispatch
const WORK_READ_BYTES = 12 * 1048576
const MAX_DOCUMENT_BYTES = 1048576
const SMALL_DOCUMENT_BYTES = 65536
const LARGE_WORK_TABLES: ReadonlySet<TableNames> = new Set<TableNames>([
    "backupPreviewJobs",
    "dashboardCatalogJobs",
    "dashboardConfigurationJobs",
    "dashboardMessageJobs",
    "dashboardStructureJobs",
    "eventDeliveries",
    "scheduleDeliveries",
])
// Where a source the budget left unread starts on the next page: before every row, as no position at all would
const BEGIN: Position = [-1, -1]
const encoder = new TextEncoder()

// The states in which the bot still has to act on a dashboard job or a restore plan. Every dashboard job table and the
// restore plan table must be listed, and every job family stored in a listed table is covered through its state
type DashboardJobTable = Extract<TableNames, `dashboard${string}Jobs`> | "backupPreviewJobs"
const DASHBOARD_JOB_STATES = {
    dashboardConfigurationJobs: ["queued"],
    dashboardMessageJobs: ["queued", "reserved"],
    dashboardMetadataJobs: ["queued"],
    dashboardRoleJobs: ["queued", "configured"],
    dashboardSetupJobs: ["queued"],
    dashboardPrivateAccessJobs: ["queued"],
    backupPreviewJobs: ["queued", "running"],
    dashboardStructureJobs: ["queued"],
    dashboardMcpReadJobs: ["queued"],
    dashboardCatalogJobs: ["queued"],
    dashboardMemberJobs: ["queued"],
    dashboardVerifyJobs: ["queued"],
} as const satisfies { [T in DashboardJobTable]: readonly Doc<T>["state"][] }
// The dashboard worker pass that acts on each job table's rows. Member requests share the configuration table under their own families
const DASHBOARD_JOB_WORK: { [T in DashboardJobTable]: (row: Doc<T>) => ServiceDashboardWork } = {
    dashboardConfigurationJobs: (row) =>
        row.family === "member"
            ? "rolepicker"
            : row.family === "member-showcase"
              ? "showcase"
              : row.family === "member-profile"
                ? "profile"
                : row.family === "member-voice"
                  ? "voice"
                  : row.family === "private-action"
                    ? "private"
                    : "configuration",
    dashboardMessageJobs: () => "messages",
    dashboardMetadataJobs: () => "metadata",
    dashboardRoleJobs: () => "roles",
    dashboardSetupJobs: () => "setup",
    dashboardPrivateAccessJobs: () => "private",
    backupPreviewJobs: () => "preview",
    dashboardStructureJobs: () => "structure",
    dashboardMcpReadJobs: () => "mcp",
    dashboardCatalogJobs: () => "catalog",
    dashboardMemberJobs: () => "members",
    dashboardVerifyJobs: () => "members",
}

type Row = { _creationTime: number; serverId: string } & Record<string, unknown>
type Position = [value: number, creationTime: number]
type Settings = ReturnType<typeof serverSettings>
interface Source {
    readonly kind: ServiceWorkKind
    readonly key: string
    readonly table: TableNames
    readonly index: string
    /** Equality values for the leading index fields */
    readonly prefix: readonly (readonly [string, unknown])[]
    /** The index field after the prefix that orders rows by due time. Without it rows follow creation order */
    readonly order?: string
    readonly min?: number
    /** Rows follow creation order and are all actionable now, with no due time */
    readonly undated?: true
    /** Whether the server's settings let its worker act */
    readonly gate?: (settings: Settings, serverId: string) => Promise<boolean>
    /** Whether the worker's endpoint would act on this row. Each check mirrors that endpoint's selection */
    readonly work?: (ctx: QueryCtx, row: never, now: number, settings: Settings) => boolean | Promise<boolean>
    /** The dashboard worker pass a row needs */
    readonly pass?: (row: never) => ServiceDashboardWork
}
function source<T extends TableNames>(
    spec: Omit<Source, "table" | "work" | "pass"> & {
        table: T
        work?: (ctx: QueryCtx, row: Doc<T>, now: number, settings: Settings) => boolean | Promise<boolean>
        pass?: (row: Doc<T>) => ServiceDashboardWork
    },
): Source {
    return spec as Source
}

// Settings reads shared by every gate in one dispatch
function serverSettings(ctx: QueryCtx) {
    const cache = new Map<string, Promise<unknown>>()
    const once = <A>(key: string, read: () => Promise<A>) => {
        if (!cache.has(key)) cache.set(key, read())
        return cache.get(key) as Promise<A>
    }
    return {
        defcon: (serverId: string) =>
            once(
                `moderation:${serverId}`,
                async () =>
                    (
                        await ctx.db
                            .query("moderationSettings")
                            .withIndex("by_server", (q) => q.eq("serverId", serverId))
                            .unique()
                    )?.config.defcon ?? 3,
            ),
        cleanup: (serverId: string) => once(`cleanup:${serverId}`, () => cleanupSettings(ctx, serverId)),
        events: (serverId: string) => once(`events:${serverId}`, () => eventSettings(ctx, serverId)),
        suggestions: (serverId: string) => once(`suggestions:${serverId}`, () => suggestionSettings(ctx, serverId)),
        roles: (serverId: string) => once(`roles:${serverId}`, () => readRolesSettings(ctx, serverId)),
        boards: (serverId: string) => once(`boards:${serverId}`, () => readBoardSettings(ctx, serverId)),
        lfg: (serverId: string) =>
            once(`lfg:${serverId}`, () =>
                ctx.db
                    .query("lfgSettings")
                    .withIndex("by_server", (q) => q.eq("serverId", serverId))
                    .unique(),
            ),
        once,
    }
}

// Mirrors eventsDelivery list: claimed or dispatched attempts wait, expired attempts age and late reminders close. A due reminder
// is listed only while events are on at DEFCON 3
async function eventDeliveryWork(ctx: QueryCtx, row: Doc<"eventDeliveries">, now: number, settings: Settings) {
    const attempt = row.attemptId ? await ctx.db.get(row.attemptId) : null
    if (attempt && (attempt.outcome !== "pending" || attempt.dispatchedAt !== undefined)) return false
    if (attempt && now >= attempt.dispatchExpiresAt) return true
    if (now >= Math.min(row.dueAt + 300000, row.startsAt)) return true
    return (
        row.dueAt <= now &&
        (await settings.events(row.serverId))?.enabled === true &&
        (await settings.defcon(row.serverId)) === 3
    )
}
// Mirrors eventsWork list: closed occurrences end their work, and open ones wait for their lease and a live event
async function eventPromotionWork(ctx: QueryCtx, row: Doc<"eventOccurrences">, now: number) {
    if (lifecycle({ ...row.date, state: row.state }, now) !== "open") return true
    if ((row.leaseExpiresAt ?? 0) > now) return false
    const event = await ctx.db
        .query("events")
        .withIndex("by_number", (q) => q.eq("serverId", row.serverId).eq("eventNo", row.eventNo))
        .unique()
    return event?.revision === row.revision && !event.forgetting && event.state !== "cancelled"
}
// Mirrors schedulesDelivery list for due deliveries. Deliveries due later need no visit before their time
async function scheduleWork(ctx: QueryCtx, row: Doc<"scheduleDeliveries">, now: number) {
    if (row.dueAt > now || row.nextCheckAt > now || row.claimedAt !== undefined) return false
    const attempt = row.attemptId ? await ctx.db.get(row.attemptId) : null
    return !attempt || (attempt.outcome === "pending" && attempt.dispatchedAt === undefined)
}
// Mirrors reminders work's claim: A claim that never reported becomes uncertain at any level, and a new send waits while the module is off or DEFCON is below 3
const reminderWork = async (ctx: QueryCtx, row: Doc<"reminders">, _now: number, settings: Settings) =>
    row.state === "claimed" ||
    ((await settings.defcon(row.serverId)) === 3 &&
        (await settings.once(`reminderSettings:${row.serverId}`, () => readReminderSettings(ctx, row.serverId)))
            .enabled)
// Mirrors giveaways work's list: A lost claim and a card past its giveaway's end are settled at any level, a cancelled card's edit waits only for DEFCON, and a card post, draw or its
// announcement also waits for the module
async function giveawayWork(ctx: QueryCtx, row: Doc<"giveaways">, now: number, settings: Settings) {
    if (row.phase === "announcing" || row.phase === "cancelling") return true
    if (row.phase === "post" && row.endsAt <= now) return true
    if ((await settings.defcon(row.serverId)) !== 3) return false
    if (row.phase === "cancel") return true
    return (await settings.once(`giveawaySettings:${row.serverId}`, () => readGiveawaySettings(ctx, row.serverId)))
        .enabled
}
const eventsEnabled = async (settings: Settings, serverId: string) =>
    (await settings.events(serverId))?.enabled === true && (await settings.defcon(serverId)) === 3

const dashboardSources = (Object.entries(DASHBOARD_JOB_STATES) as [DashboardJobTable, readonly string[]][]).flatMap(
    ([table, states]) =>
        states.map((state) =>
            source({
                kind: "dashboard",
                key: `${table}.${state}`,
                table,
                index: table === "dashboardCatalogJobs" ? "by_live_state" : "by_state",
                prefix: [["state", state]],
                order: table === "dashboardCatalogJobs" ? "expiresAt" : "createdAt",
                undated: true,
                // A claimed voice change is never repeated. Configuration claims become eligible again at lease expiry
                work: (_ctx, row, now) =>
                    row.expiresAt > now &&
                    (!("leaseExpiresAt" in row) || (row.leaseExpiresAt ?? 0) <= now) &&
                    (!("family" in row) || row.family !== "member-voice" || row.claimedAt === undefined),
                pass: DASHBOARD_JOB_WORK[table] as (row: Doc<DashboardJobTable>) => ServiceDashboardWork,
            }),
        ),
)
const WORK_SOURCES: readonly Source[] = [
    ...dashboardSources,
    // A restore from chat that ended for lack of progress still owes the owner its outcome, which its expiry marked
    source({
        kind: "dashboard",
        key: "backupPreviewJobs.outcome",
        table: "backupPreviewJobs",
        index: "by_outcome",
        prefix: [["outcomeDue", true]],
        order: "createdAt",
        undated: true,
        pass: () => "preview",
    }),
    // Direct backend writes whose running bot caches must reload at once
    source({
        kind: "dashboard",
        key: "serverRuntimeReloads.due",
        table: "serverRuntimeReloads",
        index: "by_due",
        prefix: [["due", true]],
        undated: true,
        pass: () => "reload",
    }),
    ...(["solved", "redeemed"] as const).map((status) =>
        source({
            kind: "verification",
            key: `verificationLinks.${status}`,
            table: "verificationLinks",
            index: "by_global_ready",
            prefix: [
                ["status", status],
                ["deliveryOutcome", undefined],
            ],
            order: "createdAt",
            undated: true,
            gate: async (settings, serverId) => {
                const config = (await settings.roles(serverId))?.config
                return !!config?.verificationEnabled && (await settings.defcon(serverId)) === 3
            },
        }),
    ),
    ...(["queued", "blocked", "reserved"] as const).map((state) =>
        source({
            kind: "events",
            key: `eventDeliveries.${state}`,
            table: "eventDeliveries",
            index: "by_global_due",
            prefix: [
                ["state", state],
                ["claimedAt", undefined],
            ],
            order: "nextCheckAt",
            work: eventDeliveryWork,
        }),
    ),
    source({
        kind: "events",
        key: "eventOccurrences",
        table: "eventOccurrences",
        index: "by_global_work",
        prefix: [["workActive", true]],
        order: "nextCheckAt",
        gate: eventsEnabled,
        work: eventPromotionWork,
    }),
    // Discussion threads to start on a sent card or to close after the event, as eventsDelivery's threads list selects them
    source({
        kind: "events",
        key: "events.threads",
        table: "events",
        index: "by_global_thread_due",
        prefix: [],
        order: "threadDueAt",
        min: 0,
        gate: eventsEnabled,
    }),
    // Posted cards of repeats that move on to their next date, and of cancelled events, as eventsCard's claim selects them
    source({
        kind: "events",
        key: "events.cards",
        table: "events",
        index: "by_global_card_due",
        prefix: [],
        order: "cardDueAt",
        min: 0,
        work: async (_ctx, row, _now, settings) =>
            (await settings.defcon(row.serverId)) === 3 &&
            (row.state === "cancelled" || (await settings.events(row.serverId))?.enabled === true),
    }),
    // Members to tell by DM that dates they replied to moved or were cancelled, as eventsWork's notice claim selects them
    source({
        kind: "events",
        key: "events.notices",
        table: "events",
        index: "by_global_notice_due",
        prefix: [],
        order: "noticeDueAt",
        min: 0,
        gate: eventsEnabled,
    }),
    source({
        kind: "schedules",
        key: "scheduleDeliveries",
        table: "scheduleDeliveries",
        index: "by_global_discovery",
        prefix: [["active", true]],
        order: "nextCheckAt",
        work: scheduleWork,
    }),
    source({
        kind: "milestones",
        key: "milestoneEnrollments",
        table: "milestoneEnrollments",
        index: "by_global_discovery",
        prefix: [],
        order: "nextCheckAt",
    }),
    source({
        kind: "suggestions",
        key: "suggestions",
        table: "suggestions",
        index: "by_global_work",
        prefix: [["dirty", true]],
        order: "nextCheckAt",
        gate: async (settings, serverId) =>
            (await settings.suggestions(serverId))?.enabled === true && (await settings.defcon(serverId)) === 3,
        work: (_ctx, row, now) => !row.forgetting && (row.historyExpiresAt === undefined || now < row.historyExpiresAt),
    }),
    source({
        kind: "cleanup",
        key: "cleanupPolicies",
        table: "cleanupPolicies",
        index: "by_global_due",
        prefix: [["enabled", true]],
        order: "nextCheckAt",
        gate: async (settings, serverId) =>
            (await settings.cleanup(serverId))?.enabled === true && (await settings.defcon(serverId)) !== 1,
    }),
    source({
        kind: "metadata",
        key: "metadataLogRecords",
        table: "metadataLogRecords",
        index: "by_global_work",
        prefix: [["actionable", true]],
        order: "nextCheckAt",
    }),
    source({
        kind: "levels",
        key: "levelingProfiles",
        table: "levelingProfiles",
        index: "by_global_reward_due",
        prefix: [],
        order: "rewardDueAt",
        min: 0,
    }),
    source({
        kind: "levels",
        key: "levelingSettings",
        table: "levelingSettings",
        index: "by_sweep",
        prefix: [["sweepPending", true]],
    }),
    // Members who still get their autoroles, as autoroleWaits' due list selects them. They wait while DEFCON is below 3 or autorole is off
    source({
        kind: "autorole",
        key: "autoroleWaits",
        table: "autoroleWaits",
        index: "by_global_due",
        prefix: [],
        order: "nextCheckAt",
        gate: async (settings, serverId) =>
            (await settings.roles(serverId))?.config.autoroleEnabled === true &&
            (await settings.defcon(serverId)) === 3,
    }),
    // Members whose time to verify is up. Without a gate, since the worker also gives those their time again who could not verify
    source({
        kind: "unverified",
        key: "verificationWaits",
        table: "verificationWaits",
        index: "by_global_due",
        prefix: [],
        order: "kickAt",
    }),
    // Ended grants are removed at every DEFCON level, and a grant with a problem waits for its retry time
    source({
        kind: "temproles",
        key: "temporaryRoleGrants",
        table: "temporaryRoleGrants",
        index: "by_global_due",
        prefix: [],
        order: "nextCheckAt",
    }),
    source({
        kind: "helpdesk",
        key: "helpDeskPosts",
        table: "helpDeskPosts",
        index: "by_global_due",
        prefix: [],
        order: "nudgeAt",
    }),
    source({
        kind: "helpdesk",
        key: "helpDeskSettings",
        table: "helpDeskSettings",
        index: "by_guard_due",
        prefix: [],
        order: "guardDueAt",
        min: 0,
    }),
    // Ticket transcripts are saved when they become due, as ticketsWork's due list selects them
    source({
        kind: "tickets",
        key: "tickets.transcripts",
        table: "tickets",
        index: "by_transcript_due",
        prefix: [],
        order: "transcriptDueAt",
        min: 0,
    }),
    // Open groups close when their time runs out, also while the feature is off
    source({
        kind: "lfg",
        key: "lfgGroups",
        table: "lfgGroups",
        index: "by_global_expiry",
        prefix: [],
        order: "expiresAt",
    }),
    // Full groups with a start time get their room shortly before it, as the lfg worker's rooms list selects them
    source({
        kind: "lfg",
        key: "lfgGroups.rooms",
        table: "lfgGroups",
        index: "by_global_room_due",
        prefix: [],
        order: "roomDueAt",
        min: 0,
        gate: async (settings, serverId) => (await settings.lfg(serverId))?.enabled === true,
    }),
    // New YouTube alerts wait while DEFCON is below 3
    source({
        kind: "youtube",
        key: "youtubeDeliveries",
        table: "youtubeDeliveries",
        index: "by_global_due",
        prefix: [["state", "queued"]],
        order: "nextCheckAt",
        gate: async (settings, serverId) => (await settings.defcon(serverId)) === 3,
    }),
    // New Twitch alerts wait while DEFCON is below 3
    source({
        kind: "twitch",
        key: "twitchDeliveries",
        table: "twitchDeliveries",
        index: "by_global_due",
        prefix: [["state", "queued"]],
        order: "nextCheckAt",
        gate: async (settings, serverId) => (await settings.defcon(serverId)) === 3,
    }),
    // New feed posts wait while DEFCON is below 3
    source({
        kind: "feed",
        key: "feedDeliveries",
        table: "feedDeliveries",
        index: "by_global_due",
        prefix: [["state", "queued"]],
        order: "nextCheckAt",
        gate: async (settings, serverId) => (await settings.defcon(serverId)) === 3,
    }),
    // New board posts wait while the module is off or DEFCON is below 3. Removing a post asked for by its source's deletion or its
    // author waits for nothing
    source({
        kind: "board",
        key: "boardEntries.queued",
        table: "boardEntries",
        index: "by_global_due",
        prefix: [["state", "queued"]],
        order: "nextCheckAt",
        gate: async (settings, serverId) =>
            (await settings.defcon(serverId)) === 3 && Boolean((await settings.boards(serverId))?.enabled),
    }),
    source({
        kind: "board",
        key: "boardEntries.remove",
        table: "boardEntries",
        index: "by_global_due",
        prefix: [["state", "remove"]],
        order: "nextCheckAt",
    }),
    // Reminders come due at their time, so a reminder fires within the dispatcher's delay
    source({
        kind: "reminders",
        key: "reminders",
        table: "reminders",
        index: "by_global_due",
        prefix: [["due", true]],
        order: "nextCheckAt",
        work: reminderWork,
    }),
    // A giveaway's card, its draw at its end time and its card edits
    source({
        kind: "giveaways",
        key: "giveaways",
        table: "giveaways",
        index: "by_global_due",
        prefix: [["due", true]],
        order: "nextCheckAt",
        work: giveawayWork,
    }),
    // A jail whose length ended is released at every DEFCON level, like a timeout that runs out
    source({
        kind: "jail",
        key: "jailRecords",
        table: "jailRecords",
        index: "by_global_due",
        prefix: [["timed", true]],
        order: "nextCheckAt",
    }),
    // Lockdown writes run at every DEFCON level, since lifting one must stay possible. A claimed write due here never reported
    source({
        kind: "lockdown",
        key: "lockdownChannels",
        table: "lockdownChannels",
        index: "by_global_due",
        prefix: [["active", true]],
        order: "nextCheckAt",
    }),
    // Pausing invites and member DMs, or giving them back, which outlives the channels when Fluxer refused it
    source({
        kind: "lockdown",
        key: "lockdowns",
        table: "lockdowns",
        index: "by_toggle_due",
        prefix: [["toggleDue", true]],
        order: "toggleCheckAt",
    }),
]

/** The tables the dispatcher reads, so bot mutations can report the due work their writes create */
export const WORK_TABLES: ReadonlySet<TableNames> = new Set(WORK_SOURCES.map((source) => source.table))
const WORK_SOURCES_BY_TABLE = new Map<TableNames, Source[]>()
const WORK_FIELDS_BY_TABLE = new Map<TableNames, ReadonlySet<string>>()
for (const item of WORK_SOURCES) {
    let list = WORK_SOURCES_BY_TABLE.get(item.table)
    if (!list) {
        list = []
        WORK_SOURCES_BY_TABLE.set(item.table, list)
    }
    list.push(item)
}
for (const [table, list] of WORK_SOURCES_BY_TABLE) {
    const fields = new Set<string>()
    for (const item of list) {
        for (const [field] of item.prefix) fields.add(field)
        if (!item.undated && item.order) fields.add(item.order)
    }
    if (table === "dashboardConfigurationJobs") {
        fields.add("state")
        fields.add("family")
        fields.add("claimedAt")
        fields.add("leaseExpiresAt")
        fields.add("expiresAt")
    }
    WORK_FIELDS_BY_TABLE.set(table, fields)
}

// When a row as written makes its worker due, by the same prefix and order its sources read. A source without a due order
// lists its rows at once. Gates and work checks are left to the dispatch, so a reported time can only be early
export function rowDueAt(table: TableNames, row: Record<string, unknown>, now: number): number | undefined {
    // The claim response arms the dispatcher even when there is no further work signal
    if (table === "dashboardConfigurationJobs" && row.state === "queued") {
        if (row.family === "member-voice" && row.claimedAt !== undefined) return undefined
        if (typeof row.leaseExpiresAt === "number" && row.leaseExpiresAt > now)
            return typeof row.expiresAt === "number" && row.leaseExpiresAt < row.expiresAt
                ? row.leaseExpiresAt
                : undefined
    }
    const sources = WORK_SOURCES_BY_TABLE.get(table)
    if (!sources) return undefined
    let earliest: number | undefined
    for (const source of sources) {
        if (!source.prefix.every(([field, value]) => row[field] === value)) continue
        const at = !source.undated && source.order ? row[source.order] : now
        if (typeof at !== "number" || (source.min !== undefined && at < source.min)) continue
        earliest = Math.min(earliest ?? at, at)
    }
    return earliest
}

/**
 * Evaluates a partial patch against a work table without reading the stored row when possible.
 * Returns "unchanged" if the patch touches no work-scheduling field, "inspect" if the stored row must be read,
 * or the exact due timestamp (or undefined) when the patch determines it directly
 */
export function patchDueAt(
    table: TableNames,
    patch: Record<string, unknown>,
    now: number,
): "unchanged" | "inspect" | number | undefined {
    const fields = WORK_FIELDS_BY_TABLE.get(table)
    if (!fields) return "unchanged"
    let touched = false
    for (const key of Object.keys(patch)) {
        if (fields.has(key)) {
            touched = true
            break
        }
    }
    if (!touched) return "unchanged"
    // If every scheduling field for this table is present in the patch, compute dueAt directly with zero db.get
    let complete = true
    for (const field of fields) {
        if (!(field in patch)) {
            complete = false
            break
        }
    }
    if (complete) return rowDueAt(table, patch, now)
    // If a patch explicitly clears every source's required prefix, the row cannot be due
    const sources = WORK_SOURCES_BY_TABLE.get(table)
    if (
        table !== "dashboardConfigurationJobs" &&
        sources &&
        sources.every((source) => source.prefix.some(([field, value]) => field in patch && patch[field] !== value))
    )
        return undefined
    return "inspect"
}

type Range = {
    eq(field: string, value: unknown): Range
    gt(field: string, value: unknown): Range
    gte(field: string, value: unknown): Range
    lte(field: string, value: unknown): Range
}
type Rows = {
    withIndex(
        index: string,
        range: (q: Range) => Range,
    ): { take(count: number): Promise<Row[]>; first(): Promise<Row | null> }
}
// Reads at most limit rows of one source in index order, continuing after a position. Each read is one bounded index range
async function scan(ctx: QueryCtx, source: Source, now: number, after: Position | undefined, limit: number) {
    const rows = ctx.db.query(source.table) as unknown as Rows,
        field = source.order
    const prefix = (q: Range) => source.prefix.reduce((range, [name, value]) => range.eq(name, value), q)
    // Catalog snapshots can be large and remain queued until retention. Skip expired rows even on a resumed scan
    const catalog = source.table === "dashboardCatalogJobs"
    if (catalog && after && after[0] <= now) after = undefined
    const page: Row[] = []
    if (after && field)
        page.push(
            ...(await rows
                .withIndex(source.index, (q) => prefix(q).eq(field, after[0]).gt("_creationTime", after[1]))
                .take(limit)),
        )
    if (page.length < limit)
        page.push(
            ...(await rows
                .withIndex(source.index, (q) => {
                    const range = prefix(q)
                    if (!field) return after ? range.gt("_creationTime", after[1]) : range
                    if (catalog && !after) return range.gt(field, now)
                    const from = after
                        ? range.gt(field, after[0])
                        : source.min !== undefined
                          ? range.gte(field, source.min)
                          : range
                    return source.undated ? from : from.lte(field, now)
                })
                .take(limit - page.length)),
        )
    return page
}

function positions(cursor: string | null): Partial<Record<string, Position>> {
    if (cursor === null) return {}
    let value: unknown
    try {
        value = JSON.parse(cursor)
    } catch {
        fail(400, "Invalid work cursor")
    }
    if (value === null || typeof value !== "object" || Array.isArray(value)) fail(400, "Invalid work cursor")
    const keys = new Set(WORK_SOURCES.map((source) => source.key))
    for (const [key, position] of Object.entries(value)) {
        if (!keys.has(key) || !Array.isArray(position) || position.length !== 2 || !position.every(Number.isFinite))
            fail(400, "Invalid work cursor")
    }
    return value as Record<string, Position>
}

// Which servers have work for each bot worker now. Every source is a bounded read of a global index in due order, so idle
// servers cost nothing. Only active installations, or the configured server in single mode, are reported. A source that
// filled its page, met a full kind or ran out of read budget continues from the cursor on the next call, so rows of servers
// the bot no longer serves cannot hide others. Later pages of a pass read only the sources the cursor names. A held cursor
// from an earlier pass moves each source this read leaves unfinished to the further of the two positions, so the next
// pages go on with both the older backlog and the new work
export async function dueWork(
    ctx: QueryCtx,
    now: number,
    cursor: string | null,
    held: string | null = null,
): Promise<ServiceWork> {
    const after = positions(cursor),
        older = positions(held),
        settings = serverSettings(ctx)
    const served = (serverId: string) => settings.once(`served:${serverId}`, () => isServed(ctx, serverId))
    const kinds = Object.fromEntries(WORK_KINDS.map((kind) => [kind, [] as string[]])) as Record<
        ServiceWorkKind,
        string[]
    >
    const next: Record<string, Position> = {},
        passes: Record<string, Set<ServiceDashboardWork>> = {}
    const note = (source: Source, row: Row) => {
        if (source.pass) (passes[row.serverId] ??= new Set()).add(source.pass(row as never))
    }
    let budget = WORK_READ_BYTES
    for (const source of WORK_SOURCES) {
        const found = kinds[source.kind],
            start = after[source.key]
        if (cursor !== null && !start) continue
        let last = start,
            read = 0,
            cut = false
        const maxDocBytes = LARGE_WORK_TABLES.has(source.table) ? MAX_DOCUMENT_BYTES : SMALL_DOCUMENT_BYTES
        while (read < WORK_ROWS_PER_SOURCE) {
            const chunk = Math.min(WORK_ROWS_PER_SOURCE - read, Math.floor(budget / maxDocBytes))
            // A full kind or a spent budget leaves the rest of this source for the next call
            if (found.length >= WORK_SERVERS_PER_KIND || chunk === 0) {
                cut = true
                break
            }
            const rows = await scan(ctx, source, now, last, chunk)
            for (const row of rows) {
                budget -= encoder.encode(JSON.stringify(row)).length
                if (!found.includes(row.serverId)) {
                    if (found.length >= WORK_SERVERS_PER_KIND) {
                        cut = true
                        break
                    }
                    const gate = source.gate
                    if (
                        (await served(row.serverId)) &&
                        (!gate ||
                            (await settings.once(`${source.key}:${row.serverId}`, () =>
                                gate(settings, row.serverId),
                            ))) &&
                        (!source.work || (await source.work(ctx, row as never, now, settings)))
                    ) {
                        found.push(row.serverId)
                        note(source, row)
                    }
                } else if (source.pass && (!source.work || (await source.work(ctx, row as never, now, settings))))
                    note(source, row)
                last = [source.order ? (row[source.order] as number) : 0, row._creationTime]
                read++
            }
            if (cut || rows.length < chunk) break
        }
        if (cut || read === WORK_ROWS_PER_SOURCE) {
            const position = last ?? BEGIN,
                kept = older[source.key]
            next[source.key] =
                kept && (kept[0] > position[0] || (kept[0] === position[0] && kept[1] > position[1])) ? kept : position
        }
    }
    // The earliest row that becomes due later, one indexed row per timed source, so the bot can sleep until then.
    // Continuation pages (cursor !== null) skip these 27 reads because page 1 already established nextDueIn
    let nextDueAt: number | undefined
    if (cursor === null) {
        const timedSources = WORK_SOURCES.filter((source) => !source.undated && source.order !== undefined)
        const [leased, ...timedRows] = await Promise.all([
            ctx.db
                .query("dashboardConfigurationJobs")
                .withIndex("by_lease", (q) => q.eq("state", "queued").gt("leaseExpiresAt", now))
                .first(),
            ...timedSources.map((source) => {
                const field = source.order!
                return (ctx.db.query(source.table) as unknown as Rows)
                    .withIndex(source.index, (q) =>
                        source.prefix.reduce((range, [name, value]) => range.eq(name, value), q).gt(field, now),
                    )
                    .first()
            }),
        ])
        nextDueAt = leased?.leaseExpiresAt
        for (let i = 0; i < timedSources.length; i++) {
            const at = timedRows[i]?.[timedSources[i]!.order!]
            if (typeof at === "number") nextDueAt = Math.min(nextDueAt ?? at, at)
        }
    }
    const dashboard = Object.fromEntries(Object.entries(passes).map(([serverId, found]) => [serverId, [...found]]))
    return {
        kinds,
        ...(Object.keys(dashboard).length ? { dashboard } : {}),
        cursor: Object.keys(next).length ? JSON.stringify(next) : null,
        nextDueIn: nextDueAt === undefined ? null : nextDueAt - now,
    }
}
