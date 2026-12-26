import { cutText } from "@neonflux/contracts/common"
import type { MetadataLogsChange } from "@neonflux/contracts/metadata-logs"
import type { DashboardAuditFeature, DashboardAuditKind } from "../dashboard-contracts.js"
import type { ValueChange } from "./valueDiff.ts"

export const REDACTED_VALUE = "[Redacted]"
export const REDACTED_TOKEN = "[Redacted token]"
export const REDACTED_WEBHOOK = "[Redacted webhook URL]"
export const REDACTED_WATCHLIST_REASON = "[Redacted: staff watchlist]"

export const FLUXER_MAX_CHANGES = 8
const FLUXER_VALUE_PREVIEW = 100
const FLUXER_FIELD_MAX = 120
const FLUXER_SUMMARY_MAX = 500

const SECRET_SEGMENTS = new Set([
    "accesstoken",
    "tokenhash",
    "token",
    "secret",
    "hubsecret",
    "webhooksecret",
    "callbacktoken",
    "claimtoken",
    "leasetoken",
    "password",
    "apikey",
    "authorization",
    "cookie",
])

const PROSE_SEGMENTS = new Set([
    "text",
    "content",
    "description",
    "greeting",
    "farewell",
    "answers",
    "cannedresponses",
    "embed",
    "message",
    "template",
    "body",
    "reply",
    "footer",
    "title",
])

