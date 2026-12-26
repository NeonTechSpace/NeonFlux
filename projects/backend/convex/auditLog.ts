import { cutText } from "@neonflux/contracts/common"
import { v } from "convex/values"
import { query, type MutationCtx, type QueryCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import type {
    DashboardAuditDetail,
    DashboardAuditEntry,
    DashboardAuditFeature,
    DashboardAuditKind,
    DashboardAuditPage,
    DashboardAuditSource,
    DashboardRequestSubject,
    DashboardTimelineAuditEntry,
    DashboardTimelineCaseEntry,
    DashboardTimelineEntry,
    DashboardTimelinePage,
} from "../dashboard-contracts.js"
import { dashboardSession } from "./dashboard.ts"
import { projectAuditForFluxer, redactAuditChanges, redactAuditEntry, redactSecretString } from "./auditRedactor.ts"
import { metadataEvent } from "./metadataLogsDomain.ts"
import { admitMetadata, type MetadataFallbackDestination } from "./metadataLogsStore.ts"
import { fail, integer, isId, type AuditActor, type LegacyAuditSource } from "./validation.ts"
import { entryName, valueDiff, type ValueChange } from "./valueDiff.ts"
import { ringWork } from "./workSignal.ts"

/** Maps legacy stored audit sources ("website" / "command") to the canonical 6-value taxonomy */
export function normalizeAuditSource(source: LegacyAuditSource): DashboardAuditSource {
    if (source === "website") return "dashboard"
    if (source === "command") return "chat"
    return source
}

export interface RecordAuditOptions {
    /** Whether setting entries automatically mirror to the Fluxer Bot Config route. Default true for kind === "setting" */
    mirror?: boolean
    /** Allow final disable notices when logging or the Bot Config route was just turned off */
    forceEnabled?: boolean
    /** Previous Bot Config destination used for a final disable notice */
    fallbackDestination?: MetadataFallbackDestination
}

// The website audit log. Every setting change records one entry, whether it came from the website or a command, and so do
// a member's deletions of their own data. Entries are kept for 180 days, long enough to look back on a change months later, and
// pruned by the retention chain
export const AUDIT_RETENTION_MS = 180 * 86400000
const AUDIT_PAGE_SIZE = 25
const AUDIT_BATCH = 256,
    SUMMARY_LIMIT = 500,
    CHANGES_SHOWN = 8
// A detail value is cut after this many UTF-16 code units, more than any single Fluxer text field holds, so only pasted bulk
// text is shortened. One entry's detail stays under this many bytes of JSON, below Convex's 1 MiB document limit, and within
// Convex's 8,192 values per array, and rows past either are only counted
const DETAIL_VALUE_LIMIT = 8000,
    DETAIL_BYTES = 512 * 1024,
    DETAIL_ROWS = 8192

const clip = (value: string, limit: number) => (value.length > limit ? `${cutText(value, limit - 1)}…` : value)
const record = (value: unknown): Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const cut = (value: unknown) =>
    typeof value === "string" && value.length > DETAIL_VALUE_LIMIT ? cutText(value, DETAIL_VALUE_LIMIT) : value
/** The stored rows of a detail within its limits, and how many rows did not fit */
function detailRows(changes: readonly ValueChange[]) {
    const rows: DashboardAuditDetail["changes"] = []
    let bytes = 0
    for (const change of changes) {
        const long = [change.before, change.after].filter((x) => typeof x === "string" && x.length > DETAIL_VALUE_LIMIT)
        const row = {
            path: clip(change.path, 500),
            ...("before" in change ? { before: cut(change.before) } : {}),
            ...("after" in change ? { after: cut(change.after) } : {}),
            ...(long.length ? { cut: Math.max(...long.map((x) => (x as string).length)) } : {}),
        }
        const size = new TextEncoder().encode(JSON.stringify(row)).length
        if (bytes + size > DETAIL_BYTES || rows.length === DETAIL_ROWS) break
        bytes += size
        rows.push(row)
    }
    return { rows, more: changes.length - rows.length }
}

/**
 * Records one entry. Runs Tier A redaction before writing auditLogEntries and auditLogChanges, and when kind === "setting"
 * and mirroring is enabled, atomically admits a redacted rich Bot Config embed and wakes delivery only if admitted
 */
export async function recordAudit(
    ctx: MutationCtx,
    serverId: string,
    actor: AuditActor,
    entry: {
        kind: DashboardAuditKind
        feature: DashboardAuditFeature
        setting: string
        summary: string
        changes?: readonly ValueChange[]
    },
    options?: RecordAuditOptions,
) {
    const now = Date.now(),
        expiresAt = now + AUDIT_RETENTION_MS,
        source = normalizeAuditSource(actor.source),
        redacted = redactAuditEntry(entry),
        // Only setting changes keep values. A private data view, a member's deletion and an export never do
        detail = redacted.kind === "setting" && redacted.changes?.length ? detailRows(redacted.changes) : undefined
    const entryId = await ctx.db.insert("auditLogEntries", {
        serverId,
        kind: redacted.kind,
        source,
        actorId: actor.userId,
        ...(actor.name ? { actorName: clip(actor.name, 100) } : {}),
        feature: redacted.feature,
        setting: clip(redacted.setting, 100),
        summary: clip(redacted.summary, SUMMARY_LIMIT),
        ...(detail ? { detail: true as const } : {}),
        createdAt: now,
        expiresAt,
    })
    if (detail)
        await ctx.db.insert("auditLogChanges", {
            serverId,
            entryId,
            changes: detail.rows,
            ...(detail.more ? { more: detail.more } : {}),
            expiresAt,
        })
    if (redacted.kind === "setting" && redacted.feature !== "private-data" && options?.mirror !== false) {
        const fluxer = projectAuditForFluxer(redacted)
        const admitted = await admitMetadata(
            ctx,
            serverId,
            metadataEvent(
                {
                    category: "settings",
                    type: "settings-change",
                    source: { kind: "audit-entry", entryId: String(entryId) },
                    observedAt: now,
                    actor:
                        source !== "system" && isId(actor.userId)
                            ? { kind: "configuration", userId: actor.userId }
                            : { kind: "unknown" },
                    resourceIds: [],
                    changedFields: [],
                    count: 1,
                    outcome: "accepted",
                    details: {
                        feature: redacted.feature,
                        setting: fluxer.setting,
                        source,
                        ...(actor.name ? { actorName: clip(actor.name, 100) } : {}),
                        summary: fluxer.summary,
                        ...(fluxer.changes.length ? { changes: fluxer.changes } : {}),
                        ...(fluxer.moreChanges ? { moreChanges: fluxer.moreChanges } : {}),
                    },
                },
                true,
            ),
            options?.forceEnabled ?? false,
            options?.fallbackDestination,
        )
        if (admitted.admitted) await ringWork(ctx)
    }
    return entryId
}

/** Emits a single coalesced Bot Config summary card for multi-item bursts such as preset applies and backup restores */
export async function emitCoalescedConfigLog(
    ctx: MutationCtx,
    serverId: string,
    input: {
        source: "preset" | "backup"
        actor: AuditActor
        sourceMeta: { kind: "preset"; presetId: string; key: string } | { kind: "backup-restore"; planId: string }
        feature: DashboardAuditFeature
        setting: string
        summary: string
        changes?: readonly ValueChange[]
    },
) {
    const now = Date.now(),
        redacted = redactAuditEntry({
            kind: "setting",
            feature: input.feature,
            setting: input.setting,
            summary: input.summary,
            ...(input.changes ? { changes: input.changes } : {}),
        }),
        fluxer = projectAuditForFluxer(redacted)
    const admitted = await admitMetadata(
        ctx,
        serverId,
        metadataEvent(
            {
                category: "settings",
                type: "settings-change",
                source: input.sourceMeta,
                observedAt: now,
                actor: isId(input.actor.userId)
                    ? { kind: "configuration", userId: input.actor.userId }
                    : { kind: "unknown" },
                resourceIds: [],
                changedFields: [],
                count: 1,
                outcome: "accepted",
                details: {
                    feature: redacted.feature,
                    setting: fluxer.setting,
                    source: input.source,
                    ...(input.actor.name ? { actorName: clip(input.actor.name, 100) } : {}),
                    summary: fluxer.summary,
                    ...(fluxer.changes.length ? { changes: fluxer.changes } : {}),
                    ...(fluxer.moreChanges ? { moreChanges: fluxer.moreChanges } : {}),
                },
            },
            true,
        ),
    )
    if (admitted.admitted) await ringWork(ctx)
    return admitted
}

// Bookkeeping that changes with every save and says nothing about the setting itself, and the fields of a stored document that
// name it and its server
const BOOKKEEPING = new Set([
    "revision",
    "configRevision",
    "dashboardRevision",
    "updatedAt",
    "updatedBy",
    "createdAt",
    "expiresAt",
    "activatedAt",
    "observedAt",
    "result",
    "jobs",
    "_id",
    "_creationTime",
    "serverId",
])
// The field that names an item of a list, such as a rule's name or a policy's channel. Drafts and templates, and custom commands and
// autoresponders, may share a name, so their kind is part of it
const IDENTITY = [
    "giveawayNo",
    "suggestionNo",
    "postNo",
    "youtubeChannelId",
    "twitchChannelId",
    "accountId",
    "userId:roleId",
    "kind:name",
    "categoryName",
    "name",
    "kind",
    "route",
    "category",
    "eventType",
    "channelId",
    "userId",
    "roleId",
    "eventNo",
    "scheduleNo",
]

function shown(value: unknown): string | undefined {
    if (value === undefined || value === null) return "none"
    if (typeof value === "boolean") return value ? "on" : "off"
    if (typeof value === "number") return String(value)
    if (typeof value === "string" && value.length <= 40) return value || "empty"
    return undefined
}
// An absent value, such as a nickname reset to none, leaves no entry, so it reads as none beside any value or nested settings
function flatten(value: unknown, path: string, out: Map<string, unknown>) {
    if (value === null || value === undefined) return
    if (typeof value === "object" && !Array.isArray(value)) {
        for (const [key, child] of Object.entries(value))
            if (!BOOKKEEPING.has(key)) flatten(child, path ? `${path}.${key}` : key, out)
    } else out.set(path, value)
}
const plain = (value: unknown) => {
    const out = new Map<string, unknown>()
    flatten(value, "", out)
    return JSON.stringify([...out].sort(([a], [b]) => a.localeCompare(b)))
}
function identity(row: unknown) {
    const value = IDENTITY.map((key) => entryName(row, key)).find((item) => item !== undefined)
    return value === undefined ? undefined : clip(String(value), 40)
}
function listChanges(label: string, before: unknown[], after: unknown[]): string[] {
    if (![...before, ...after].every((row) => identity(row) !== undefined)) {
        if (plain(before) === plain(after)) return []
        return [
            before.length === after.length ? `${label} changed` : `${label}: ${before.length} → ${after.length} items`,
        ]
    }
    const old = new Map(before.map((row) => [identity(row)!, row])),
        next = new Map(after.map((row) => [identity(row)!, row]))
    return [
        ...[...next.keys()].filter((key) => !old.has(key)).map((key) => `${label}: added ${key}`),
        ...[...old.keys()].filter((key) => !next.has(key)).map((key) => `${label}: removed ${key}`),
        ...[...next.keys()]
            .filter((key) => old.has(key) && plain(old.get(key)) !== plain(next.get(key)))
            .map((key) => `${label}: changed ${key}`),
    ]
}

/** A short before and after summary of two reads of the same settings, such as "enabled: off → on; rules: added spam" */
export function describeChange(before: unknown, after: unknown): string {
    const old = new Map<string, unknown>(),
        next = new Map<string, unknown>(),
        changes: string[] = []
    flatten(before, "", old)
    flatten(after, "", next)
    for (const path of new Set([...old.keys(), ...next.keys()])) {
        const a = old.get(path),
            b = next.get(path),
            label = path.replace(/^settings\./, "")
        if (JSON.stringify(a) === JSON.stringify(b)) continue
        if (Array.isArray(a) || Array.isArray(b)) {
            changes.push(...listChanges(label, Array.isArray(a) ? a : [], Array.isArray(b) ? b : []))
            continue
        }
        const from = shown(a),
            to = shown(b)
        changes.push(from !== undefined && to !== undefined ? `${label}: ${from} → ${to}` : `${label} changed`)
    }
    if (!changes.length) return "Saved"
    const listed = changes.slice(0, CHANGES_SHOWN).join("; ")
    return changes.length > CHANGES_SHOWN ? `${listed}; and ${changes.length - CHANGES_SHOWN} more` : listed
}

// A setting read without its bookkeeping, so only the setting itself is compared
function settingOnly(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(settingOnly)
    if (value === null || typeof value !== "object") return value
    return Object.fromEntries(
        Object.entries(value)
            .filter(([key]) => !BOOKKEEPING.has(key))
            .map(([key, child]) => [key, settingOnly(child)]),
    )
}
/** Every changed value of two reads of the same settings, with list entries named like the summary names them */
export const auditChanges = (before: unknown, after: unknown): ValueChange[] =>
    valueDiff(settingOnly(before), settingOnly(after), IDENTITY).map((change) => ({
        ...change,
        path: change.path.replace(/^settings\./, ""),
    }))

/** The item an operation names, such as a rule's name. A member comes last, and only when the reader may know who it was */
function operationItem(op: Record<string, unknown>, members: boolean) {
    const named = { ...record(op.definition), ...record(op.rule), ...op }
    return [
        "youtubeChannelId",
        "twitchChannelId",
        "accountId",
        "name",
        "categoryName",
        "route",
        "kind",
        "channelId",
        "eventNo",
        "scheduleNo",
        "giveawayNo",
        "suggestionNo",
        "postNo",
        ...(members ? ["userId"] : []),
    ]
        .map((key) => named[key])
        .find(
            (item): item is string | number =>
                typeof item === "number" || (typeof item === "string" && item.length > 0 && item.length <= 40),
        )
}
/** The operation's type and the item it names, such as "rule-update spam" */
export function operationLabel(operation: unknown, members = true): string {
    const op = record(operation)
    if (op.operation !== undefined) return operationLabel(op.operation, members)
    const target = operationItem(op, members)
    return [typeof op.type === "string" ? op.type : "change", ...(target === undefined ? [] : [String(target)])].join(
        " ",
    )
}
/** What a request was about, for a list that every manager reads */
export function requestSubject(operation: unknown): DashboardRequestSubject {
    const op = record(operation)
    if (op.operation !== undefined) return requestSubject(op.operation)
    const item = operationItem(op, false),
        fields = Object.keys(record(op.patch))
    return {
        type: typeof op.type === "string" ? op.type : "change",
        ...(item === undefined ? {} : { item }),
        ...(fields.length ? { fields } : {}),
    }
}

// Operations whose effect lives outside the stored snapshot (such as Fluxer role order or an explicit reset) still record an entry
const EXPLICIT_AUDIT_FEATURES = new Set<DashboardAuditFeature>(["memberlist"])
const EXPLICIT_AUDIT_OPERATIONS = new Set(["reset", "reset-server", "reset-member", "adjust", "restore"])

function operationType(operation: unknown): string | undefined {
    const op = record(operation)
    if (op.operation !== undefined) return operationType(op.operation)
    return typeof op.type === "string" ? op.type : undefined
}

/** Reads the settings before and after a change and records what changed. A duplicate source or unchanged save records nothing */
export async function auditedChange<T>(
    ctx: MutationCtx,
    serverId: string,
    actor: AuditActor,
    feature: DashboardAuditFeature,
    operation: unknown,
    read: () => Promise<unknown>,
    apply: () => Promise<T>,
    options?: RecordAuditOptions,
): Promise<T> {
    const before = await read(),
        result = await apply()
    if (record(result).duplicate !== true) {
        const after = await read(),
            changes = auditChanges(before, after),
            type = operationType(operation)
        if (
            changes.length > 0 ||
            EXPLICIT_AUDIT_FEATURES.has(feature) ||
            (type !== undefined && EXPLICIT_AUDIT_OPERATIONS.has(type))
        )
            await recordAudit(
                ctx,
                serverId,
                actor,
                {
                    kind: "setting",
                    feature,
                    // Every manager reads the log, and who lost their staff rights is only for staff
                    setting: operationLabel(operation, feature !== "rights"),
                    summary: describeChange(before, after),
                    changes,
                },
                options,
            )
    }
    return result
}

function maskLegacyPrivateSummary(row: Doc<"auditLogEntries">): string {
    const scrubbed = redactSecretString(row.summary)
    if (row.kind !== "private-data-viewed") return scrubbed
    if (/\bMember\s+\d+\b/i.test(scrubbed)) {
        if (row.setting === "Member history") return "Viewed member history"
        if (/^Case\s+\d+$/i.test(row.setting)) return "Viewed case details"
        return "Viewed private details"
    }
    return scrubbed
}

/** What an entry changed. Entries on staff rights named the member before the log left that out */
export const publicAuditSetting = (row: Doc<"auditLogEntries">) =>
    row.feature === "rights" ? row.setting.replace(/^clear \d+$/, "clear") : redactSecretString(row.setting)

function publicAuditEntry(row: Doc<"auditLogEntries">): DashboardAuditEntry {
    return {
        id: row._id,
        kind: row.kind,
        source: normalizeAuditSource(row.source),
        actorId: row.actorId,
        ...(row.actorName ? { actorName: row.actorName } : {}),
        feature: row.feature as DashboardAuditFeature,
        setting: publicAuditSetting(row),
        summary: maskLegacyPrivateSummary(row),
        ...(row.detail ? { detail: true as const } : {}),
        createdAt: row.createdAt,
    }
}

// Server managers read the log newest first, one page of 25 at a time, optionally for one feature
export const page = query({
    args: {
        sessionToken: v.string(),
        serverId: v.string(),
        feature: v.optional(v.string()),
        cursor: v.union(v.string(), v.null()),
    },
    handler: async (ctx, { sessionToken, serverId, feature, cursor }): Promise<DashboardAuditPage> => {
        await dashboardSession(ctx, sessionToken, serverId)
        if (feature !== undefined && !/^[a-z-]{1,32}$/.test(feature)) fail(400, "Invalid audit feature")
        const rows =
            feature === undefined
                ? ctx.db.query("auditLogEntries").withIndex("by_server", (q) => q.eq("serverId", serverId))
                : ctx.db
                      .query("auditLogEntries")
                      .withIndex("by_server_feature", (q) => q.eq("serverId", serverId).eq("feature", feature))
        const result = await rows.order("desc").paginate({ numItems: AUDIT_PAGE_SIZE, cursor })
        return {
            serverId,
            entries: result.page.map(publicAuditEntry),
            nextCursor: result.isDone ? null : result.continueCursor,
        }
    },
})

const VALID_AUDIT_SOURCES = new Set<string>(["dashboard", "chat", "mcp", "preset", "backup", "system"])
const TIMELINE_SCAN_LIMIT = 64
const TIMELINE_MAX_CHUNKS = 4

interface TimelineCursor {
    /** The last audit entry read: Its time, its ID and when it was stored, which tells entries of one moment apart */
    a?: { t: number; id: string; at?: number }
    c?: { t: number; no: number }
}

function parseTimelineCursor(raw: string | null): TimelineCursor {
    if (raw === null) return {}
    if (raw.length > 512) fail(400, "Invalid timeline cursor")
    try {
        const parsed = JSON.parse(raw) as unknown
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) fail(400, "Invalid timeline cursor")
        const obj = parsed as Record<string, unknown>
        const out: TimelineCursor = {}
        if (obj.a !== undefined) {
            if (
                typeof obj.a !== "object" ||
                obj.a === null ||
                typeof (obj.a as Record<string, unknown>).t !== "number" ||
                !Number.isSafeInteger((obj.a as Record<string, unknown>).t) ||
                typeof (obj.a as Record<string, unknown>).id !== "string"
            )
                fail(400, "Invalid timeline cursor")
            out.a = {
                t: (obj.a as { t: number }).t,
                id: (obj.a as { id: string }).id,
                ...(typeof (obj.a as { at?: unknown }).at === "number" ? { at: (obj.a as { at: number }).at } : {}),
            }
        }
        if (obj.c !== undefined) {
            if (
                typeof obj.c !== "object" ||
                obj.c === null ||
                typeof (obj.c as Record<string, unknown>).t !== "number" ||
                !Number.isSafeInteger((obj.c as Record<string, unknown>).t) ||
                typeof (obj.c as Record<string, unknown>).no !== "number" ||
                !Number.isSafeInteger((obj.c as Record<string, unknown>).no)
            )
                fail(400, "Invalid timeline cursor")
            out.c = {
                t: (obj.c as { t: number }).t,
                no: (obj.c as { no: number }).no,
            }
        }
        return out
    } catch {
        fail(400, "Invalid timeline cursor")
    }
}

