import { v } from "convex/values"
import {
    CleanupWorkRequest,
    type CleanupContext,
    type CleanupGrant,
    type CleanupMessageInput,
    type CleanupPageItem,
    type CleanupPolicy,
    type CleanupTargetBinding,
    type CleanupTargetState,
    type CleanupWorkResult,
} from "@neonflux/contracts/cleanup"
import type { MutationCtx } from "./_generated/server.js"
import { serviceMutation } from "./serviceGuard.ts"
import {
    advanceCleanup,
    cleanupBinding,
    cleanupBoundary,
    cleanupContext,
    cleanupEligibility,
    cleanupMessage,
    cleanupMessages,
    cleanupObservation,
    cleanupTargetBinding,
    CLEANUP_DAY,
    CLEANUP_GRANT_MS,
    CLEANUP_READ_THREADS,
    CLEANUP_REST_MS,
    CLEANUP_RETENTION,
    CLEANUP_RETRY_WAITS,
    emptyCleanupCounts,
} from "./cleanupDomain.ts"
import {
    ageCleanupTarget,
    cancelCleanupSweep,
    cleanupAutomation,
    cleanupDisposition,
    cleanupGate,
    cleanupIntent,
    cleanupPolicy,
    cleanupProtection,
    cleanupSettings,
    cleanupState,
    cleanupSweep,
    cleanupTally,
    cleanupTarget,
    finishCleanupTarget,
    invalidateCleanupPolicy,
    publicCleanupPage,
    publicCleanupPolicy,
    publicCleanupSettings,
    publicCleanupSweep,
    publicCleanupTarget,
    readCleanupPage,
    readCleanupPageTargets,
    readCleanupSweep,
    sweepBinding,
    targetBinding,
    type CleanupTally,
} from "./cleanupStore.ts"
import { decode, fail, requireId, integer } from "./validation.ts"

