import {
    LevelingMappings,
    LevelingSettingsPatch,
    levelingRewardMode,
    type LevelingMapping,
    type LevelingSettings,
} from "@neonflux/contracts/leveling"
import { decode, fail, requireServer } from "./validation.ts"
export {
    LEVELING_XP_CAP,
    levelForXp,
    levelStartXp,
    levelingRewardMode,
    nextLevelXp,
} from "@neonflux/contracts/leveling"
export const LEVELING_DAY = 86400000
export const LEVELING_WINDOW = 600000
export const LEVELING_BATCH = 32
export const LEVELING_DEFER = 60000
/** How long an account that did not settle waits while DEFCON is below 3, when DEFCON 3 wakes it earlier */
export const LEVELING_HELD = 3600000
/** Accounts one wake transaction makes due */
export const LEVELING_WAKE_BATCH = 20
export const defaultLevelingSettings = (): LevelingSettings => ({
    enabled: false,
    xpPerMessage: 15,
    cooldownSeconds: 60,
    excludedChannelIds: [],
    excludedRoleIds: [],
    revision: 1,
    mappingRevision: 1,
    scoreEpoch: 1,
    mappings: [],
})
export function advance(value: number) {
    if (value >= Number.MAX_SAFE_INTEGER) fail(429, "Leveling revision exhausted")
    return value + 1
}
export function server(serverId: string) {
    requireServer(serverId)
    return serverId
}
// A native read the bot made just before its request
export function observed(at: number, now: number) {
    if (at < now - 60000 || at > now + 1000) fail(400, "Invalid request")
    return at
}
// Chat, dashboard jobs, presets and backups share these. Channel and role lists drop repeated IDs and mappings are kept in level order
export function settingsPatch(current: LevelingSettings, value: unknown): LevelingSettings {
    const { levelUp, onlyChannelIds, voice, ...patch } = decode(LevelingSettingsPatch, value),
        { levelUp: was, onlyChannelIds: wasOnly, voice: wasVoice, ...rest } = current,
        unique = (ids: readonly string[]) => [...new Set(ids)],
        next = levelUp === undefined ? was : levelUp,
        nextVoice = voice === undefined ? wasVoice : voice,
        only = onlyChannelIds === undefined ? wasOnly : unique(onlyChannelIds)
    return {
        ...rest,
        ...patch,
        // Stored settings leave out level-up messages and voice XP while they are off, and the only-these channels while every channel earns XP
        ...(next ? { levelUp: next } : {}),
        ...(nextVoice ? { voice: nextVoice } : {}),
        ...(only?.length ? { onlyChannelIds: only } : {}),
        revision: advance(current.revision),
        ...(patch.excludedChannelIds ? { excludedChannelIds: unique(patch.excludedChannelIds) } : {}),
        ...(patch.excludedRoleIds ? { excludedRoleIds: unique(patch.excludedRoleIds) } : {}),
    }
}
export const levelMappings = (value: unknown): LevelingMapping[] =>
    [...decode(LevelingMappings, value)].sort((a, b) => a.level - b.level || (a.roleId < b.roleId ? -1 : 1))
/** Reward roles a member at this level should hold under the server's reward mode */
export function desiredLevelRoleIds(
    config: Pick<LevelingSettings, "mappings" | "rewardMode">,
    level: number,
): string[] {
    const earned = config.mappings.filter((mapping) => mapping.level <= level)
    if (!earned.length) return []
    if (levelingRewardMode(config) === "replace") {
        let highest = earned[0]!
        for (const mapping of earned) if (mapping.level > highest.level) highest = mapping
        return [highest.roleId]
    }
    return earned.map((mapping) => mapping.roleId)
}
export const isDesiredLevelRole = (
    config: Pick<LevelingSettings, "mappings" | "rewardMode">,
    level: number,
    roleId: string,
) => desiredLevelRoleIds(config, level).includes(roleId)
