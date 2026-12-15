import { v } from "convex/values"
import { GiveawaySettingsPatch } from "@neonflux/contracts/giveaways"
import { HelpDeskOperation } from "@neonflux/contracts/helpdesk"
import { LockdownDashboardOperation } from "@neonflux/contracts/lockdown"
import { altGuardSettings, probationSettings, warningLimit } from "@neonflux/contracts/moderation"
import {
    PresetApplyRequest,
    PresetPlansRequest,
    type PresetApplyResult,
    type PresetChange,
    type PresetFamily,
    type PresetPlan,
    type PresetPlansResult,
} from "@neonflux/contracts/presets"
import { ProfileOperation } from "@neonflux/contracts/profiles"
import { ReminderSettingsPatch } from "@neonflux/contracts/reminders"
import type { MutationCtx, QueryCtx } from "./_generated/server.js"
import { serviceMutation, serviceQuery } from "./serviceGuard.ts"
import { emitCoalescedConfigLog } from "./auditLog.ts"
import { changeConfiguration, type ConfigurationChange } from "./configurationChange.ts"
import { extractChangedFieldKeys } from "./configurationScopeRevisions.ts"
import { config, readSettings, requireAdministrator } from "./moderationStore.ts"
import { applyModerationConfiguration } from "./moderation.ts"
import { readLeveling } from "./levelingStore.ts"
import { defaultLevelingSettings, levelingRewardMode } from "./levelingDomain.ts"
import { applyLevelingConfiguration } from "./leveling.ts"
import { readTicketSettings } from "./ticketStore.ts"
import { defaultTickets } from "./ticketDomain.ts"
import { applyTicketConfiguration } from "./tickets.ts"
import { eventSettings } from "./eventsStore.ts"
import { applyEventsManagement } from "./events.ts"
import { applyProfileConfiguration, readProfileSettings } from "./profiles.ts"
import { profileOperation } from "./profilesDomain.ts"
import { applyGiveawaySettings, readGiveawaySettings } from "./giveawaysStore.ts"
import { applyReminderSettings, readReminderSettings } from "./remindersStore.ts"
import { applyPublishingConfiguration } from "./publishing.ts"
import { readAnalyticsSettings, writeAnalyticsEnabled } from "./analytics.ts"
import { publicLockdownSettings, readLockdownSettings } from "./lockdownStore.ts"
import { applyLockdownManagement } from "./lockdown.ts"
import { applyHelpDeskManagement, publicHelpDesk, readHelpDesk } from "./helpDesk.ts"
import { helpDeskOperation } from "./helpDeskDomain.ts"
import {
    levelUpText,
    presetDefinition,
    previewToken,
    PRESETS,
    ruleText,
    sameLevelUp,
    settingLabel,
    shown,
    ticketCategoryText,
    type PresetDefinition,
} from "./presetsDomain.ts"
import {
    configurationSourceId,
    decode,
    fail,
    source,
    token as previewCode,
    type ConfigurationIdentity,
} from "./validation.ts"

type Read = QueryCtx | MutationCtx
type Work = Partial<Record<PresetFamily, Array<Record<string, unknown>>>>

function createPresetCache(ctx: Read, serverId: string) {
    const cache = new Map<string, Promise<unknown>>()
    const once = <A>(key: string, load: () => Promise<A>) => {
        let pending = cache.get(key)
        if (!pending) {
            pending = load()
            cache.set(key, pending)
        }
        return pending as Promise<A>
    }
    return {
        moderation: () => once("moderation", () => readSettings(ctx, serverId)),
        automodRules: () =>
            once("automodRules", async () => {
                const rows = await ctx.db
                    .query("automodRules")
                    .withIndex("by_server_name", (q) => q.eq("serverId", serverId))
                    .take(101)
                return new Map(rows.map((row) => [row.name, row]))
            }),
        lockdown: () => once("lockdown", () => readLockdownSettings(ctx, serverId)),
        tickets: () => once("tickets", () => readTicketSettings(ctx, serverId)),
        ticketCategory: (name: string) =>
            once(`ticketCategory:${name}`, () =>
                ctx.db
                    .query("ticketCategories")
                    .withIndex("by_name", (q) => q.eq("serverId", serverId).eq("config.name", name))
                    .unique(),
            ),
        helpdesk: () => once("helpdesk", () => readHelpDesk(ctx, serverId)),
        leveling: () => once("leveling", () => readLeveling(ctx, serverId)),
        events: () => once("events", () => eventSettings(ctx, serverId)),
        profile: () => once("profile", () => readProfileSettings(ctx, serverId)),
        giveaways: () => once("giveaways", () => readGiveawaySettings(ctx, serverId)),
        reminders: () => once("reminders", () => readReminderSettings(ctx, serverId)),
        publishing: () =>
            once("publishing", () =>
                ctx.db
                    .query("publishingSettings")
                    .withIndex("by_server", (q) => q.eq("serverId", serverId))
                    .unique(),
            ),
        analytics: () => once("analytics", () => readAnalyticsSettings(ctx, serverId)),
    }
}
type PresetCache = ReturnType<typeof createPresetCache>

