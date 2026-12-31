import { v } from "convex/values"

const seen = { count: v.number(), lastAt: v.number() }
const name = v.optional(v.string())
// What the bot adds for the dashboard's problem report, see BotReport in contracts/src/setup.ts, whose schema checks every value
export const botReport = v.object({
    commit: v.string(),
    fluxerly: v.string(),
    node: v.string(),
    startedAt: v.number(),
    totals: v.object({
        reconnects: v.number(),
        rateLimitWaits: v.number(),
        eventsDropped: v.number(),
        handlerFailures: v.number(),
    }),
    failures: v.array(
        v.object({
            error: v.string(),
            defect: v.optional(v.literal(true)),
            status: v.optional(v.number()),
            code: name,
            stage: name,
            operation: name,
            route: name,
            reason: name,
            outcome: name,
            ...seen,
        }),
    ),
    fluxer: v.array(v.object({ code: v.string(), ...seen })),
})

const role = v.object({ id: v.string(), name: v.string() })
// A stored permission check problem, see SetupProblem in dashboard-contracts.d.ts
export const setupProblem = v.union(
    v.object({ kind: v.literal("permissions"), feature: v.string(), permissions: v.array(v.string()) }),
    v.object({ kind: v.literal("hierarchy"), feature: v.string(), roles: v.array(role) }),
    v.object({ kind: v.literal("deleted-roles"), feature: v.string(), roles: v.array(role) }),
    v.object({ kind: v.literal("gateway"), state: v.string() }),
    v.object({
        kind: v.literal("dangerous-role"),
        role,
        permissions: v.array(v.string()),
        members: v.optional(v.number()),
    }),
    v.object({ kind: v.literal("staff-permissions"), staffClass: v.string(), role, permissions: v.array(v.string()) }),
    v.object({ kind: v.literal("verification-bypass"), features: v.array(v.string()) }),
    v.object({ kind: v.literal("antinuke-rank"), roles: v.array(role) }),
    v.object({ kind: v.literal("rights-limits"), rights: v.array(v.string()) }),
    v.object({
        kind: v.literal("security-log-public"),
        channel: role,
        feature: v.optional(v.literal("reports")),
    }),
)