function formatModerationActionLabel(action: string): string {
    return action ? `${action[0]!.toUpperCase()}${action.slice(1)}` : "Action"
}

/** Strictly masked moderation case projection for the reactive timeline: never emits targetId, reason, ruleName or incident */
function maskedTimelineCase(row: Doc<"moderationCases">): DashboardTimelineCaseEntry {
    const label = formatModerationActionLabel(row.action)
    const note = row.erased ? "Erased by owner" : "Private details hidden"
    return {
        kind: "moderation-case",
        stream: "moderation",
        id: `case:${row.caseNo}`,
        caseNo: row.caseNo,
        action: row.action,
        origin: row.origin,
        outcome: row.outcome,
        ...(row.actorId ? { actorId: row.actorId } : {}),
        createdAt: row.createdAt,
        erased: row.erased,
        voided: row.voided,
        masked: true,
        summary: `Case #${row.caseNo} · ${label} (${row.origin}): ${note}`,
    }
}

/**
 * The next entries after a cursor, newest first. A change of many settings stores all its entries with one time, so entries of the
 * cursor's own time go on by when they were stored, and then come the ones before that time
 */
async function readAuditEntries(
    ctx: QueryCtx,
    serverId: string,
    feature: string | undefined,
    after: TimelineCursor["a"],
) {
    const entries = () => ctx.db.query("auditLogEntries")
    if (!after)
        return feature === undefined
            ? entries()
                  .withIndex("by_server_created", (q) => q.eq("serverId", serverId))
                  .order("desc")
                  .take(TIMELINE_SCAN_LIMIT)
            : entries()
                  .withIndex("by_server_feature_created", (q) => q.eq("serverId", serverId).eq("feature", feature))
                  .order("desc")
                  .take(TIMELINE_SCAN_LIMIT)
    const id = after.at === undefined ? ctx.db.normalizeId("auditLogEntries", after.id) : null,
        // A page opened before cursors held it reads it from the entry
        at = after.at ?? (id ? (await ctx.db.get(id))?._creationTime : undefined) ?? 0
    const tied = await (
        feature === undefined
            ? entries().withIndex("by_server_created", (q) =>
                  q.eq("serverId", serverId).eq("createdAt", after.t).lt("_creationTime", at),
              )
            : entries().withIndex("by_server_feature_created", (q) =>
                  q.eq("serverId", serverId).eq("feature", feature).eq("createdAt", after.t).lt("_creationTime", at),
              )
    )
        .order("desc")
        .take(TIMELINE_SCAN_LIMIT)
    if (tied.length === TIMELINE_SCAN_LIMIT) return tied
    const older = await (
        feature === undefined
            ? entries().withIndex("by_server_created", (q) => q.eq("serverId", serverId).lt("createdAt", after.t))
            : entries().withIndex("by_server_feature_created", (q) =>
                  q.eq("serverId", serverId).eq("feature", feature).lt("createdAt", after.t),
              )
    )
        .order("desc")
        .take(TIMELINE_SCAN_LIMIT - tied.length)
    return [...tied, ...older]
}