/** What applying a preset changes now, from the current values, and the family operations that make those changes */
async function presetWork(
    ctx: Read,
    serverId: string,
    preset: PresetDefinition,
    cached?: PresetCache,
): Promise<{ plan: PresetPlan; work: Work }> {
    const read = cached ?? createPresetCache(ctx, serverId)
    const changes: PresetChange[] = [],
        work: Work = {}
    const change = (family: PresetFamily, setting: string, from: unknown, to: unknown) =>
        changes.push({ family, setting, from: shown(from), to: shown(to) })
    const operation = (family: PresetFamily, op: Record<string, unknown>) => {
        ;(work[family] ??= []).push(op)
    }
    // The fields of desired that differ from current, with one change each
    const differing = (family: PresetFamily, current: Record<string, unknown>, desired: Record<string, unknown>) => {
        const patch: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(desired))
            if (current[key] !== value) {
                patch[key] = value
                change(family, settingLabel(family, key), current[key], value)
            }
        return Object.keys(patch).length ? patch : undefined
    }
    if (preset.moderation) {
        const raw = config(await read.moderation())
        const normalized: Record<string, unknown> = {
            ...raw,
            ...warningLimit(raw),
            ...altGuardSettings(raw),
            ...probationSettings(raw),
        }
        const patch = differing("moderation", normalized, preset.moderation)
        if (patch) operation("moderation", { type: "settings", patch })
    }
    if (preset.rules?.length) {
        const rulesByName = await read.automodRules()
        for (const spec of preset.rules) {
            const row = rulesByName.get(spec.name) ?? null
            const desired = {
                enabled: true,
                action: spec.action,
                ...(spec.action === "timeout" ? { durationSeconds: spec.durationSeconds } : {}),
                ...(spec.type !== "deceptive-links" && spec.type !== "attachments"
                    ? { threshold: spec.threshold }
                    : {}),
                ...(spec.type !== "deceptive-links" && spec.type !== "attachments" && spec.type !== "mentions"
                    ? { windowSeconds: spec.windowSeconds }
                    : {}),
            }
            if (!row) {
                operation("moderation", {
                    type: "rule-create",
                    rule: {
                        ...spec,
                        enabled: true,
                        priority: 0,
                        patterns: [],
                        domainMode: "block",
                        channelIds: [],
                        exemptChannelIds: [],
                        exemptRoleIds: [],
                    },
                })
                change("moderation", `rule ${spec.name}`, "none", ruleText(spec))
                continue
            }
            // A rule of another type under the same name is the manager's own and stays as it is
            if (row.rule.type !== spec.type) continue
            const patch = Object.fromEntries(
                Object.entries(desired).filter(([key, value]) => row.rule[key as keyof typeof row.rule] !== value),
            )
            if (!Object.keys(patch).length) continue
            operation("moderation", { type: "rule-update", name: spec.name, patch })
            change("moderation", `rule ${spec.name}`, ruleText(row.rule), ruleText({ ...row.rule, ...desired }))
        }
    }
    if (preset.lockdown) {
        const current = publicLockdownSettings(await read.lockdown())
        const { endLiveStages, ...toggleFields } = preset.lockdown
        const togglePatch = differing("lockdown", current, toggleFields)
        if (togglePatch) operation("lockdown", { type: "toggles", ...togglePatch })
        if (endLiveStages !== undefined && current.endLiveStages !== endLiveStages) {
            operation("lockdown", { type: "stages", enabled: endLiveStages })
            change("lockdown", settingLabel("lockdown", "endLiveStages"), current.endLiveStages, endLiveStages)
        }
    }
    if (preset.tickets) {
        const row = await read.tickets()
        const { starterCategory, ...ticketSettings } = preset.tickets
        const patch = differing("tickets", row?.config ?? defaultTickets(), ticketSettings)
        if (patch) operation("tickets", { type: "settings", ...patch })
        if (starterCategory) {
            const existing = await read.ticketCategory(starterCategory.name)
            if (!existing) {
                operation("tickets", {
                    type: "category-create",
                    name: starterCategory.name,
                    visibility: starterCategory.visibility,
                    description: starterCategory.description,
                    parentId: null,
                    supportRoleIds: [],
                })
                if (starterCategory.questions.length) {
                    operation("tickets", {
                        type: "category-update",
                        name: starterCategory.name,
                        expectedRevision: row?.nextCategoryRevision ?? 1,
                        patch: { questions: [...starterCategory.questions] },
                    })
                }
                change(
                    "tickets",
                    `ticket category ${starterCategory.name}`,
                    "none",
                    ticketCategoryText(starterCategory),
                )
            }
        }
    }
    if (preset.helpdesk) {
        const current = publicHelpDesk(await read.helpdesk())
        const patch = differing("helpdesk", current, preset.helpdesk)
        if (patch) operation("helpdesk", { type: "settings", ...patch })
    }
    if (preset.leveling) {
        const current = (await read.leveling())?.config ?? defaultLevelingSettings()
        const { levelUp, ...scalars } = preset.leveling
        const normalized: Record<string, unknown> = {
            ...current,
            rewardMode: levelingRewardMode(current),
        }
        const patch = differing("leveling", normalized, scalars) ?? {}
        if (levelUp !== undefined && !sameLevelUp(current.levelUp, levelUp)) {
            patch.levelUp = levelUp
            change("leveling", settingLabel("leveling", "levelUp"), levelUpText(current.levelUp), levelUpText(levelUp))
        }
        if (Object.keys(patch).length)
            operation("leveling", { type: "settings", expectedRevision: current.revision, patch })
    }
    if (preset.events) {
        const row = await read.events()
        let rev = row?.revision ?? 1
        const currentEnabled = row?.enabled ?? false
        const currentThreads = row?.threads ?? false
        if (currentEnabled !== preset.events.enabled) {
            operation("events", { type: "settings", expectedRevision: rev++, enabled: preset.events.enabled })
            change("events", settingLabel("events", "enabled"), currentEnabled, preset.events.enabled)
        }
        if (preset.events.threads !== undefined && currentThreads !== preset.events.threads) {
            operation("events", { type: "threads", expectedRevision: rev++, enabled: preset.events.threads })
            change("events", settingLabel("events", "threads"), currentThreads, preset.events.threads)
        }
    }
    if (preset.profile) {
        const current = await read.profile()
        const patch = differing("profile", current, preset.profile)
        if (patch) operation("profile", { type: "settings", ...patch })
    }
    if (preset.giveaways) {
        const current = await read.giveaways()
        const patch = differing("giveaways", current, preset.giveaways)
        if (patch) operation("giveaways", { type: "settings", patch })
    }
    if (preset.reminders) {
        const current = await read.reminders()
        const patch = differing("reminders", current, preset.reminders)
        if (patch) operation("reminders", { type: "settings", patch })
    }
    if (preset.publishing) {
        const row = await read.publishing()
        const patch = differing("publishing", { enabled: row?.enabled ?? false }, preset.publishing)
        if (patch) operation("publishing", { type: "settings", patch })
    }
    if (preset.analytics) {
        const row = await read.analytics()
        const patch = differing("analytics", { enabled: row?.enabled ?? false }, preset.analytics)
        if (patch) operation("analytics", { type: "settings", ...patch })
    }
    return {
        plan: {
            name: preset.name,
            kind: preset.kind,
            description: preset.description,
            changes,
            token: previewToken(preset.name, changes),
        },
        work,
    }
}
export async function presetPlans(ctx: Read, serverId: string) {
    const cache = createPresetCache(ctx, serverId)
    const results = await Promise.all(PRESETS.map((preset) => presetWork(ctx, serverId, preset, cache)))
    return results.map((result) => result.plan)
}

