import { v } from "convex/values"
import type {
    ResponseAutoOperation,
    ResponseDefinition,
    ResponseConfigurationOperation,
    ResponseEvaluateRequest,
    ResponseEvaluateResult,
    ResponseManageResult,
    ResponseManageRequest,
} from "@neonflux/contracts/responses"
import type { Doc } from "./_generated/dataModel.js"
import { serviceMutation } from "./serviceGuard.ts"
import type { MutationCtx } from "./_generated/server.js"
import {
    CLEANUP_BATCH,
    MAX_DEFINITIONS,
    PAGE_SIZE,
    RECEIPT_RETENTION,
    command,
    compareDefinitions,
    eligible,
    evaluateRequest,
    manageRequest,
    matches,
    render,
} from "./responseDomain.ts"
import { fail } from "./validation.ts"
import { changeConfiguration } from "./configurationChange.ts"
import { readGeneral, serverPrefix } from "./generalSettings.ts"

export function definition(row: Doc<"responseDefinitions">): ResponseDefinition {
    return {
        kind: row.kind,
        name: row.name,
        reply: row.reply,
        ...(row.trigger ? { trigger: row.trigger } : {}),
        channelIds: row.channelIds,
        roleIds: row.roleIds,
        cooldownSeconds: row.cooldownSeconds,
        priority: row.priority,
        enabled: row.enabled,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    }
}

async function settings(ctx: MutationCtx, serverId: string) {
    const existing = await ctx.db
        .query("responseSettings")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
    if (existing) return existing
    const id = await ctx.db.insert("responseSettings", { serverId, customEnabled: false, autoEnabled: false })
    return (await ctx.db.get(id))!
}

// Source dedup: a redelivered gateway message must not run a command or reply twice
async function reserve(ctx: MutationCtx, serverId: string, messageId: string, now: number) {
    const existing = await ctx.db
        .query("responseReceipts")
        .withIndex("by_server_message", (q) => q.eq("serverId", serverId).eq("messageId", messageId))
        .unique()
    if (existing) return false
    await ctx.db.insert("responseReceipts", { serverId, messageId, expiresAt: now + RECEIPT_RETENTION })
    return true
}

export const manage = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<ResponseManageResult> => {
        const now = Date.now()
        const input = manageRequest(request, now)
        if (!(await reserve(ctx, input.serverId, input.messageId, now))) return { duplicate: true }
        if (input.operation.type === "test")
            return testAutoResponse(ctx, input.serverId, input.actorId, input, input.operation, now)
        if (["list", "show"].includes(input.operation.type)) return applyResponseManagement(ctx, input, now)
        return changeConfiguration(
            ctx,
            input.serverId,
            "responses",
            {
                kind: "chat",
                createdAt: input.createdAt,
                actor: { userId: input.actorId, source: "command" },
                operation: { kind: input.kind, operation: input.operation },
            },
            () => applyResponseManagement(ctx, input, now),
        )
    },
})

// Keep the full definition authoritative. Scope lists can span 500 channels and 250 roles per rule,
// so each matcher has its own document and points to the same definition as its cooldowns
async function syncMatcher(ctx: MutationCtx, row: Doc<"responseDefinitions">) {
    if (row.kind !== "auto") return
    if (!row.enabled || !row.trigger) {
        if (row.matcherId) {
            await ctx.db.delete(row.matcherId)
            await ctx.db.patch(row._id, { matcherId: undefined })
        }
        return
    }
    const { serverId, name, channelIds, roleIds, priority, cooldownSeconds } = row
    const matcher = {
        serverId,
        definitionId: row._id,
        name,
        channelIds,
        roleIds,
        priority,
        cooldownSeconds,
        trigger: { mode: row.trigger.mode, text: row.trigger.text.toLowerCase() },
    }
    if (row.matcherId) await ctx.db.replace(row.matcherId, matcher)
    else await ctx.db.patch(row._id, { matcherId: await ctx.db.insert("responseMatchers", matcher) })
}

async function savedDefinition(ctx: MutationCtx, id: Doc<"responseDefinitions">["_id"]) {
    const row = (await ctx.db.get(id))!
    await syncMatcher(ctx, row)
    return definition(row)
}

type Candidate =
    | Doc<"responseDefinitions">
    | (Omit<Doc<"responseMatchers">, "_id"> & {
          _id: Doc<"responseDefinitions">["_id"]
          kind: "auto"
          enabled: true
      })