/**
 * Reactive unified dashboard timeline: K-way merges auditLogEntries and strictly masked moderationCases newest-first
 * with bounded reads and composite cursor pagination. Unmasking happens only through bot-verified privateData.view
 */
export const timeline = query({
    args: {
        sessionToken: v.string(),
        serverId: v.string(),
        stream: v.optional(
            v.union(v.literal("all"), v.literal("config"), v.literal("moderation"), v.literal("governance")),
        ),
        source: v.optional(v.string()),
        feature: v.optional(v.string()),
        /** Entries from before this time. A cursor already lies before it */
        until: v.optional(v.number()),
        cursor: v.union(v.string(), v.null()),
    },
    handler: async (
        ctx,
        { sessionToken, serverId, stream = "all", source, feature, until, cursor },
    ): Promise<DashboardTimelinePage> => {
        await dashboardSession(ctx, sessionToken, serverId)
        if (feature !== undefined && !/^[a-z-]{1,32}$/.test(feature)) fail(400, "Invalid audit feature")
        if (source !== undefined && !VALID_AUDIT_SOURCES.has(source)) fail(400, "Invalid audit source")
        const cur: TimelineCursor =
            cursor === null && until !== undefined
                ? {
                      a: { t: integer(until, 1, Number.MAX_SAFE_INTEGER) - 1, id: "", at: Number.MAX_SAFE_INTEGER },
                      c: { t: until - 1, no: Number.MAX_SAFE_INTEGER },
                  }
                : parseTimelineCursor(cursor)
        const wantAudit = stream !== "moderation"
        const wantCases =
            (stream === "all" || stream === "moderation") &&
            (feature === undefined || feature === "moderation") &&
            (source === undefined || source === "chat" || source === "system")

        const auditItems: Array<{
            entry: DashboardTimelineAuditEntry
            cursorKey: NonNullable<TimelineCursor["a"]>
        }> = []
        let auditHasMore = false
        let auditExhausted = !wantAudit
        let auditScanCursor = cur.a
        if (wantAudit) {
            let exhausted = false
            for (
                let chunk = 0;
                chunk < TIMELINE_MAX_CHUNKS && auditItems.length <= AUDIT_PAGE_SIZE && !exhausted;
                chunk++
            ) {
                const rawAudit = await readAuditEntries(ctx, serverId, feature, auditScanCursor)
                if (rawAudit.length < TIMELINE_SCAN_LIMIT) exhausted = true
                let progressed = false
                for (const row of rawAudit) {
                    progressed = true
                    auditScanCursor = { t: row.createdAt, id: String(row._id), at: row._creationTime }
                    const rowStream: "config" | "governance" = row.kind === "setting" ? "config" : "governance"
                    if (stream !== "all" && rowStream !== stream) continue
                    const normalizedSource = normalizeAuditSource(row.source)
                    if (source !== undefined && normalizedSource !== source) continue
                    auditItems.push({
                        entry: { ...publicAuditEntry(row), stream: rowStream },
                        cursorKey: auditScanCursor,
                    })
                    if (auditItems.length > AUDIT_PAGE_SIZE) break
                }
                if (!progressed) exhausted = true
            }
            auditExhausted = exhausted
            auditHasMore = auditItems.length > AUDIT_PAGE_SIZE || !exhausted
        }

        const caseItems: Array<{ entry: DashboardTimelineCaseEntry; cursorKey: { t: number; no: number } }> = []
        let casesHasMore = false
        let casesExhausted = !wantCases
        let caseScanCursor = cur.c
        if (wantCases) {
            let exhausted = false
            for (
                let chunk = 0;
                chunk < TIMELINE_MAX_CHUNKS && caseItems.length <= AUDIT_PAGE_SIZE && !exhausted;
                chunk++
            ) {
                const rawCases = caseScanCursor
                    ? await ctx.db
                          .query("moderationCases")
                          .withIndex("by_server_created", (q) =>
                              q.eq("serverId", serverId).lte("createdAt", caseScanCursor!.t),
                          )
                          .order("desc")
                          .take(TIMELINE_SCAN_LIMIT)
                    : await ctx.db
                          .query("moderationCases")
                          .withIndex("by_server_created", (q) => q.eq("serverId", serverId))
                          .order("desc")
                          .take(TIMELINE_SCAN_LIMIT)
                if (rawCases.length < TIMELINE_SCAN_LIMIT) exhausted = true
                const sortedCases = [...rawCases].sort((a, b) =>
                    b.createdAt !== a.createdAt ? b.createdAt - a.createdAt : b.caseNo - a.caseNo,
                )
                let progressed = false
                for (const row of sortedCases) {
                    if (
                        caseScanCursor &&
                        (row.createdAt > caseScanCursor.t ||
                            (row.createdAt === caseScanCursor.t && row.caseNo >= caseScanCursor.no))
                    )
                        continue
                    progressed = true
                    caseScanCursor = { t: row.createdAt, no: row.caseNo }
                    const caseSource: DashboardAuditSource = row.origin === "manual" ? "chat" : "system"
                    if (source !== undefined && caseSource !== source) continue
                    caseItems.push({
                        entry: maskedTimelineCase(row),
                        cursorKey: { t: row.createdAt, no: row.caseNo },
                    })
                    if (caseItems.length > AUDIT_PAGE_SIZE) break
                }
                if (!progressed) exhausted = true
            }
            casesExhausted = exhausted
            casesHasMore = caseItems.length > AUDIT_PAGE_SIZE || !exhausted
        }

        const merged: DashboardTimelineEntry[] = []
        let ai = 0,
            ci = 0
        let lastAuditCursor = cur.a,
            lastCaseCursor = cur.c
        while (merged.length < AUDIT_PAGE_SIZE && (ai < auditItems.length || ci < caseItems.length)) {
            const nextAudit = auditItems[ai],
                nextCase = caseItems[ci]
            // Never emit an entry from one stream that is older than the unscanned watermark of the other stream
            if (
                nextAudit === undefined &&
                nextCase !== undefined &&
                wantAudit &&
                !auditExhausted &&
                auditScanCursor &&
                nextCase.entry.createdAt <= auditScanCursor.t
            )
                break
            if (
                nextCase === undefined &&
                nextAudit !== undefined &&
                wantCases &&
                !casesExhausted &&
                caseScanCursor &&
                nextAudit.entry.createdAt < caseScanCursor.t
            )
                break
            const pickAudit =
                nextAudit !== undefined &&
                (nextCase === undefined || nextAudit.entry.createdAt >= nextCase.entry.createdAt)
            if (pickAudit) {
                merged.push(nextAudit.entry)
                lastAuditCursor = nextAudit.cursorKey
                ai++
            } else if (nextCase) {
                merged.push(nextCase.entry)
                lastCaseCursor = nextCase.cursorKey
                ci++
            }
        }
        if (wantAudit && ai === auditItems.length && !auditExhausted && auditScanCursor)
            lastAuditCursor = auditScanCursor
        if (wantCases && ci === caseItems.length && !casesExhausted && caseScanCursor) lastCaseCursor = caseScanCursor

        const hasMore = ai < auditItems.length || ci < caseItems.length || auditHasMore || casesHasMore
        const nextCursorObj: TimelineCursor = {
            ...(lastAuditCursor ? { a: lastAuditCursor } : {}),
            ...(lastCaseCursor ? { c: lastCaseCursor } : {}),
        }
        const nextCursor =
            hasMore && (nextCursorObj.a !== undefined || nextCursorObj.c !== undefined)
                ? JSON.stringify(nextCursorObj)
                : null

        return {
            serverId,
            entries: merged,
            nextCursor,
        }
    },
})