/**
 * Applies a preset whose preview the manager confirmed. Each changed family goes through its own configuration change, so the audit log
 * records every family. A preset only sets the values it names, adds a starter ticket category if absent and adds or updates its own
 * automod rules. It deletes nothing
 */
export async function applyPreset(
    ctx: MutationCtx,
    identity: ConfigurationIdentity,
    name: unknown,
    code: unknown,
    change: Omit<ConfigurationChange, "operation">,
) {
    const preset = presetDefinition(name),
        { plan, work } = await presetWork(ctx, identity.serverId, preset),
        now = Date.now()
    if (plan.token !== previewCode(code))
        fail(409, "Settings changed since this preview. Review the updated changes and confirm again", "REFUSED")
    const appliedFamilies = Object.keys(work) as PresetFamily[]
    const presetActor = { ...change.actor, source: "preset" as const }
    for (const [family, ops] of Object.entries(work) as Array<[PresetFamily, Array<Record<string, unknown>>]>) {
        if (family === "analytics") {
            for (const op of ops)
                await writeAnalyticsEnabled(
                    ctx,
                    identity.serverId,
                    presetActor,
                    Boolean(op.enabled),
                    undefined,
                    undefined,
                    undefined,
                    "preset",
                    { mirror: false },
                )
            continue
        }
        const fieldKeys = [...new Set(ops.flatMap((op) => extractChangedFieldKeys(family, op)))]
        const categoryNames =
            family === "tickets"
                ? [
                      ...new Set(
                          ops
                              .filter((op) => op.type === "category-create" || op.type === "category-update")
                              .map((op) => (typeof op.name === "string" ? op.name : ""))
                              .filter(Boolean),
                      ),
                  ]
                : []
        await changeConfiguration(
            ctx,
            identity.serverId,
            family,
            {
                ...change,
                actor: presetActor,
                operation: {
                    type: "preset",
                    name: preset.name,
                    ...(categoryNames.length ? { categoryNames } : {}),
                },
                fieldSource: "preset",
                fieldKeys,
                auditOptions: { mirror: false },
            },
            async () => {
                for (const op of ops) {
                    if (family === "moderation") await applyModerationConfiguration(ctx, identity.serverId, op, now)
                    else if (family === "leveling") await applyLevelingConfiguration(ctx, identity.serverId, op, now)
                    else if (family === "tickets") await applyTicketConfiguration(ctx, identity.serverId, op)
                    else if (family === "events") await applyEventsManagement(ctx, identity, undefined, op, now)
                    else if (family === "profile")
                        await applyProfileConfiguration(
                            ctx,
                            identity.serverId,
                            profileOperation(decode(ProfileOperation, op)),
                        )
                    else if (family === "giveaways")
                        await applyGiveawaySettings(ctx, identity.serverId, decode(GiveawaySettingsPatch, op.patch))
                    else if (family === "reminders")
                        await applyReminderSettings(ctx, identity.serverId, decode(ReminderSettingsPatch, op.patch))
                    else if (family === "publishing")
                        await applyPublishingConfiguration(ctx, identity.serverId, op, now)
                    else if (family === "lockdown")
                        await applyLockdownManagement(
                            ctx,
                            identity.serverId,
                            identity.actorId,
                            decode(LockdownDashboardOperation, op),
                            change.kind === "dashboard" ? "dashboard" : "command",
                        )
                    else if (family === "helpdesk")
                        await applyHelpDeskManagement(ctx, identity, helpDeskOperation(decode(HelpDeskOperation, op)))
                }
            },
        )
    }
    if (appliedFamilies.length > 0) {
        await emitCoalescedConfigLog(ctx, identity.serverId, {
            source: "preset",
            actor: presetActor,
            sourceMeta: {
                kind: "preset",
                presetId: preset.name,
                key: `${configurationSourceId(identity)}:${preset.name}`,
            },
            feature: "presets",
            setting: `preset ${preset.name}`,
            summary: `Applied preset ${preset.name} (${appliedFamilies.join(", ")})`,
            changes: plan.changes.map((item) => ({
                path: `${item.family}.${item.setting}`,
                before: item.from,
                after: item.to,
            })),
        })
    }
    return plan
}

export const plans = serviceQuery({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<PresetPlansResult> => {
        const { serverId } = decode(PresetPlansRequest, request)
        return { presets: await presetPlans(ctx, serverId) }
    },
})

// Presets change automod and security settings, so applying one needs the owner or an Administrator, like those settings
export const apply = serviceMutation({
    args: { request: v.any() },
    handler: async (ctx, { request }): Promise<PresetApplyResult> => {
        const input = decode(PresetApplyRequest, request)
        const identity = source(input, Date.now()),
            who = await requireAdministrator(ctx, identity.serverId, input.actor)
        const plan = await applyPreset(
            ctx,
            {
                serverId: identity.serverId,
                actorId: who.userId,
                createdAt: identity.createdAt,
                source: { kind: "chat", messageId: identity.messageId },
            },
            input.name,
            input.token,
            { kind: "chat", createdAt: identity.createdAt, actor: { userId: who.userId, source: "chat" } },
        )
        return { plan }
    },
})