// Old and new rules compete together from the first message. Only a real evaluation backfills missing
// matchers, in the same transaction. A management sample must leave definitions untouched
async function autoRules(ctx: MutationCtx, serverId: string, content: string, backfill: boolean) {
    const legacy = await ctx.db
        .query("responseDefinitions")
        .withIndex("by_enabled", (q) =>
            q.eq("serverId", serverId).eq("kind", "auto").eq("enabled", true).eq("matcherId", undefined),
        )
        .take(MAX_DEFINITIONS)
    const exact = await ctx.db
        .query("responseMatchers")
        .withIndex("by_trigger", (q) =>
            q.eq("serverId", serverId).eq("trigger.mode", "exact").eq("trigger.text", content.trim().toLowerCase()),
        )
        .take(MAX_DEFINITIONS)
    const contains = await ctx.db
        .query("responseMatchers")
        .withIndex("by_trigger", (q) => q.eq("serverId", serverId).eq("trigger.mode", "contains"))
        .take(MAX_DEFINITIONS)
    if (backfill) for (const row of legacy) await syncMatcher(ctx, row)
    const rows: Candidate[] = [...legacy]
    for (const matcher of [...exact, ...contains])
        rows.push({ ...matcher, _id: matcher.definitionId, kind: "auto", enabled: true })
    return rows
}

// The definitions of a message that could reply, best first. The member's roles may still be unknown
const candidatesFor = (rows: Candidate[], input: ResponseEvaluateRequest, rolesKnown: boolean, prefix: string) =>
    rows
        .filter((row) => eligible(rolesKnown ? row : { ...row, roleIds: [] }, input) && matches(row, input, prefix))
        .sort(compareDefinitions)

// The first candidate that is not cooling down for the user, with the cooldown row it would replace, and the best one skipped
// for its cooldown. A cooldown set to zero ends the wait an earlier setting started. Reads only
async function firstReady(
    ctx: MutationCtx,
    candidates: Candidate[],
    userId: string,
    now: number,
): Promise<{
    winner?: Candidate
    previous?: Doc<"responseCooldowns">
    cooling?: Candidate
    /** When the skipped one answers this user again */
    coolingUntil?: number
}> {
    let cooling: Candidate | undefined, coolingUntil: number | undefined
    for (const row of candidates) {
        const previous = await ctx.db
            .query("responseCooldowns")
            .withIndex("by_definition_user", (q) => q.eq("definitionId", row._id).eq("userId", userId))
            .unique()
        if (previous && row.cooldownSeconds > 0 && previous.nextEligibleAt > now) {
            if (!cooling) {
                cooling = row
                coolingUntil = previous.nextEligibleAt
            }
            continue
        }
        return { winner: row, ...(previous ? { previous } : {}), ...(cooling ? { cooling } : {}) }
    }
    return cooling ? { cooling, coolingUntil: coolingUntil! } : {}
}