export const work = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<CleanupWorkResult> => {
        const input = decode(CleanupWorkRequest, request),
            serverId = input.serverId
        const raw = input.operation,
            now = Date.now()
        if (raw.type === "list") {
            const op = raw,
                state = await cleanupSettings(ctx, serverId)
            if (!state?.enabled)
                return { type: "policies", policies: [], hasMore: false, settings: publicCleanupSettings(state) }
            await cleanupGate(ctx, serverId)
            const cursor = op.cursor === undefined ? undefined : op.cursor
            const throughAt = cursor ? integer(cursor.throughAt, 0, now) : now
            const page = await ctx.db
                .query("cleanupPolicies")
                .withIndex("by_due", (q) =>
                    q.eq("serverId", serverId).eq("enabled", true).lte("nextCheckAt", throughAt),
                )
                .paginate({ numItems: 20, cursor: cursor ? (cursor.cursor as string) : null })
            const settings = publicCleanupSettings(state),
                policies: CleanupPolicy[] = page.page.map(publicCleanupPolicy)
            return {
                type: "policies",
                policies,
                hasMore: !page.isDone,
                settings,
                ...(!page.isDone ? { nextCursor: { cursor: page.continueCursor, throughAt } } : {}),
            }
        }
        if (raw.type === "defer") {
            const op = raw,
                policy = await cleanupPolicy(ctx, serverId, requireId(op.channelId), op.expectedRevision)
            if (op.reason === "channel") {
                // The channel is gone, so nothing could ever be cleaned there. Its settings stay until staff remove them
                await invalidateCleanupPolicy(ctx, policy)
                await ctx.db.patch(policy._id, { enabled: false, blockedReason: "channel" })
                return { type: "progress", recorded: policy.enabled, complete: false }
            }
            const tries = (policy.tries ?? 0) + 1
            await ctx.db.patch(policy._id, {
                nextCheckAt: now + CLEANUP_RETRY_WAITS[Math.min(tries, CLEANUP_RETRY_WAITS.length) - 1]!,
                blockedReason: op.reason as string,
                tries,
            })
            return { type: "progress", recorded: true, complete: false }
        }
        if (raw.type === "start") {
            const op = raw,
                policy = await cleanupPolicy(ctx, serverId, requireId(op.channelId), op.expectedRevision),
                context = cleanupContext(op.context)
            await cleanupAutomation(ctx, serverId, context, policy.channelId)
            const state = await cleanupState(ctx, serverId)
            if (!state.enabled || !policy.enabled) fail(403, "Cleanup disabled")
            let sweep = policy.sweepNo === undefined ? null : await readCleanupSweep(ctx, serverId, policy.sweepNo)
            if (
                sweep?.state === "active" &&
                (sweep.policyRevision !== policy.revision ||
                    sweep.moduleRevision !== state.revision ||
                    sweep.ownerId !== policy.ownerId)
            ) {
                await cancelCleanupSweep(ctx, sweep)
                sweep = null
            }
            if (!sweep || sweep.state !== "active") {
                // Replace the previous target-free cycle's aggregate instead of accumulating empty audit rows
                if (
                    sweep &&
                    !(await ctx.db
                        .query("cleanupTargets")
                        .withIndex("by_page", (q) => q.eq("serverId", serverId).eq("sweepNo", sweep!.sweepNo))
                        .first())
                ) {
                    await ctx.db.delete(sweep._id)
                }
                // Messages an earlier sweep kept are read again once a day, in case one was unpinned since
                const kept = policy.fullSweepAt !== undefined && policy.fullSweepAt > now - CLEANUP_DAY
                const sweepNo = state.nextSweepNo,
                    cutoffAt = now - policy.ageMs,
                    id = await ctx.db.insert("cleanupSweeps", {
                        serverId,
                        channelId: policy.channelId,
                        policyRevision: policy.revision,
                        moduleRevision: state.revision,
                        sweepNo,
                        ownerId: policy.ownerId,
                        cutoffAt,
                        before: cleanupBoundary(cutoffAt),
                        ...(kept && policy.keptBefore ? { floor: policy.keptBefore } : {}),
                        pageNo: 1,
                        state: "active",
                        counts: emptyCleanupCounts(),
                        createdAt: now,
                        updatedAt: now,
                    })
                await ctx.db.patch(state._id, { nextSweepNo: advanceCleanup(sweepNo) })
                sweep = (await ctx.db.get(id))!
            }
            // The last page ended at messages that stay, so an empty page ends this channel or thread without reading them
            if (sweep.atFloor && !(await readCleanupPage(ctx, serverId, sweep.sweepNo)))
                await ctx.db.insert("cleanupPages", {
                    serverId,
                    channelId: sweep.channelId,
                    policyRevision: sweep.policyRevision,
                    moduleRevision: sweep.moduleRevision,
                    sweepNo: sweep.sweepNo,
                    ...(sweep.threadId ? { threadId: sweep.threadId } : {}),
                    pageNo: sweep.pageNo,
                    before: sweep.before,
                    empty: true,
                    items: [],
                    persistedAt: now,
                })
            const page = await readCleanupPage(ctx, serverId, sweep.sweepNo)
            await ctx.db.patch(policy._id, {
                sweepNo: sweep.sweepNo,
                nextCheckAt: now + 60000,
                blockedReason: undefined,
            })
            const targets = page ? await readCleanupPageTargets(ctx, serverId, sweep.sweepNo, page.pageNo) : []
            for (const target of targets) await ageCleanupTarget(ctx, target)
            return {
                type: "sweep",
                sweep: publicCleanupSweep((await ctx.db.get(sweep._id))!),
                page: page ? publicCleanupPage(page) : null,
                targets: (page ? await readCleanupPageTargets(ctx, serverId, sweep.sweepNo, page.pageNo) : []).map(
                    publicCleanupTarget,
                ),
            }
        }
        if (raw.type === "page") {
            const op = raw,
                binding = cleanupBinding(op.binding),
                context = cleanupContext(op.context),
                { policy, sweep, state } = await cleanupIntent(ctx, serverId, binding, context),
                pageNo = integer(op.pageNo, 1, Number.MAX_SAFE_INTEGER),
                before = requireId(op.before)
            if (sweep.pageNo !== pageNo || sweep.before !== before) fail(409, "Cleanup page cursor changed")
            const thread = sweep.threadId ? { threadId: sweep.threadId } : {}
            const read = cleanupMessages(op.messages, sweep.threadId ?? policy.channelId, serverId, before),
                floor = sweep.threadId && !policy.readThreads?.includes(sweep.threadId) ? undefined : sweep.floor,
                messages = floor ? read.filter((message) => BigInt(message.messageId) >= BigInt(floor)) : read,
                existing = await readCleanupPage(ctx, serverId, sweep.sweepNo)
            if (existing) {
                if (
                    existing.items.length !== messages.length ||
                    messages.some((message, i) =>
                        Object.entries(message).some(
                            ([key, value]) =>
                                key !== "originServerId" &&
                                existing.items[i]!.message[key as keyof (typeof existing.items)[number]["message"]] !==
                                    value,
                        ),
                    )
                )
                    fail(409, "Cleanup persisted page changed")
                return {
                    type: "page",
                    page: publicCleanupPage(existing),
                    targets: (await readCleanupPageTargets(ctx, serverId, sweep.sweepNo, pageNo)).map(
                        publicCleanupTarget,
                    ),
                }
            }
            const items: CleanupPageItem[] = []
            for (const message of messages) {
                const reason = await cleanupDisposition(
                    ctx,
                    serverId,
                    message,
                    publicCleanupPolicy(policy),
                    sweep.cutoffAt,
                )
                items.push({ message, disposition: reason ? "skipped" : "eligible", ...(reason ? { reason } : {}) })
            }
            const eligible = items.filter((x) => x.disposition === "eligible")
            let nextTargetNo = state.nextTargetNo
            for (const item of eligible) {
                item.targetNo = nextTargetNo
                await ctx.db.insert("cleanupTargets", {
                    serverId,
                    ...binding,
                    ...thread,
                    pageNo,
                    targetNo: nextTargetNo,
                    messageId: item.message.messageId,
                    ownerId: policy.ownerId,
                    state: "queued",
                    message: item.message,
                    active: true,
                    replayBlocked: false,
                    createdAt: now,
                    updatedAt: now,
                })
                nextTargetNo = advanceCleanup(nextTargetNo)
            }
            await ctx.db.patch(state._id, { nextTargetNo })
            const id = await ctx.db.insert("cleanupPages", {
                serverId,
                ...binding,
                ...thread,
                pageNo,
                before,
                ...(messages.length ? { nextBefore: messages.at(-1)!.messageId } : {}),
                empty: messages.length === 0,
                items,
                persistedAt: now,
            })
            await ctx.db.patch(sweep._id, {
                counts: {
                    ...sweep.counts,
                    scanned: sweep.counts.scanned + messages.length,
                    skipped: sweep.counts.skipped + items.length - eligible.length,
                },
                ...(messages.length < read.length ? { atFloor: true } : {}),
                updatedAt: now,
            })
            await ctx.db.patch(policy._id, { nextCheckAt: now + 60000, blockedReason: undefined })
            return {
                type: "page",
                page: publicCleanupPage((await ctx.db.get(id))!),
                targets: (await readCleanupPageTargets(ctx, serverId, sweep.sweepNo, pageNo)).map(publicCleanupTarget),
            }
        }
        if (raw.type === "advance") {
            const op = raw,
                binding = cleanupBinding(op.binding),
                sweep = await cleanupSweep(ctx, serverId, binding),
                pageNo = integer(op.pageNo, 1, Number.MAX_SAFE_INTEGER)
            if (sweep.state !== "active" || sweep.pageNo !== pageNo) fail(409, "Cleanup page changed")
            const page = await readCleanupPage(ctx, serverId, sweep.sweepNo)
            if (!page || page.pageNo !== pageNo) fail(409, "Cleanup page not persisted")
            // Threads follow in increasing ID order and only those created before the cutoff, so every sweep ends
            const boundary = cleanupBoundary(sweep.cutoffAt),
                nextThreadId = op.nextThreadId === undefined ? undefined : requireId(op.nextThreadId)
            if (
                nextThreadId !== undefined &&
                (!page.empty ||
                    BigInt(nextThreadId) <= BigInt(sweep.threadId ?? "0") ||
                    BigInt(nextThreadId) >= BigInt(boundary))
            )
                fail(400, "Invalid next cleanup thread")
            const targets = await readCleanupPageTargets(ctx, serverId, sweep.sweepNo, pageNo)
            let troubled = false
            for (const row of targets) {
                const target = await ageCleanupTarget(ctx, row)
                if (target.state === "queued" || target.state === "reserved")
                    return { type: "progress", recorded: false, complete: false }
                if (target.state === "failed" || target.state === "uncertain") troubled = true
            }
            await ctx.db.delete(page._id)
            const complete = page.empty && nextThreadId === undefined,
                readThreads =
                    page.empty && sweep.threadId && (sweep.readThreads?.length ?? 0) < CLEANUP_READ_THREADS
                        ? [...(sweep.readThreads ?? []), sweep.threadId]
                        : (sweep.readThreads ?? [])
            await ctx.db.patch(sweep._id, {
                pageNo: advanceCleanup(pageNo),
                ...(page.nextBefore ? { before: page.nextBefore } : {}),
                ...(nextThreadId ? { threadId: nextThreadId, before: boundary } : {}),
                ...(page.empty ? { atFloor: undefined, readThreads } : {}),
                updatedAt: now,
                ...(complete ? { state: "complete" as const, expiresAt: now + CLEANUP_RETENTION } : {}),
            })
            const policy = await cleanupPolicy(ctx, serverId, sweep.channelId)
            // A channel with history left is due again at once, unless a delete of this page failed or is unknown, which waits a minute so
            // a rejected delete cannot run through the history. One with nothing left rests before its next sweep
            if (policy.sweepNo === sweep.sweepNo)
                await ctx.db.patch(policy._id, {
                    nextCheckAt: complete ? now + CLEANUP_REST_MS : troubled ? now + 60000 : now,
                    blockedReason: undefined,
                    tries: undefined,
                    ...(complete
                        ? {
                              keptBefore: boundary,
                              readThreads,
                              ...(sweep.floor ? {} : { fullSweepAt: sweep.createdAt }),
                          }
                        : {}),
                })
            return { type: "progress", recorded: true, complete }
        }
        if (raw.type === "claim-batch") {
            const context = cleanupContext(raw.context),
                channelId = raw.items[0]!.message.channelId
            if (
                raw.items.some((item) => item.message.channelId !== channelId) ||
                new Set(raw.items.map((item) => item.binding.targetNo)).size !== raw.items.length
            )
                fail(400, "A cleanup claim batch covers distinct targets of one channel")
            const grants: CleanupGrant[] = [],
                tally = cleanupTally(ctx, serverId)
            // The targets of a page belong to one sweep, whose settings and permissions are read once for all of them
            const intents = new Map<string, ReturnType<typeof cleanupIntent>>(),
                intentOf = (binding: CleanupTargetBinding) => {
                    const key = JSON.stringify(sweepBinding(binding)),
                        intent = intents.get(key) ?? cleanupIntent(ctx, serverId, binding, context)
                    intents.set(key, intent)
                    return intent
                }
            for (const item of raw.items) {
                const binding = cleanupTargetBinding(item.binding)
                const claimed = await claimCleanupTarget(
                    ctx,
                    serverId,
                    binding,
                    context,
                    item.message,
                    raw.claimToken,
                    now,
                    tally,
                    intentOf,
                )
                if (claimed.type === "claimed" && claimed.claimed) grants.push(claimed.grant)
            }
            await tally.save()
            return { type: "claimed-batch", grants }
        }
        if (raw.type === "outcome-batch") {
            let recorded = 0
            const tally = cleanupTally(ctx, serverId)
            for (const item of raw.bindings) {
                const result = await recordCleanupOutcome(
                    ctx,
                    serverId,
                    cleanupTargetBinding(item),
                    {
                        type: "outcome",
                        binding: item,
                        outcome: raw.outcome,
                        claimToken: raw.claimToken,
                        ...(raw.noDispatch ? { noDispatch: true as const } : {}),
                    },
                    now,
                    tally,
                )
                if (result.type === "target" && result.recorded) recorded++
            }
            await tally.save()
            return { type: "outcome-batch", recorded }
        }
        const binding = cleanupTargetBinding(raw.binding),
            tally = cleanupTally(ctx, serverId)
        let result: CleanupWorkResult
        if (raw.type === "outcome") result = await recordCleanupOutcome(ctx, serverId, binding, raw, now, tally)
        else if (raw.type === "claim") {
            const context = cleanupContext(raw.context)
            result = await claimCleanupTarget(
                ctx,
                serverId,
                binding,
                context,
                raw.message,
                raw.claimToken,
                now,
                tally,
                () => cleanupIntent(ctx, serverId, binding, context),
            )
        } else fail(400, "Unknown cleanup work operation")
        await tally.save()
        return result
    },
})

