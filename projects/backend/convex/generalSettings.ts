import { v } from "convex/values"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import type { Doc } from "./_generated/dataModel.js"
import {
    GeneralGetRequest,
    GeneralManageRequest,
    GeneralNicknameRequest,
    GeneralNicknameResultRequest,
    validPrefix,
    type GeneralGetResult,
    type GeneralManageResult,
    type GeneralNickname,
    type GeneralNicknameRecordResult,
    type GeneralNicknameSetResult,
} from "@neonflux/contracts/general"
import { OWN_COMMAND_NAMES } from "@neonflux/contracts/responses"
import type { DashboardSaveResult, FieldConflictDetail } from "../dashboard-contracts.js"
import { readCommandRules } from "./commandRules.ts"
import { configurationRevision } from "./configurationRevision.ts"
import { changeConfiguration } from "./configurationChange.ts"
import { validExpectedBase } from "./configurationMerge.ts"
import { markRuntimeReload } from "./configurationReload.ts"
import {
    readScopeFieldRevisions,
    recordScopeFieldRevisions,
    sourceFromAuditActor,
    validExpectedFieldRevs,
    type FieldChangeSource,
} from "./configurationScopeRevisions.ts"
import { auditChanges, describeChange, recordAudit, type RecordAuditOptions } from "./auditLog.ts"
import { canonicalJson, decode, fail, fresh, type AuditActor } from "./validation.ts"

export const readGeneral = (ctx: QueryCtx | MutationCtx, serverId: string) =>
    ctx.db
        .query("generalSettings")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
/** The command prefix that text NeonFlux posts for members names */
export const serverPrefix = async (ctx: QueryCtx | MutationCtx, serverId: string) =>
    (await readGeneral(ctx, serverId))?.prefix ?? "!"
const validReplyStyle = (value: unknown): value is "embed" | "text" => value === "embed" || value === "text"
export const generalView = (row: Doc<"generalSettings"> | null) => ({
    prefix: row?.prefix ?? "!",
    replyStyle: row?.replyStyle ?? ("embed" as const),
})
// Chat and the website both save the prefix and reply style here under one revision, which records each change in the audit log
export async function writeGeneral(
    ctx: MutationCtx,
    serverId: string,
    actor: AuditActor,
    change: { prefix?: unknown; replyStyle?: unknown },
    expectedRevision: number,
    rawExpectedBase?: unknown,
    rawExpectedFieldRevs?: unknown,
    fieldSource?: FieldChangeSource,
    auditOptions?: RecordAuditOptions,
): Promise<DashboardSaveResult> {
    if (change.prefix !== undefined && !validPrefix(change.prefix))
        fail(400, "Use one to five punctuation characters for the prefix")
    if (change.replyStyle !== undefined && !validReplyStyle(change.replyStyle))
        fail(400, "Use embed or text for the reply style")
    const old = await readGeneral(ctx, serverId),
        revision = old?.revision ?? 0,
        before = generalView(old)
    const expectedFieldRevs = validExpectedFieldRevs(rawExpectedFieldRevs)
    let effective = change
    let mergedFromRevision: number | undefined
    if (revision !== expectedRevision) {
        const expectedBase = validExpectedBase(rawExpectedBase)
        const baseKeys = expectedBase
            ? (Object.keys(expectedBase).filter((key) => key === "prefix" || key === "replyStyle") as Array<
                  "prefix" | "replyStyle"
              >)
            : []
        if (!expectedBase || !baseKeys.length) return { saved: false, conflict: true, revision }
        const fieldMeta = await readScopeFieldRevisions(ctx, serverId, "general", "settings")
        const conflicts: FieldConflictDetail[] = []
        for (const key of baseKeys) {
            const meta = fieldMeta?.[key]
            const baseRev = expectedFieldRevs?.[key] ?? expectedRevision
            const abaChanged = meta !== undefined && meta.rev > baseRev
            if (canonicalJson(before[key]) !== canonicalJson(expectedBase[key])) {
                conflicts.push({ key, currentValue: before[key], ...(meta ? { meta } : {}) })
            } else if (abaChanged) {
                conflicts.push({ key, currentValue: before[key], aba: true, meta })
            }
        }
        if (conflicts.length) return { saved: false, conflict: true, revision, conflicts }
        // Only apply the keys the client explicitly touched relative to expectedBase so untouched remote fields stay intact
        effective = Object.fromEntries(baseKeys.map((key) => [key, change[key]]))
        mergedFromRevision = expectedRevision
    }
    if (revision >= Number.MAX_SAFE_INTEGER) fail(429, "Settings revision exhausted")
    const after = {
        prefix: (effective.prefix ?? before.prefix) as string,
        replyStyle: (effective.replyStyle ?? before.replyStyle) as "embed" | "text",
    }
    const supplied = (["prefix", "replyStyle"] as const).filter((key) => effective[key] !== undefined),
        changed = supplied.filter((key) => before[key] !== after[key])
    // Saving identical values writes neither the row nor an audit entry
    if (!changed.length)
        return { saved: true, revision, ...(mergedFromRevision !== undefined ? { mergedFromRevision } : {}) }
    const next = { ...after, revision: revision + 1, updatedAt: Date.now(), updatedBy: actor.userId }
    if (old) await ctx.db.patch(old._id, next)
    else await ctx.db.insert("generalSettings", { serverId, ...next })
    await recordScopeFieldRevisions(ctx, serverId, "general", "settings", next.revision, changed, {
        actorId: actor.userId,
        ...(actor.name ? { actorName: actor.name } : {}),
        source: sourceFromAuditActor(actor, fieldSource),
        at: next.updatedAt,
    })
    // A website or MCP change wakes the bot's reload pass so prefix and reply style caches refresh immediately
    if (actor.source === "dashboard" || actor.source === "mcp" || actor.source === "website")
        await markRuntimeReload(ctx, serverId, "general")
    // The reply style is summarized as style
    for (const key of changed) {
        const label = key === "prefix" ? key : "style",
            was = { [label]: before[key] },
            now = { [label]: after[key] }
        await recordAudit(
            ctx,
            serverId,
            actor,
            {
                kind: "setting",
                feature: key === "prefix" ? "prefix" : "replies",
                setting: key,
                summary: describeChange(was, now),
                changes: auditChanges(was, now),
            },
            auditOptions,
        )
    }
    return {
        saved: true,
        revision: next.revision,
        ...(mergedFromRevision !== undefined ? { mergedFromRevision } : {}),
    }
}

