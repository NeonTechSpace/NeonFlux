import {
    LEVELING_LIMITS,
    LEVELING_VOICE_DAILY_STEPS,
    type LevelingRewardMode,
    type LevelingVoice,
} from "@neonflux/contracts/leveling"
import { commands } from "@neontechspace/fluxerly/effect"
import { argument, freeText, wholeNumber } from "./command-arguments.ts"

export type LevelCommand =
    | { type: "help" }
    | { type: "config"; list?: LevelConfigList; next?: boolean }
    | { type: "status" }
    | { type: "module"; enabled: boolean }
    | { type: "rate"; xp: number; cooldown: number }
    /** null turns voice XP off */
    | { type: "voice"; voice: LevelingVoice | null }
    | { type: "exclude"; field: "channels" | "roles"; ids: string[] }
    /** An empty list lets every channel earn XP again */
    | { type: "only"; ids: string[] }
    | { type: "map"; level: number; roleId: string }
    | { type: "unmap"; level: number }
    | { type: "rewards"; rewardMode: LevelingRewardMode }
    | { type: "clear"; confirmed: boolean }
    | { type: "correct"; userId: string; xp: number; reason: string }
    | { type: "reset-member"; userId: string; confirmed: boolean; reason: string }
    | { type: "reset-server"; confirmed: boolean; reason: string }
    | { type: "reconcile"; userId?: string }
    | { type: "audit"; next: boolean }
    /** channelId null posts where the member leveled up. levelUp null turns the messages off */
    | { type: "announce"; levelUp: { channelId: string | null; rewardsOnly: boolean } | null }
/** The one list of the settings that `!level config` names */
export type LevelConfigList = "only" | "channels" | "roles" | "rewards"

const reason = (value: string) => value.trim().length > 0 && value.length <= 500 && !/[\u0000-\u001f\u007f]/.test(value)

export function levelHelp() {
    return [
        "!rank [@user]: XP, level and rank",
        "!leaderboard [next]: Members ordered by XP",
        "!level config: The XP settings and reward roles",
        "!level rate <1-100 XP> <15-3600 seconds>: XP per message and the wait between messages",
        "!level voice <1-100 XP>|off [daily XP]: XP for every 5 minutes in a call, up to 4 hours a day unless a daily XP is named",
        "!level map <1-1000> @role: Give a role at a level",
        "!level rewards stack|replace: Keep earlier reward roles or replace them with the highest earned role",
        "!level module on|off: Turn leveling on or off",
        "Send !level help all for the other commands",
    ].join("\n")
}
/** The forms !level help leaves out, listed by !level help all */
export const levelHelpAll = [
    "!level unmap <level>: Stop giving a level's role",
    "!level config only|channels|roles|rewards [next]: The full list of one setting",
    "!level only channels <IDs...|none>: Only these channels earn XP, up to 500, or none for every channel",
    "!level status: Reward role changes still waiting or blocked",
    "!level exclude channels|roles <IDs...|none>: Channels or roles that earn no XP, up to 500 channels and 250 roles",
    "!level clear [confirm]: Remove every reward role",
    "!level correct @user <0-100000000> <reason>: Set a member's XP",
    "!level reset member @user <reason> [confirm]: Reset one member's XP",
    "!level reset server <reason> [confirm]: Reset everyone's XP",
    "!level reconcile [@user]: Check reward roles again, for everyone or one member",
    "!level audit [next]: Recent XP corrections and resets",
    "!level announce off|here|#channel [rewards]: Post when a member reaches a new level, optionally only levels with a reward role",
]