type OutcomeOperation = Extract<CleanupWorkRequest["operation"], { type: "outcome" }>
/** Records one target's outcome. A late answer for a target the backend already settled as uncertain or failed is kept beside it */
async function recordCleanupOutcome(
    ctx: MutationCtx,
    serverId: string,
    binding: CleanupTargetBinding,
    op: OutcomeOperation,
    now: number,
    tally: CleanupTally,
): Promise<CleanupWorkResult> {
    const original = await cleanupTarget(ctx, serverId, binding)
    const outcome = op.outcome as Exclude<CleanupTargetState, "queued" | "reserved" | "cancelled">,
        noDispatch = op.noDispatch === true
    if (original.claimedAt !== undefined) {
        if (op.claimToken !== original.claimToken) fail(403, "Cleanup claim mismatch")
    } else if (op.claimToken !== undefined || !noDispatch || outcome === "deleted" || outcome === "uncertain")
        fail(409, "Unclaimed cleanup outcome requires no dispatch")
    if (
        ((outcome === "skipped" || outcome === "absent") && !noDispatch) ||
        (outcome === "deleted" && noDispatch) ||
        (outcome === "uncertain" && noDispatch)
    )
        fail(400, "Cleanup outcome evidence mismatch")
    const observation =
        op.observation === undefined
            ? undefined
            : cleanupObservation(op.observation, binding.messageId, binding.channelId)
    if (outcome === "absent" && observation?.status !== "absent") fail(400, "Exact visible absence evidence required")
    if (observation && outcome !== "absent") fail(400, "Unexpected cleanup outcome observation")
    let row = await ageCleanupTarget(ctx, original, tally)
    if (row.state !== "queued" && row.state !== "reserved") {
        if (row.state === "failed" && row.claimedAt !== undefined && !row.noDispatch && outcome === "uncertain") {
            if (row.reassessedAt === undefined)
                await ctx.db.patch(row._id, {
                    reassessedAt: now,
                    replayBlocked: true,
                    updatedAt: now,
                })
            return {
                type: "target",
                recorded: row.reassessedAt === undefined,
                target: publicCleanupTarget((await ctx.db.get(row._id))!),
            }
        }
        if (
            row.state === "uncertain" &&
            row.claimedAt !== undefined &&
            ["deleted", "failed", "uncertain"].includes(outcome)
        ) {
            if (row.lateOutcome && row.lateOutcome !== outcome) fail(409, "Cleanup late outcome already recorded")
            if (!row.lateOutcome) {
                await ctx.db.patch(row._id, {
                    lateOutcome: outcome as "deleted" | "failed" | "uncertain",
                    updatedAt: now,
                })
                const expired = row.reason === "operation-window-expired"
                await tally.count(row.sweepNo, (counts) => {
                    if (expired && !noDispatch) counts.submitted++
                    if (outcome === "deleted") counts.acknowledged++
                })
            }
            return {
                type: "target",
                recorded: !row.lateOutcome,
                target: publicCleanupTarget((await ctx.db.get(row._id))!),
            }
        }
        if (row.state !== outcome || !!row.noDispatch !== noDispatch) fail(409, "Cleanup outcome already recorded")
        return { type: "target", recorded: false, target: publicCleanupTarget(row) }
    }
    row = await finishCleanupTarget(ctx, row, outcome, noDispatch, undefined, true, tally)
    if (observation) {
        await ctx.db.patch(row._id, {
            observation,
            ...(observation.status === "absent" ? { absenceObservedAt: now } : {}),
        })
        row = (await ctx.db.get(row._id))!
    }
    return { type: "target", recorded: true, target: publicCleanupTarget(row) }
}