const MCP_TOKEN_RE = /\bnf_mcp_[a-z0-9_-]{8,}\b/gi
const WEBHOOK_URL_RE = /https?:\/\/[^\s"'<>]*\/webhooks\/[^\s"'<>]+/gi
const URL_BASIC_AUTH_RE = /(https?:\/\/)([^:@\s"'<>]+):([^@\s"'<>]+)@/gi
const SECRET_QUERY_RE =
    /([?&](?:token|key|secret|sig|signature|access_token|client_secret|apikey|api_key)=)[^&\s"'<>]+/gi
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g

const AUTOMOD_PATTERNS_RE = /^(?:(rules\[[^\]]+\])\.)?(?:patterns|addPatterns|removePatterns)(?:\[|$)/
const WATCHLIST_PATH_RE = /^watchlist(?:\[|$)/
const WATCHLIST_REASON_RE = /^watchlist(?:\[[^\]]+\])?\.reason$/i
const ALLOWLIST_PATH_RE = /^(expectedWebhookIds|expectedBotIds)(?:\[|$)/

function pathSegments(path: string): string[] {
    return path
        .split(/[.[\]]+/)
        .map((segment) => segment.trim().toLowerCase())
        .filter(Boolean)
}

/** Whether any field of a dotted path names a credential or secret. Square brackets hold the name of a list entry, such as a saved answer called password */
export function isSecretPath(path: string): boolean {
    return pathSegments(path.replace(/\[[^\]]*\]/g, "")).some((segment) => SECRET_SEGMENTS.has(segment))
}

/** Sweeps a string for MCP tokens, webhook URLs, URL basic auth credentials and secret query parameters */
export function redactSecretString(value: string): string {
    return value
        .replace(MCP_TOKEN_RE, REDACTED_TOKEN)
        .replace(WEBHOOK_URL_RE, REDACTED_WEBHOOK)
        .replace(URL_BASIC_AUTH_RE, "$1[Redacted]@")
        .replace(SECRET_QUERY_RE, `$1${REDACTED_VALUE}`)
}

/** Recursively redacts secret keys and secret string patterns inside any stored change leaf */
function redactValueDeep(value: unknown, depth = 0): unknown {
    if (depth > 10 || value === null || value === undefined) return value
    if (typeof value === "string") return redactSecretString(value)
    if (Array.isArray(value)) return value.map((item) => redactValueDeep(item, depth + 1))
    if (typeof value === "object") {
        const out: Record<string, unknown> = {}
        for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
            out[key] = SECRET_SEGMENTS.has(key.toLowerCase()) ? REDACTED_VALUE : redactValueDeep(child, depth + 1)
        }
        return out
    }
    return value
}

export interface AuditEntryInput {
    kind: DashboardAuditKind
    feature: DashboardAuditFeature
    setting: string
    summary: string
    changes?: readonly ValueChange[]
}

export interface RedactedAuditEntry {
    kind: DashboardAuditKind
    feature: DashboardAuditFeature
    setting: string
    summary: string
    changes?: ValueChange[]
}

function plural(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? "" : "s"}`
}

const REDACTED_PATTERN_BEFORE_RE = /^\d+ patterns?$/
const REDACTED_PATTERN_AFTER_RE = /^(?:\d+ patterns?|Updated) \(\+\d+ \/ -\d+\)$/

function isRedactedPatternSummary(path: string, targetPath: string, change: ValueChange): boolean {
    return (
        path === targetPath &&
        !Array.isArray(change.before) &&
        !Array.isArray(change.after) &&
        (change.before === undefined ||
            (typeof change.before === "string" && REDACTED_PATTERN_BEFORE_RE.test(change.before))) &&
        typeof change.after === "string" &&
        REDACTED_PATTERN_AFTER_RE.test(change.after)
    )
}

export type AuditChangeRow = ValueChange & { cut?: number }

/**
 * Redacts a list of audit change rows across both write-time storage and read-time legacy rows.
 * Idempotent over already-redacted pattern count summaries, watchlist reasons and secrets
 */
export function redactAuditChanges(
    feature: DashboardAuditFeature,
    _setting: string,
    changes: readonly AuditChangeRow[],
): AuditChangeRow[] {
    const isModeration = feature === "moderation"
    const patternGroups = new Map<
        string,
        { beforeCount: number; afterCount: number; added: number; removed: number; directArray: boolean }
    >()
    const nextChanges: AuditChangeRow[] = []

    for (const change of changes) {
        const path = redactSecretString(change.path)

        // Collapse automod pattern/wordlist diffs into count summaries across moderation, presets and backups
        const match = AUTOMOD_PATTERNS_RE.exec(path)
        if (match) {
            const targetPath = match[1] ? `${match[1]}.patterns` : "patterns"
            if (isRedactedPatternSummary(path, targetPath, change)) {
                nextChanges.push({
                    path,
                    ...("before" in change && change.before !== undefined ? { before: change.before } : {}),
                    after: change.after,
                })
                continue
            }
            const group = patternGroups.get(targetPath) ?? {
                beforeCount: 0,
                afterCount: 0,
                added: 0,
                removed: 0,
                directArray: false,
            }
            if (Array.isArray(change.before) || Array.isArray(change.after)) {
                const beforeList = Array.isArray(change.before) ? change.before : []
                const afterList = Array.isArray(change.after) ? change.after : []
                const beforeSet = new Set(beforeList.map(String))
                const afterSet = new Set(afterList.map(String))
                group.beforeCount = beforeList.length
                group.afterCount = afterList.length
                group.added = afterList.filter((item) => !beforeSet.has(String(item))).length
                group.removed = beforeList.filter((item) => !afterSet.has(String(item))).length
                group.directArray = true
            } else {
                const hasBefore = change.before !== undefined
                const hasAfter = change.after !== undefined
                if (hasBefore) group.beforeCount++
                if (hasAfter) group.afterCount++
                if (!hasBefore && hasAfter) group.added++
                else if (hasBefore && !hasAfter) group.removed++
                else if (hasBefore && hasAfter) {
                    group.added++
                    group.removed++
                }
            }
            patternGroups.set(targetPath, group)
            continue
        }

        // Watchlist reasons are staff intelligence and never belong in manager-readable auditLogChanges
        if (isModeration && WATCHLIST_REASON_RE.test(path)) {
            nextChanges.push({
                path,
                ...("before" in change ? { before: REDACTED_WATCHLIST_REASON } : {}),
                ...("after" in change ? { after: REDACTED_WATCHLIST_REASON } : {}),
            })
            continue
        }

        // Hard-redact secret paths
        if (isSecretPath(path)) {
            nextChanges.push({
                path,
                ...("before" in change ? { before: REDACTED_VALUE } : {}),
                ...("after" in change ? { after: REDACTED_VALUE } : {}),
            })
            continue
        }

        nextChanges.push({
            path,
            ...("before" in change ? { before: redactValueDeep(change.before) } : {}),
            ...("after" in change ? { after: redactValueDeep(change.after) } : {}),
            ...(change.cut !== undefined ? { cut: change.cut } : {}),
        })
    }

    for (const [targetPath, stats] of patternGroups) {
        const delta = `+${stats.added} / -${stats.removed}`
        if (stats.directArray) {
            nextChanges.push({
                path: targetPath,
                before: plural(stats.beforeCount, "pattern"),
                after: `${plural(stats.afterCount, "pattern")} (${delta})`,
            })
        } else {
            nextChanges.push({
                path: targetPath,
                after: `Updated (${delta})`,
            })
        }
    }

    return nextChanges
}

/**
 * Tier A redaction applied before writing to auditLogEntries and auditLogChanges (and before Fluxer mirroring).
 * Hard-redacts credentials, tokens, webhook URLs, automod wordlists/patterns and staff watchlist reasons
 */
export function redactAuditEntry(entry: AuditEntryInput): RedactedAuditEntry {
    let summary = redactSecretString(entry.summary)
    const setting = redactSecretString(entry.setting)
    const isModeration = entry.feature === "moderation"
    const isWatchlist =
        isModeration &&
        (setting.startsWith("watchlist") || (entry.changes ?? []).some((c) => WATCHLIST_PATH_RE.test(c.path)))

    if (isWatchlist) {
        if (setting.startsWith("watchlist-remove")) summary = "watchlist: removed 1 entry (reason redacted)"
        else if (entry.summary.includes("changed")) summary = "watchlist: updated 1 entry (reason redacted)"
        else if (setting.startsWith("watchlist-add")) summary = "watchlist: added 1 entry (reason redacted)"
        else summary = "watchlist: updated 1 entry (reason redacted)"
    }

    if (!entry.changes?.length) {
        return { kind: entry.kind, feature: entry.feature, setting, summary }
    }

    return {
        ...entry,
        setting,
        summary,
        changes: redactAuditChanges(entry.feature, setting, entry.changes),
    }
}

function sanitizeFluxerLine(value: string, max: number): string {
    const cleaned = redactSecretString(value)
        .replace(CONTROL_CHARS_RE, " ")
        .replace(/`(?=`)/g, "`\u200b")
        .trim()
    if (cleaned.length <= max) return cleaned
    return `${cutText(cleaned, Math.max(1, max - 1))}…`
}

function isProsePath(path: string): boolean {
    return pathSegments(path).some((segment) => PROSE_SEGMENTS.has(segment))
}

function formatFluxerValue(path: string, value: unknown): string {
    if (value === undefined || value === null) return "none"
    if (typeof value === "boolean") return value ? "on" : "off"
    if (typeof value === "number") return String(value)
    if (typeof value === "string") {
        const scrubbed = redactSecretString(value)
        if (isProsePath(path) && scrubbed.length > FLUXER_VALUE_PREVIEW)
            return `Updated text (${scrubbed.length} chars)`
        return sanitizeFluxerLine(scrubbed, FLUXER_VALUE_PREVIEW) || "(empty)"
    }
    if (Array.isArray(value)) return plural(value.length, "item")
    if (typeof value === "object") return "Updated"
    if (typeof value === "bigint" || typeof value === "symbol")
        return sanitizeFluxerLine(value.toString(), FLUXER_VALUE_PREVIEW)
    return "Updated"
}

export interface FluxerConfigProjection {
    setting: string
    summary: string
    changes: MetadataLogsChange[]
    moreChanges?: number
}

/**
 * Tier B projection for Fluxer Bot Config embeds on top of Tier A redaction.
 * Masks watchlist userIds, condenses security allowlists, limits authored prose previews and caps diff lines at 8
 */
export function projectAuditForFluxer(entry: RedactedAuditEntry): FluxerConfigProjection {
    const isWatchlist =
        entry.feature === "moderation" &&
        (entry.setting.startsWith("watchlist") || (entry.changes ?? []).some((c) => WATCHLIST_PATH_RE.test(c.path)))

    if (isWatchlist) {
        const summary = entry.setting.startsWith("watchlist-add")
            ? "Watchlist updated (1 entry added)"
            : entry.setting.startsWith("watchlist-remove")
              ? "Watchlist updated (1 entry removed)"
              : "Watchlist updated"
        return {
            setting: "watchlist",
            summary,
            changes: [{ field: "watchlist", after: summary }],
        }
    }

    const condensed: MetadataLogsChange[] = []
    const allowlists = new Map<string, { added: number; removed: number; beforeLen?: number; afterLen?: number }>()

    for (const change of entry.changes ?? []) {
        // Condense alerts allowlists (expectedWebhookIds, expectedBotIds) into counts
        if (entry.feature === "alerts") {
            const match = ALLOWLIST_PATH_RE.exec(change.path)
            if (match) {
                const key = match[1]!
                const stats = allowlists.get(key) ?? { added: 0, removed: 0 }
                if (Array.isArray(change.before) || Array.isArray(change.after)) {
                    stats.beforeLen = Array.isArray(change.before) ? change.before.length : 0
                    stats.afterLen = Array.isArray(change.after) ? change.after.length : 0
                } else {
                    if (change.before === undefined && change.after !== undefined) stats.added++
                    else if (change.before !== undefined && change.after === undefined) stats.removed++
                }
                allowlists.set(key, stats)
                continue
            }
        }

        const field = sanitizeFluxerLine(change.path, FLUXER_FIELD_MAX) || "setting"
        const hasBefore = "before" in change && change.before !== undefined
        const hasAfter = "after" in change && change.after !== undefined
        if (!hasBefore && !hasAfter) continue
        condensed.push({
            field,
            ...(hasBefore ? { before: formatFluxerValue(change.path, change.before) } : {}),
            ...(hasAfter ? { after: formatFluxerValue(change.path, change.after) } : {}),
        })
    }

    for (const [key, stats] of allowlists) {
        if (stats.beforeLen !== undefined && stats.afterLen !== undefined) {
            condensed.push({
                field: key,
                before: String(stats.beforeLen),
                after: String(stats.afterLen),
            })
        } else {
            condensed.push({
                field: key,
                after: `Updated (+${stats.added} / -${stats.removed})`,
            })
        }
    }

    // Ensure unique field keys (validDetails requires unique field names across changes)
    const seen = new Set<string>()
    const uniqueChanges: MetadataLogsChange[] = []
    for (const item of condensed) {
        let key = item.field
        if (seen.has(key)) {
            let suffix = 2
            while (seen.has(`${cutText(key, FLUXER_FIELD_MAX - 6)} #${suffix}`)) suffix++
            key = `${cutText(key, FLUXER_FIELD_MAX - 6)} #${suffix}`
        }
        seen.add(key)
        uniqueChanges.push(key === item.field ? item : { ...item, field: key })
    }

    const shown = uniqueChanges.slice(0, FLUXER_MAX_CHANGES)
    const moreChanges =
        uniqueChanges.length > FLUXER_MAX_CHANGES ? uniqueChanges.length - FLUXER_MAX_CHANGES : undefined

    return {
        setting: sanitizeFluxerLine(entry.setting, 120) || "settings",
        summary: sanitizeFluxerLine(entry.summary, FLUXER_SUMMARY_MAX) || "Saved",
        changes: shown,
        ...(moreChanges ? { moreChanges } : {}),
    }
}