// Most messages match nothing, so settings and the prefix decide which definitions could match before any is read, and
// only a reply reserves the message. A redelivered message that replied finds its receipt, or its cooldown, and stays silent
export const evaluate = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<ResponseEvaluateResult> => {
        const now = Date.now()
        // Without role IDs the bot has not read the member. A candidate that could reply then asks for the member's current roles
        const message = evaluateRequest(request, now),
            rolesKnown = message.roleIds !== undefined,
            input = { ...message, roleIds: message.roleIds ?? [] }
        const state = await ctx.db
            .query("responseSettings")
            .withIndex("by_server", (q) => q.eq("serverId", input.serverId))
            .unique()
        const prefix = (await readGeneral(ctx, input.serverId))?.prefix ?? "!"
        // A command can only match the custom definition of its name, and other text only automatic responses
        const parsed = command(input.content, prefix)
        if (!parsed && !state?.autoEnabled) return { send: false, autoIdle: true }
        if (parsed && (!parsed.name || !state)) return { send: false }
        if (parsed && !state!.customEnabled) {
            // A command that exists needs no typo hint while custom commands are off
            const known = await ctx.db
                .query("responseDefinitions")
                .withIndex("by_server_kind_name", (q) =>
                    q.eq("serverId", input.serverId).eq("kind", "custom").eq("name", parsed.name),
                )
                .first()
            return known ? { send: false, defined: true } : { send: false }
        }
        const rows = parsed
            ? await ctx.db
                  .query("responseDefinitions")
                  .withIndex("by_server_kind_name", (q) =>
                      q.eq("serverId", input.serverId).eq("kind", "custom").eq("name", parsed.name),
                  )
                  .take(MAX_DEFINITIONS)
            : await autoRules(ctx, input.serverId, input.content, true)
        const {
            winner: row,
            previous,
            coolingUntil,
        } = await firstReady(ctx, candidatesFor(rows, input, rolesKnown, prefix), input.userId, now)
        if (row) {
            if (!rolesKnown) return { send: false, memberRequired: true }
            const full = "reply" in row ? row : (await ctx.db.get(row._id))!
            const rendered = render(definition(full), input, prefix)
            if (!(await reserve(ctx, input.serverId, input.messageId, now)))
                return parsed ? { send: false, defined: true } : { send: false }
            if (row.cooldownSeconds > 0) {
                const nextEligibleAt = now + row.cooldownSeconds * 1000
                if (previous) await ctx.db.patch(previous._id, { nextEligibleAt })
                else
                    await ctx.db.insert("responseCooldowns", {
                        serverId: input.serverId,
                        definitionId: row._id,
                        userId: input.userId,
                        nextEligibleAt,
                    })
            } else if (previous) await ctx.db.delete(previous._id)
            return { send: true, messageId: input.messageId, ruleName: row.name, reply: rendered }
        }
        if (!parsed) {
            if (rows.length && !message.triggers) return { send: false }
            // A miss against exact triggers alone still has active rules. The bot may pause checks only when none exist, and checks only text
            // that fires one of the listed triggers, so the list is complete or left out. Rules matched above without a matcher have one by now
            const matchers = await ctx.db
                .query("responseMatchers")
                .withIndex("by_trigger", (q) => q.eq("serverId", input.serverId))
                .take(message.triggers ? MAX_DEFINITIONS + 1 : 1)
            if (!matchers.length) return { send: false, autoIdle: true }
            return message.triggers && matchers.length <= MAX_DEFINITIONS
                ? { send: false, autoTriggers: matchers.map((matcher) => matcher.trigger) }
                : { send: false }
        }
        // A custom command that exists but cannot reply still counts as known for typo suggestions
        if (rows.length)
            return {
                send: false,
                defined: true,
                ...(message.waits && coolingUntil
                    ? { waitSeconds: Math.max(1, Math.ceil((coolingUntil - now) / 1000)) }
                    : {}),
            }
        // A role-limited command is left out, since this check has not read the member's roles
        const customNames = (
            await ctx.db
                .query("responseDefinitions")
                .withIndex("by_server_kind_name", (q) => q.eq("serverId", input.serverId).eq("kind", "custom"))
                .take(MAX_DEFINITIONS)
        )
            .filter((custom) => eligible(definition(custom), input))
            .map((custom) => custom.name)
        return customNames.length ? { send: false, customNames } : { send: false }
    },
})

/** What the autoresponders would do with a sample from this member here, decided like evaluate and without writing anything. The
 *  member's own cooldowns are read, never set */
async function testAutoResponse(
    ctx: MutationCtx,
    serverId: string,
    userId: string,
    request: { messageId: string; createdAt: number },
    op: Extract<ResponseAutoOperation, { type: "test" }>,
    now: number,
): Promise<ResponseManageResult> {
    const state = await ctx.db
        .query("responseSettings")
        .withIndex("by_server", (q) => q.eq("serverId", serverId))
        .unique()
    const prefix = await serverPrefix(ctx, serverId)
    if (command(op.text, prefix)) return { duplicate: false, type: "test", outcome: "prefix" }
    if (!state?.autoEnabled) return { duplicate: false, type: "test", outcome: "off" }
    const rows = await autoRules(ctx, serverId, op.text, false)
    const sample: ResponseEvaluateRequest = {
        serverId,
        messageId: request.messageId,
        createdAt: request.createdAt,
        channelId: op.channelId,
        ...(op.parentChannelId ? { parentChannelId: op.parentChannelId } : {}),
        userId,
        userName: "Sample",
        content: op.text,
        roleIds: op.roleIds,
    }
    const { winner, cooling } = await firstReady(ctx, candidatesFor(rows, sample, true, prefix), userId, now)
    if (!winner)
        return cooling
            ? { duplicate: false, type: "test", outcome: "cooling", cooling: cooling.name }
            : { duplicate: false, type: "test", outcome: "none" }
    return {
        duplicate: false,
        type: "test",
        outcome: "answer",
        answer: { name: winner.name, mode: winner.trigger!.mode, priority: winner.priority },
        ...(cooling ? { cooling: cooling.name } : {}),
    }
}

export async function cleanupResponses(ctx: MutationCtx, now: number) {
    const receipts = await ctx.db
        .query("responseReceipts")
        .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
        .take(CLEANUP_BATCH)
    const cooldowns = await ctx.db
        .query("responseCooldowns")
        .withIndex("by_expiry", (q) => q.lte("nextEligibleAt", now))
        .take(CLEANUP_BATCH)
    for (const row of [...receipts, ...cooldowns]) await ctx.db.delete(row._id)
    return {
        receiptsDeleted: receipts.length,
        cooldownsDeleted: cooldowns.length,
        more: receipts.length === CLEANUP_BATCH || cooldowns.length === CLEANUP_BATCH,
    }
}