export function publicNickname(row: Doc<"generalSettings"> | null, revision: number): GeneralNickname {
    const result = row?.nicknameResult
    return {
        nickname: row?.nickname ?? null,
        revision,
        result: result
            ? {
                  state: result.state,
                  nickname: result.nickname,
                  at: result.at,
                  ...(result.error ? { error: result.error } : {}),
              }
            : null,
    }
}
/** Record an explicit set or reset. The bot applies it natively and then reports the result for this revision */
export async function writeNickname(
    ctx: MutationCtx,
    serverId: string,
    actorId: string,
    nickname: string | null,
    revision: number,
) {
    const old = await readGeneral(ctx, serverId),
        now = Date.now()
    const nicknameResult = { state: "pending" as const, nickname, revision, at: now, actorId }
    if (old) await ctx.db.patch(old._id, { nickname: nickname ?? undefined, nicknameResult })
    else
        await ctx.db.insert("generalSettings", {
            serverId,
            prefix: "!",
            revision: 0,
            updatedAt: now,
            updatedBy: actorId,
            ...(nickname === null ? {} : { nickname }),
            nicknameResult,
        })
}
/**
 * The moderation words, such as ban, and the built-in commands that give way, such as report, that the server's own custom commands
 * answer to. Each is one index lookup that finds nothing on most servers, and none is made while custom commands are off
 */
async function readOwnWords(ctx: QueryCtx, serverId: string) {
    const responses = await ctx.db
        .query("responseSettings")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
    if (!responses?.customEnabled) return []
    const owned = await Promise.all(
        OWN_COMMAND_NAMES.map(async (word) => {
            const custom = await ctx.db
                .query("responseDefinitions")
                .withIndex("by_server_kind_name", (q) =>
                    q.eq("serverId", serverId).eq("kind", "custom").eq("name", word),
                )
                .first()
            return custom?.enabled ? [word] : []
        }),
    )
    return owned.flat()
}
export const get = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<GeneralGetResult> => {
        const { serverId } = decode(GeneralGetRequest, request),
            row = await readGeneral(ctx, serverId),
            commandRules = await readCommandRules(ctx, serverId),
            ownWords = await readOwnWords(ctx, serverId)
        return {
            ...generalView(row),
            revision: row?.revision ?? 0,
            nickname: publicNickname(row, await configurationRevision(ctx, serverId, "nickname")),
            ...(commandRules.length ? { commandRules } : {}),
            ...(ownWords.length ? { ownWords } : {}),
        }
    },
})
export const manage = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<GeneralManageResult> => {
        const input = decode(GeneralManageRequest, request)
        if (!input.managerAuthorized) fail(403, "Manage community permission required")
        const saved = await writeGeneral(
            ctx,
            input.serverId,
            { userId: input.actorId, source: "command" },
            "prefix" in input ? { prefix: input.prefix } : { replyStyle: input.replyStyle },
            input.expectedRevision,
        )
        return saved.saved
            ? { saved: true, revision: saved.revision }
            : { saved: false, conflict: true, revision: saved.revision }
    },
})
export const nickname = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<GeneralNicknameSetResult> => {
        const {
            serverId,
            actorId,
            managerAuthorized,
            createdAt,
            nickname: value,
            expectedRevision,
        } = decode(GeneralNicknameRequest, request)
        if (!managerAuthorized) fail(403, "Manage community permission required")
        fresh(createdAt, Date.now())
        // The change records the revision it is about to take, which the revision bump after it confirms
        const revision = await changeConfiguration(
            ctx,
            serverId,
            "nickname",
            {
                kind: "chat",
                createdAt,
                actor: { userId: actorId, source: "command" },
                operation: { type: value === null ? "reset" : "set" },
            },
            async () => {
                const current = await configurationRevision(ctx, serverId, "nickname")
                if (expectedRevision !== undefined && expectedRevision !== current)
                    fail(409, "Nickname changed before this command ran")
                const next = current + 1
                await writeNickname(ctx, serverId, actorId, value, next)
                return next
            },
        )
        return { revision }
    },
})
/** Only the result for the latest explicit change is kept. A late result for an older change is ignored */
export const nicknameResult = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<GeneralNicknameRecordResult> => {
        const {
            serverId,
            revision,
            nickname: value,
            state,
            error,
        } = decode(GeneralNicknameResultRequest, request, "Invalid nickname result")
        const row = await readGeneral(ctx, serverId),
            pending = row?.nicknameResult
        if (
            !row ||
            !pending ||
            pending.revision !== revision ||
            pending.nickname !== value ||
            (await configurationRevision(ctx, serverId, "nickname")) !== revision
        )
            return { recorded: false }
        const { error: _previous, ...rest } = pending
        await ctx.db.patch(row._id, {
            nicknameResult: {
                ...rest,
                state,
                at: Date.now(),
                ...(state === "failed" ? { error: error ?? "Fluxer did not confirm the nickname" } : {}),
            },
        })
        return { recorded: true }
    },
})
