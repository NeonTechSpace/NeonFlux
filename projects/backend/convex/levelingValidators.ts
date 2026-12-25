import { v } from "convex/values"

export const levelingMapping = v.object({ level: v.number(), roleId: v.string() })
export const levelingRewardMode = v.union(v.literal("stack"), v.literal("replace"))
export const levelingSettings = v.object({
    enabled: v.boolean(),
    xpPerMessage: v.number(),
    cooldownSeconds: v.number(),
    onlyChannelIds: v.optional(v.array(v.string())),
    excludedChannelIds: v.array(v.string()),
    excludedRoleIds: v.array(v.string()),
    revision: v.number(),
    mappingRevision: v.number(),
    scoreEpoch: v.number(),
    mappings: v.array(levelingMapping),
    rewardMode: v.optional(levelingRewardMode),
    levelUp: v.optional(v.object({ channelId: v.union(v.string(), v.null()), rewardsOnly: v.boolean() })),
    voice: v.optional(v.object({ xp: v.number(), dailyXp: v.number() })),
})