export async function applyResponseManagement(
    ctx: MutationCtx,
    input:
        | Pick<ResponseManageRequest, "serverId" | "kind" | "operation">
        | (ResponseConfigurationOperation & { serverId: string }),
    now: number,
): Promise<ResponseManageResult> {
    const state = await settings(ctx, input.serverId)
    const op = input.operation
    if (op.type === "module") {
        const current = input.kind === "custom" ? state.customEnabled : state.autoEnabled
        if (current !== op.enabled)
            await ctx.db.patch(
                state._id,
                input.kind === "custom" ? { customEnabled: op.enabled } : { autoEnabled: op.enabled },
            )
        return { duplicate: false, type: "module", kind: input.kind, enabled: op.enabled }
    }
    if (op.type === "list") {
        const rows = await ctx.db
            .query("responseDefinitions")
            .withIndex("by_server_kind_name", (q) => q.eq("serverId", input.serverId).eq("kind", input.kind))
            .take(MAX_DEFINITIONS)
        const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))
        const page = op.page ?? 1
        if (page > totalPages) fail(400, "Invalid request")
        return {
            duplicate: false,
            type: "list",
            kind: input.kind,
            page,
            totalPages,
            total: rows.length,
            moduleEnabled: input.kind === "custom" ? state.customEnabled : state.autoEnabled,
            definitions: rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(definition),
        }
    }
    // The sample test is answered by manage before this runs
    if (op.type === "test") fail(400, "Invalid request")
    const name = "definition" in op ? op.definition.name : op.name
    const existing = await ctx.db
        .query("responseDefinitions")
        .withIndex("by_server_kind_name", (q) =>
            q.eq("serverId", input.serverId).eq("kind", input.kind).eq("name", name),
        )
        .unique()
    if (op.type === "create" || op.type === "definition-create") {
        if (existing) fail(409, "Definition already exists")
        const all = await ctx.db
            .query("responseDefinitions")
            .withIndex("by_server", (q) => q.eq("serverId", input.serverId))
            .take(MAX_DEFINITIONS)
        if (all.length >= MAX_DEFINITIONS) fail(429, "Definition limit reached")
        const fields =
            "definition" in op
                ? op.definition
                : {
                      name,
                      reply: op.reply,
                      ...("trigger" in op ? { trigger: op.trigger } : {}),
                      channelIds: [],
                      roleIds: [],
                      cooldownSeconds: 5,
                      priority: 0,
                      enabled: true,
                  }
        const id = await ctx.db.insert("responseDefinitions", {
            serverId: input.serverId,
            kind: input.kind,
            ...fields,
            createdAt: now,
            updatedAt: now,
        })
        return {
            duplicate: false,
            type: "definition",
            definition: await savedDefinition(ctx, id),
            ...((input.kind === "custom" ? state.customEnabled : state.autoEnabled)
                ? {}
                : { moduleOff: true as const }),
        }
    }
    if (!existing) fail(404, "Definition not found")
    if (op.type === "show") return { duplicate: false, type: "definition", definition: definition(existing) }
    if (op.type === "delete") {
        // Cooldowns of a deleted definition expire through cleanup
        if (existing.matcherId) await ctx.db.delete(existing.matcherId)
        await ctx.db.delete(existing._id)
        return { duplicate: false, type: "deleted", kind: input.kind, name: existing.name }
    }
    if (op.type === "definition-update") {
        await ctx.db.patch(existing._id, { ...op.definition, updatedAt: now })
    } else if (op.type === "enable" || op.type === "disable") {
        await ctx.db.patch(existing._id, { enabled: op.type === "enable", updatedAt: now })
    } else if (op.type === "update") {
        const patch =
            op.field === "response"
                ? { reply: op.reply }
                : op.field === "channels"
                  ? { channelIds: op.channelIds }
                  : op.field === "roles"
                    ? { roleIds: op.roleIds }
                    : op.field === "cooldown"
                      ? { cooldownSeconds: op.cooldownSeconds }
                      : op.field === "trigger"
                        ? { trigger: op.trigger }
                        : { priority: op.priority }
        await ctx.db.patch(existing._id, { ...patch, updatedAt: now })
    }
    return { duplicate: false, type: "definition", definition: await savedDefinition(ctx, existing._id) }
}