export function parseLevelCommand(args: readonly string[]): LevelCommand | { error: string } {
    const verb = args[0]?.toLowerCase(),
        error = { error: "Check quoting and values. Use !level help for copyable syntax" }
    if (!verb || (verb === "help" && args.length === 1)) return { type: "help" }
    if (["config", "status"].includes(verb) && args.length === 1) return { type: verb as "config" | "status" }
    if (
        verb === "config" &&
        ["only", "channels", "roles", "rewards"].includes(args[1]!) &&
        (args.length === 2 || (args.length === 3 && args[2] === "next"))
    )
        return { type: "config", list: args[1] as LevelConfigList, next: args.length === 3 }
    if (verb === "module" && args.length === 2 && ["on", "off"].includes(args[1]!))
        return { type: "module", enabled: args[1] === "on" }
    if (verb === "rewards" && args.length === 2 && ["stack", "replace"].includes(args[1]!))
        return { type: "rewards", rewardMode: args[1] as LevelingRewardMode }
    if (verb === "rate" && args.length === 3) {
        const xp = wholeNumber(args[1], ...LEVELING_LIMITS.xpPerMessage),
            cooldown = wholeNumber(args[2], ...LEVELING_LIMITS.cooldownSeconds)
        if (xp !== undefined && cooldown !== undefined) return { type: "rate", xp, cooldown }
    }
    if (verb === "voice" && args.length === 2 && args[1] === "off") return { type: "voice", voice: null }
    if (verb === "voice" && (args.length === 2 || args.length === 3)) {
        const xp = wholeNumber(args[1], ...LEVELING_LIMITS.voiceXp),
            dailyXp =
                args.length === 3
                    ? wholeNumber(args[2], ...LEVELING_LIMITS.voiceDailyXp)
                    : xp && xp * LEVELING_VOICE_DAILY_STEPS
        if (xp !== undefined && dailyXp !== undefined) return { type: "voice", voice: { xp, dailyXp } }
    }
    if (verb === "exclude" && args.length >= 3 && ["channels", "roles"].includes(args[1]!)) {
        const field = args[1] as "channels" | "roles",
            values = args.slice(2),
            ids = values.map((value) =>
                commands.parseArgument(value, field === "channels" ? argument.channel : argument.role),
            )
        if (values.length === 1 && values[0] === "none") return { type: "exclude", field, ids: [] }
        if (
            ids.length <= (field === "channels" ? LEVELING_LIMITS.excludedChannels : LEVELING_LIMITS.excludedRoles) &&
            ids.every((v) => v !== undefined) &&
            new Set(ids).size === ids.length
        )
            return { type: "exclude", field, ids: ids as string[] }
    }
    if (verb === "only" && args.length >= 3 && args[1] === "channels") {
        const values = args.slice(2),
            ids = values.map((value) => commands.parseArgument(value, argument.channel))
        if (values.length === 1 && values[0] === "none") return { type: "only", ids: [] }
        if (
            ids.length <= LEVELING_LIMITS.onlyChannels &&
            ids.every((v) => v !== undefined) &&
            new Set(ids).size === ids.length
        )
            return { type: "only", ids: ids as string[] }
    }
    if (verb === "announce") {
        const rewardsOnly = args.length === 3 && args[2] === "rewards",
            where = args[1] === "here" ? null : commands.parseArgument(args[1], argument.channel)
        if (args.length === 2 && args[1] === "off") return { type: "announce", levelUp: null }
        if ((args.length === 2 || rewardsOnly) && where !== undefined)
            return { type: "announce", levelUp: { channelId: where, rewardsOnly } }
    }
    const level = commands.parseArgument(args[1], { type: "integer", min: 1, max: LEVELING_LIMITS.level }),
        roleId = commands.parseArgument(args[2], argument.role)
    if (verb === "map" && args.length === 3 && level !== undefined && roleId) return { type: "map", level, roleId }
    if (verb === "unmap" && args.length === 2 && level !== undefined) return { type: "unmap", level }
    if (verb === "clear" && args.length <= 2 && (args.length === 1 || args[1] === "confirm"))
        return { type: "clear", confirmed: args[1] === "confirm" }
    const userId = commands.parseArgument(args[1], argument.user)
    const xp = verb === "correct" ? wholeNumber(args[2], 0, 100000000) : undefined
    if (verb === "correct" && userId && xp !== undefined && reason(freeText(args, 3)))
        return { type: "correct", userId, xp, reason: freeText(args, 3) }
    // A final confirm confirms a reset, and the words before it are the reason
    const confirmed = args.at(-1) === "confirm",
        reasonWords = confirmed ? args.slice(0, -1) : args
    const resetUserId = commands.parseArgument(args[2], argument.user)
    if (verb === "reset" && args[1] === "member" && resetUserId && reason(freeText(reasonWords, 3)))
        return { type: "reset-member", userId: resetUserId, reason: freeText(reasonWords, 3), confirmed }
    if (verb === "reset" && args[1] === "server" && reason(freeText(reasonWords, 2)))
        return { type: "reset-server", reason: freeText(reasonWords, 2), confirmed }
    if (verb === "reconcile" && args.length <= 2 && (args.length === 1 || userId))
        return { type: "reconcile", ...(userId ? { userId } : {}) }
    if (verb === "audit" && (args.length === 1 || (args.length === 2 && args[1] === "next")))
        return { type: "audit", next: args.length === 2 }
    return error
}

export function parseRankCommand(args: readonly string[]): { userId?: string } | { error: string } {
    const userId = commands.parseArgument(args[0], argument.user)
    return args.length === 0 ? {} : args.length === 1 && userId ? { userId } : { error: "Use !rank [@user or user ID]" }
}
export function parseLeaderboardCommand(args: readonly string[]): { next: boolean } | { error: string } {
    return args.length === 0 || (args.length === 1 && args[0] === "next")
        ? { next: args.length === 1 }
        : { error: "Use !leaderboard, then !leaderboard next for the next page" }
}