export async function readAuditEntryForServer(
    ctx: QueryCtx,
    serverId: string,
    entryId: string,
    options?: { excludePrivate?: boolean | undefined },
): Promise<DashboardAuditDetail | null> {
    const id = ctx.db.normalizeId("auditLogEntries", entryId),
        found = id ? await ctx.db.get(id) : null
    if (!found || found.serverId !== serverId) return null
    if (options?.excludePrivate && (found.kind === "private-data-viewed" || found.feature === "private-data"))
        fail(403, "That audit entry is blocked for AI access")
    if (!found.detail) return null
    const detail = await ctx.db
        .query("auditLogChanges")
        .withIndex("by_entry", (q) => q.eq("entryId", found._id))
        .unique()
    return detail
        ? {
              changes: redactAuditChanges(found.feature as DashboardAuditFeature, found.setting, detail.changes),
              more: detail.more ?? 0,
          }
        : null
}

// The before and after values of one entry, for the managers who read the log
export const entry = query({
    args: { sessionToken: v.string(), serverId: v.string(), entryId: v.string() },
    handler: async (ctx, { sessionToken, serverId, entryId }): Promise<DashboardAuditDetail | null> => {
        await dashboardSession(ctx, sessionToken, serverId)
        return readAuditEntryForServer(ctx, serverId, entryId)
    },
})

export async function cleanupAuditLog(ctx: MutationCtx, now: number) {
    const rows = await ctx.db
        .query("auditLogEntries")
        .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
        .take(AUDIT_BATCH)
    for (const row of rows) await ctx.db.delete(row._id)
    const details = await ctx.db
        .query("auditLogChanges")
        .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
        .take(AUDIT_BATCH)
    for (const row of details) await ctx.db.delete(row._id)
    return { more: rows.length === AUDIT_BATCH || details.length === AUDIT_BATCH }
}