/** Claims one queued target for the delete after the final eligibility check, which reserves it. Another claim of it is refused */
async function claimCleanupTarget(
    ctx: MutationCtx,
    serverId: string,
    binding: CleanupTargetBinding,
    context: CleanupContext,
    input: CleanupMessageInput,
    claimToken: string,
    now: number,
    tally: CleanupTally,
    intent: (binding: CleanupTargetBinding) => ReturnType<typeof cleanupIntent>,
): Promise<CleanupWorkResult> {
    const original = await cleanupTarget(ctx, serverId, binding)
    const { policy, sweep } = await intent(binding)
    let row = await ageCleanupTarget(ctx, original, tally)
    const message = cleanupMessage(input)
    if (
        message.messageId !== row.messageId ||
        message.channelId !== (row.threadId ?? row.channelId) ||
        (message.serverId !== null && message.serverId !== serverId) ||
        message.authorId !== row.message.authorId ||
        message.createdAt !== row.message.createdAt
    )
        fail(409, "Cleanup exact target mismatch")
    const reason =
        cleanupEligibility(message, publicCleanupPolicy(policy), sweep.cutoffAt) ??
        ((await cleanupProtection(ctx, serverId, row.threadId ?? row.channelId, row.messageId)) ? "protected" : null)
    if (reason) {
        if (row.state === "queued") {
            row = await finishCleanupTarget(ctx, row, "skipped", true, reason, true, tally)
            return { type: "target", recorded: true, target: publicCleanupTarget(row) }
        }
        if (row.state === "skipped" && row.noDispatch)
            return { type: "target", recorded: false, target: publicCleanupTarget(row) }
        fail(409, "Claimed or settled cleanup target cannot be skipped by another invocation")
    }
    if (row.state !== "queued" && row.state !== "reserved") fail(409, "Cleanup target settled")
    // A claim of a queued target reserves and claims it in one step
    if (row.state === "queued") {
        const grant: CleanupGrant = {
            ...targetBinding(row),
            ownerId: row.ownerId,
            botId: context.botId,
            cutoffAt: sweep.cutoffAt,
            createdAt: message.createdAt!,
            authorId: message.authorId!,
            dispatchExpiresAt: now + CLEANUP_GRANT_MS,
            nativeDeadlineMs: 5000,
        }
        await ctx.db.patch(row._id, {
            state: "reserved",
            grant,
            updatedAt: now,
            claimedAt: now,
            claimToken,
            replayBlocked: true,
        })
        await tally.count(sweep.sweepNo, (counts) => {
            counts.attempted++
        })
        return { type: "claimed", claimed: true, grant }
    }
    const grant = row.grant!
    if (grant.botId !== context.botId) fail(409, "Cleanup bot identity changed")
    return { type: "claimed", claimed: false, grant }
}
