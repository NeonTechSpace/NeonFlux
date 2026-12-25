import { useRef, useState } from "react"
import type { ReactNode } from "react"
import { isId } from "@neonflux/contracts/common"
import { CopyInstruction } from "./copy-instruction"
import { dmCommand } from "./dm-command"
import { dashboardLocationFromPath } from "./dashboard-location"
import { format } from "@neontechspace/fluxerly/core"
import {
    LEVELING_LIMITS as limits,
    LEVELING_VOICE_DAILY_STEPS,
    LEVELING_XP_CAP,
    levelStartXp,
    levelingRewardMode,
} from "@neonflux/contracts/leveling"
import type { LevelingMapping, LevelingSettingsPatch } from "@neonflux/contracts/leveling"
import type { MilestonesRoute } from "@neonflux/contracts/milestones"
import type { MilestonesKind } from "@neonflux/contracts/publishing-base"
import { ConfigForm, rowCard } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { NumberField, TemplatePicker } from "./configuration-fields"
import { idValue, idsValue, numberValue, templateValue } from "./configuration-values"
import { Item, Items } from "./page-parts"
import { FormInputError, SettingsForm } from "./settings-form"
import type { FormValues } from "./settings-form"
import { SearchPicker } from "./search-picker"
import { messageChannels, publicationChannels, selectableRoles } from "./catalog-options"
import { DisclosureCollapse } from "./neonflux-art"
import {
    changedSettings,
    channelName,
    Choices,
    Fold,
    plural,
    Posted,
    PowerForm,
    settingsBefore,
    Sheet,
    snapshotOf,
    Split,
    useSteps,
    viewerZone,
    zoneName,
} from "./form-parts"

/** How fast levels come, by XP for a message and the seconds until the next one counts */
const speeds = [
    { value: "10/120", label: "Relaxed" },
    { value: "15/60", label: "Steady" },
    { value: "20/60", label: "Quick" },
    { value: "30/45", label: "Fast" },
]
/** XP for every 5 minutes in a call */
const callSpeeds = [
    ["5", "A little"],
    ["10", "Some"],
    ["20", "A lot"],
].map(([value, label]) => ({ value: value!, label: `${label}, ${Number(value) * 12} XP an hour` }))
const messagesTo = (level: number, xp: number) => Math.ceil(levelStartXp(level) / xp)
const chatTime = (seconds: number) =>
    seconds < 5400
        ? plural(Math.max(1, Math.round(seconds / 60)), "minute")
        : plural(Math.round(seconds / 3600), "hour")

/** What a speed means in messages and time, from the first level to a far one */
function Climb({ xp, cooldown }: { xp: number; cooldown: number }) {
    if (!(xp > 0) || !(cooldown > 0)) return null
    return (
        <table className="play-climb" aria-label="Messages each level takes">
            <thead>
                <tr>
                    <th scope="col">Level</th>
                    <th scope="col">Messages</th>
                    <th scope="col">Shortest time</th>
                </tr>
            </thead>
            <tbody>
                {[1, 5, 10, 25, 50].map((level) => (
                    <tr key={level}>
                        <th scope="row">{level}</th>
                        <td>{messagesTo(level, xp).toLocaleString("en")}</td>
                        <td>{chatTime(messagesTo(level, xp) * cooldown)}</td>
                    </tr>
                ))}
            </tbody>
        </table>
    )
}

type SettingsPatch = Required<Pick<LevelingSettingsPatch, "xpPerMessage" | "cooldownSeconds" | "voice">>
const speedSettings = {
    xpPerMessage: (values: FormValues) => numberValue(values.xpPerMessage, ...limits.xpPerMessage, "XP for a message"),
    cooldownSeconds: (values: FormValues) =>
        numberValue(values.cooldownSeconds, ...limits.cooldownSeconds, "the seconds between messages that count"),
    voice: (values: FormValues) =>
        values.voice
            ? {
                  xp: numberValue(values.voiceXp, ...limits.voiceXp, "XP for 5 minutes in a call"),
                  dailyXp: numberValue(values.voiceDailyXp, ...limits.voiceDailyXp, "the most call XP a day"),
              }
            : null,
}
type PlacePatch = Required<Pick<LevelingSettingsPatch, "onlyChannelIds" | "excludedChannelIds" | "excludedRoleIds">>
const placeSettings = {
    onlyChannelIds: (values: FormValues) =>
        idsValue(values.onlyChannelIds, limits.onlyChannels, "channels that earn XP"),
    excludedChannelIds: (values: FormValues) =>
        idsValue(values.excludedChannelIds, limits.excludedChannels, "channels without XP"),
    excludedRoleIds: (values: FormValues) => idsValue(values.excludedRoleIds, limits.excludedRoles, "roles without XP"),
}
const list = (value: string | boolean | undefined) => JSON.parse(String(value)) as string[]
const reasonValue = (value: string | boolean | undefined) => {
    const reason = String(value ?? "").trim()
    if (!reason || reason.length > 500) throw new FormInputError("Enter a reason of 1 to 500 characters")
    return reason
}

export function LevelingSettings(props: ConfigSectionProps<"leveling">) {
    const { settings } = props.remote.data,
        snapshot = snapshotOf(props.remote),
        common = { queue: props.queue, connected: props.connected, jobs: props.remote.jobs },
        picks = { loading: props.catalogLoading, allowManual: props.catalogError, catalog: true },
        expectedRevision = settings.revision,
        replaces = levelingRewardMode(settings) === "replace"
    return (
        <div className="role-section">
            <PowerForm<"leveling">
                section={props}
                title="Levels"
                on={settings.enabled}
                operation={(enabled) => ({ type: "settings", expectedRevision, patch: { enabled } })}
            />
            <ConfigForm<"leveling">
                {...common}
                title="How fast levels come"
                description=""
                fieldLabels={{
                    xpPerMessage: "XP for a message",
                    cooldownSeconds: "Seconds between messages that count",
                    voice: "Time in calls earns XP",
                    voiceXp: "XP for 5 minutes in a call",
                    voiceDailyXp: "Most call XP a day",
                }}
                snapshot={{
                    ...snapshot,
                    values: {
                        xpPerMessage: String(settings.xpPerMessage),
                        cooldownSeconds: String(settings.cooldownSeconds),
                        voice: Boolean(settings.voice),
                        voiceXp: String(settings.voice?.xp ?? 10),
                        voiceDailyXp: String(settings.voice?.dailyXp ?? 10 * LEVELING_VOICE_DAILY_STEPS),
                    },
                }}
                operation={(values, meta) => ({
                    type: "settings",
                    expectedRevision,
                    patch: changedSettings<SettingsPatch>(speedSettings, values, meta.baseValues),
                })}
                expectedBase={(meta, operation) =>
                    operation.type === "settings"
                        ? settingsBefore<SettingsPatch>(speedSettings, operation.patch, meta.baseValues)
                        : undefined
                }
                fields={(values, edit, disabled) => {
                    const speed = `${values.xpPerMessage}/${values.cooldownSeconds}`
                    const callXp = (value: string) => {
                        // The daily limit follows at 4 hours in calls until someone sets another one
                        const daily = (xp: string | boolean | undefined) =>
                            String(Math.min(Number(xp) * LEVELING_VOICE_DAILY_STEPS, limits.voiceDailyXp[1]))
                        if (!values.voiceXp || values.voiceDailyXp === daily(values.voiceXp))
                            edit("voiceDailyXp", daily(value))
                        edit("voiceXp", value)
                    }
                    const known =
                        speeds.some((option) => option.value === speed) &&
                        (!values.voice || callSpeeds.some((option) => option.value === values.voiceXp))
                    return (
                        <>
                            <Choices
                                label="Writing messages"
                                value={speed}
                                options={speeds}
                                disabled={disabled}
                                onChange={(value) => {
                                    const [xp, cooldown] = value.split("/")
                                    edit("xpPerMessage", xp!)
                                    edit("cooldownSeconds", cooldown!)
                                }}
                            />

                            <Climb xp={Number(values.xpPerMessage)} cooldown={Number(values.cooldownSeconds)} />
                            <label>
                                <input
                                    type="checkbox"
                                    checked={Boolean(values.voice)}
                                    disabled={disabled}
                                    onChange={(event) => edit("voice", event.target.checked)}
                                />
                                Time in calls earns XP too
                            </label>
                            {Boolean(values.voice) && (
                                <Choices
                                    label="How much"
                                    value={String(values.voiceXp)}
                                    options={callSpeeds}
                                    disabled={disabled}
                                    onChange={callXp}
                                />
                            )}
                            <Fold summary="Exact numbers" open={!known}>
                                <div className="field-pair">
                                    <NumberField
                                        label="XP for a message"
                                        value={String(values.xpPerMessage)}
                                        onChange={(value) => edit("xpPerMessage", value)}
                                        disabled={disabled}
                                        min={limits.xpPerMessage[0]}
                                        max={limits.xpPerMessage[1]}
                                    />
                                    <NumberField
                                        label="Seconds until the next one counts"
                                        value={String(values.cooldownSeconds)}
                                        onChange={(value) => edit("cooldownSeconds", value)}
                                        disabled={disabled}
                                        min={limits.cooldownSeconds[0]}
                                        max={limits.cooldownSeconds[1]}
                                    />
                                    {Boolean(values.voice) && (
                                        <>
                                            <NumberField
                                                label="XP for 5 minutes in a call"
                                                value={String(values.voiceXp)}
                                                onChange={callXp}
                                                disabled={disabled}
                                                min={limits.voiceXp[0]}
                                                max={limits.voiceXp[1]}
                                            />
                                            <NumberField
                                                label="Most call XP a day"
                                                value={String(values.voiceDailyXp)}
                                                onChange={(value) => edit("voiceDailyXp", value)}
                                                disabled={disabled}
                                                min={limits.voiceDailyXp[0]}
                                                max={limits.voiceDailyXp[1]}
                                            />
                                        </>
                                    )}
                                </div>
                            </Fold>
                        </>
                    )
                }}
            />
            <Sheet title="Roles for reaching a level">
                <ConfigForm<"leveling">
                    {...common}
                    embedded
                    title="Level rewards"
                    description=""
                    fieldLabels={{ mappings: "Rewards" }}
                    snapshot={{
                        ...snapshot,
                        values: {
                            mappings: JSON.stringify([...settings.mappings].sort((a, b) => a.level - b.level)),
                        },
                    }}
                    operation={(values) => {
                        const rows = JSON.parse(String(values.mappings)) as RewardRow[]
                        if (rows.length > limits.rewards)
                            throw new FormInputError(`Choose up to ${limits.rewards} rewards`)
                        const mappings: LevelingMapping[] = rows.map((row) => ({
                            level: numberValue(String(row.level), 1, limits.level, "reward level"),
                            roleId: idValue(row.roleId, "reward role"),
                        }))
                        if (
                            new Set(mappings.map((row) => row.level)).size !== mappings.length ||
                            new Set(mappings.map((row) => row.roleId)).size !== mappings.length
                        )
                            throw new FormInputError("Each reward needs a level and a role of its own")
                        return { type: "mappings", expectedMappingRevision: settings.mappingRevision, mappings }
                    }}
                    fields={(values, edit, disabled) => (
                        <RewardLadder
                            value={String(values.mappings)}
                            onChange={(next) => edit("mappings", next)}
                            disabled={disabled}
                            roles={selectableRoles(props.catalog)}
                            picks={picks}
                            xp={settings.xpPerMessage}
                        />
                    )}
                />
                <ConfigForm<"leveling">
                    {...common}
                    embedded
                    title="Only the highest reward"
                    description=""
                    fieldLabels={{ replace: "Only the highest reward" }}
                    snapshot={{ ...snapshot, values: { replace: replaces } }}
                    operation={(values) => ({
                        type: "settings",
                        expectedRevision,
                        patch: { rewardMode: values.replace ? "replace" : "stack" },
                    })}
                    // Settings saved before this choice existed hold no value, which counts as keeping every role
                    expectedBase={(meta) => ({
                        rewardMode: meta.baseValues.replace
                            ? "replace"
                            : settings.rewardMode === undefined
                              ? null
                              : "stack",
                    })}
                    fields={(values, edit, disabled) => (
                        <label>
                            <input
                                type="checkbox"
                                checked={Boolean(values.replace)}
                                disabled={disabled}
                                onChange={(event) => edit("replace", event.target.checked)}
                            />
                            A new reward takes the earlier role away
                        </label>
                    )}
                />
            </Sheet>
            <ConfigForm<"leveling">
                {...common}
                title="Where it counts"
                description=""
                fieldLabels={{
                    onlyChannelIds: "Channels that earn XP",
                    excludedChannelIds: "Channels without XP",
                    excludedRoleIds: "Roles without XP",
                }}
                snapshot={{
                    ...snapshot,
                    values: {
                        onlyChannelIds: JSON.stringify(settings.onlyChannelIds ?? []),
                        excludedChannelIds: JSON.stringify(settings.excludedChannelIds),
                        excludedRoleIds: JSON.stringify(settings.excludedRoleIds),
                    },
                }}
                operation={(values, meta) => ({
                    type: "settings",
                    expectedRevision,
                    patch: changedSettings<PlacePatch>(placeSettings, values, meta.baseValues),
                })}
                expectedBase={(meta, operation) => {
                    if (operation.type !== "settings") return undefined
                    const before = settingsBefore<PlacePatch>(placeSettings, operation.patch, meta.baseValues)
                    // The server keeps no list while every channel earns XP
                    return Array.isArray(before.onlyChannelIds) && !before.onlyChannelIds.length
                        ? { ...before, onlyChannelIds: null }
                        : before
                }}
                fields={(values, edit, disabled) => (
                    <>
                        <EarningChannels
                            ids={list(values.onlyChannelIds)}
                            onChange={(ids) => edit("onlyChannelIds", JSON.stringify(ids))}
                            disabled={disabled}
                        >
                            {(ids, change) => (
                                <SearchPicker
                                    {...picks}
                                    label="Channels that earn XP"
                                    options={messageChannels(props.catalog)}
                                    multiple
                                    value={ids}
                                    disabled={disabled}
                                    onChange={change}
                                />
                            )}
                        </EarningChannels>
                        <SearchPicker
                            {...picks}
                            label="Channels without XP"
                            options={messageChannels(props.catalog)}
                            multiple
                            value={list(values.excludedChannelIds)}
                            disabled={disabled}
                            onChange={(ids) => edit("excludedChannelIds", JSON.stringify(ids))}
                        />
                        <SearchPicker
                            {...picks}
                            label="Roles without XP"
                            options={selectableRoles(props.catalog)}
                            multiple
                            value={list(values.excludedRoleIds)}
                            disabled={disabled}
                            onChange={(ids) => edit("excludedRoleIds", JSON.stringify(ids))}
                        />
                    </>
                )}
            />
            <ConfigForm<"leveling">
                {...common}
                title="When someone levels up"
                description=""
                fieldLabels={{
                    levelUp: "Message",
                    levelUpChannelId: "Channel",
                    levelUpRewardsOnly: "Only for levels with a reward",
                }}
                snapshot={{
                    ...snapshot,
                    values: {
                        levelUp: !settings.levelUp ? "off" : settings.levelUp.channelId ? "channel" : "here",
                        levelUpChannelId: settings.levelUp?.channelId ?? "",
                        levelUpRewardsOnly: settings.levelUp?.rewardsOnly ?? false,
                    },
                }}
                operation={(values) => ({
                    type: "settings",
                    expectedRevision,
                    patch: { levelUp: levelUpValue(values) },
                })}
                expectedBase={(meta) => ({ levelUp: levelUpValue(meta.baseValues) })}
                fields={(values, edit, disabled) => (
                    <>
                        <Choices
                            label="Say it"
                            value={String(values.levelUp)}
                            onChange={(value) => edit("levelUp", value)}
                            disabled={disabled}
                            options={[
                                { value: "off", label: "Nowhere" },
                                { value: "here", label: "Where they wrote" },
                                { value: "channel", label: "In one channel" },
                            ]}
                        />
                        {values.levelUp === "here" && settings.voice && (
                            <p className="notice">Levels reached in a call are only said when one channel is chosen</p>
                        )}
                        <DisclosureCollapse open={values.levelUp === "channel"}>
                            <SearchPicker
                                {...picks}
                                label="Channel"
                                options={publicationChannels(props.catalog)}
                                value={values.levelUpChannelId ? [String(values.levelUpChannelId)] : []}
                                disabled={disabled}
                                onChange={(ids) => edit("levelUpChannelId", ids[0] ?? "")}
                            />
                        </DisclosureCollapse>
                        <DisclosureCollapse open={values.levelUp !== "off"}>
                            <label>
                                <input
                                    type="checkbox"
                                    checked={Boolean(values.levelUpRewardsOnly)}
                                    disabled={disabled}
                                    onChange={(event) => edit("levelUpRewardsOnly", event.target.checked)}
                                />
                                Only for levels with a reward
                            </label>
                            <div className="play-preview-narrow">
                                <Posted
                                    channel={
                                        values.levelUp === "channel" && values.levelUpChannelId
                                            ? channelName(props.catalog, String(values.levelUpChannelId))
                                            : "general"
                                    }
                                    message={{ content: "@Rin reached level 5" }}
                                />
                            </div>
                        </DisclosureCollapse>
                    </>
                )}
            />
            <Fold summary="Change someone's XP">
                <ConfigForm<"leveling">
                    {...common}
                    embedded
                    title="Change a member's XP"
                    description=""
                    submitLabel="Change XP"
                    resetAfterApplied
                    snapshot={{
                        ...snapshot,
                        values: { userId: "", mode: "set", xp: "0", reason: "", confirm: false },
                    }}
                    operation={(values) => {
                        const reason = reasonValue(values.reason),
                            userId = idValue(values.userId, "member ID")
                        if (values.mode !== "zero")
                            return {
                                type: "adjust",
                                userId,
                                xp: numberValue(values.xp, 0, LEVELING_XP_CAP, "member XP"),
                                reason,
                            }
                        if (!values.confirm) throw new FormInputError("Confirm resetting this member's XP")
                        return { type: "reset-member", userId, confirm: "reset-member" as const, reason }
                    }}
                    fields={(values, edit, disabled) => (
                        <>
                            <div className="field-pair">
                                <label>
                                    Member ID
                                    <input
                                        required
                                        inputMode="numeric"
                                        maxLength={19}
                                        value={String(values.userId)}
                                        disabled={disabled}
                                        onChange={(event) => edit("userId", event.target.value)}
                                    />
                                </label>
                                <label>
                                    Reason
                                    <input
                                        required
                                        maxLength={500}
                                        value={String(values.reason)}
                                        disabled={disabled}
                                        onChange={(event) => edit("reason", event.target.value)}
                                    />
                                </label>
                            </div>
                            <Choices
                                label="New XP"
                                value={String(values.mode)}
                                options={[
                                    { value: "set", label: "An exact amount" },
                                    { value: "zero", label: "Back to zero" },
                                ]}
                                disabled={disabled}
                                onChange={(value) => edit("mode", value)}
                            />
                            {values.mode === "zero" ? (
                                <label className="confirm-check">
                                    <input
                                        type="checkbox"
                                        checked={Boolean(values.confirm)}
                                        disabled={disabled}
                                        onChange={(event) => edit("confirm", event.target.checked)}
                                    />
                                    Yes, set this member's XP to zero
                                </label>
                            ) : (
                                <NumberField
                                    label="Total XP"
                                    value={String(values.xp)}
                                    onChange={(value) => edit("xp", value)}
                                    disabled={disabled}
                                    min={0}
                                    max={LEVELING_XP_CAP}
                                />
                            )}
                        </>
                    )}
                />
            </Fold>
            <Fold summary="Set everyone's XP back to zero">
                <ConfigForm<"leveling">
                    {...common}
                    embedded
                    title="Reset server XP"
                    description=""
                    submitLabel="Reset everyone's XP"
                    resetAfterApplied
                    snapshot={{ ...snapshot, values: { reason: "", confirmText: "" } }}
                    operation={(values) => {
                        if (String(values.confirmText ?? "").trim() !== "RESET")
                            throw new FormInputError("Type RESET to confirm resetting all server XP")
                        return {
                            type: "reset-server",
                            confirm: "reset-server" as const,
                            reason: reasonValue(values.reason),
                        }
                    }}
                    fields={(values, edit, disabled) => (
                        <div className="field-pair">
                            <label>
                                Reason
                                <input
                                    required
                                    maxLength={500}
                                    value={String(values.reason)}
                                    disabled={disabled}
                                    onChange={(event) => edit("reason", event.target.value)}
                                />
                            </label>
                            <label>
                                Type RESET to confirm
                                <input
                                    required
                                    maxLength={16}
                                    value={String(values.confirmText)}
                                    disabled={disabled}
                                    onChange={(event) => edit("confirmText", event.target.value)}
                                />
                            </label>
                        </div>
                    )}
                />
            </Fold>
        </div>
    )
}
function levelUpValue(values: FormValues) {
    if (values.levelUp === "off") return null
    return {
        channelId:
            values.levelUp === "channel" ? idValue(values.levelUpChannelId, "channel for level-up messages") : null,
        rewardsOnly: Boolean(values.levelUpRewardsOnly),
    }
}
/** Every channel earns XP, or only chosen ones. No chosen channel means every channel */
function EarningChannels({
    ids,
    onChange,
    disabled,
    children,
}: {
    ids: string[]
    onChange: (ids: string[]) => void
    disabled: boolean
    children: (ids: string[], change: (ids: string[]) => void) => ReactNode
}) {
    const [chosen, setChosen] = useState(ids.length > 0)
    const only = chosen || ids.length > 0
    return (
        <>
            <Choices
                label="People earn XP in"
                value={only ? "only" : "all"}
                options={[
                    { value: "all", label: "Every channel" },
                    { value: "only", label: "Only chosen channels" },
                ]}
                disabled={disabled}
                onChange={(value) => {
                    setChosen(value === "only")
                    if (value === "all" && ids.length) onChange([])
                }}
            />
            <DisclosureCollapse open={only}>{children(ids, onChange)}</DisclosureCollapse>
        </>
    )
}

type RewardRow = { level: number | string; roleId: string }
/** The rewards from the lowest level up. A changed level moves to its place once the field is left */
function RewardLadder({
    value,
    onChange,
    disabled,
    roles,
    picks,
    xp,
}: {
    value: string
    onChange: (next: string) => void
    disabled: boolean
    roles: ReturnType<typeof selectableRoles>
    picks: { loading?: boolean | undefined; allowManual?: boolean | undefined; catalog?: boolean | undefined }
    xp: number
}) {
    const rows = JSON.parse(value) as RewardRow[]
    const nextIdRef = useRef(0)
    const keysRef = useRef<string[]>([])
    const mint = () => `reward-${++nextIdRef.current}`
    while (keysRef.current.length < rows.length) keysRef.current.push(mint())
    if (keysRef.current.length > rows.length) keysRef.current = keysRef.current.slice(0, rows.length)
    const change = (next: RewardRow[]) => onChange(JSON.stringify(next))
    const set = (index: number, patch: Partial<RewardRow>) =>
        change(rows.map((current, i) => (i === index ? { ...current, ...patch } : current)))
    const sort = () => {
        const order = rows.map((_, index) => index).sort((a, b) => Number(rows[a]!.level) - Number(rows[b]!.level))
        if (order.every((from, to) => from === to)) return
        keysRef.current = order.map((index) => keysRef.current[index]!)
        change(order.map((index) => rows[index]!))
    }
    const highest = Math.max(0, ...rows.map((row) => Number(row.level) || 0))
    return (
        <>
            {rows.length > 0 && (
                <ol className="play-ladder">
                    {rows.map((row, index) => {
                        const level = Number(row.level)
                        return (
                            <li key={keysRef.current[index]}>
                                <label className="play-ladder-level">
                                    <span aria-hidden="true">Level</span>
                                    <input
                                        type="number"
                                        inputMode="numeric"
                                        required
                                        min={1}
                                        max={limits.level}
                                        aria-label={`Reward level ${index + 1}`}
                                        value={String(row.level)}
                                        disabled={disabled}
                                        onChange={(event) => set(index, { level: event.target.value })}
                                        onBlur={sort}
                                    />
                                </label>
                                <div className="play-ladder-role">
                                    {roles.length > 0 ? (
                                        <select
                                            required
                                            aria-label={`Reward role ${index + 1}`}
                                            value={row.roleId}
                                            disabled={disabled}
                                            onChange={(event) => set(index, { roleId: event.target.value })}
                                        >
                                            <option value="">Choose a role</option>
                                            {row.roleId && !roles.some((role) => role.id === row.roleId) && (
                                                <option value={row.roleId}>Unavailable role ({row.roleId})</option>
                                            )}
                                            {roles.map((role) => (
                                                <option
                                                    key={role.id}
                                                    value={role.id}
                                                    disabled={
                                                        role.id !== row.roleId &&
                                                        rows.some((other) => other.roleId === role.id)
                                                    }
                                                >
                                                    {role.name}
                                                </option>
                                            ))}
                                        </select>
                                    ) : (
                                        <SearchPicker
                                            {...picks}
                                            label={`Reward role ${index + 1}`}
                                            options={roles}
                                            value={row.roleId ? [row.roleId] : []}
                                            disabled={disabled}
                                            onChange={(ids) => set(index, { roleId: ids[0] ?? "" })}
                                        />
                                    )}
                                    {level >= 1 && level <= limits.level && (
                                        <small>{plural(messagesTo(level, xp), "message")}</small>
                                    )}
                                </div>
                                <button
                                    type="button"
                                    className="quiet"
                                    aria-label={`Remove reward ${index + 1}`}
                                    disabled={disabled}
                                    onClick={() => {
                                        keysRef.current = keysRef.current.filter((_, i) => i !== index)
                                        change(rows.filter((_, i) => i !== index))
                                    }}
                                >
                                    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                                        <path d="M6 6l12 12M18 6L6 18" />
                                    </svg>
                                </button>
                            </li>
                        )
                    })}
                </ol>
            )}
            {rows.length < limits.rewards ? (
                <button
                    type="button"
                    className="secondary"
                    disabled={disabled}
                    onClick={() => {
                        keysRef.current = [...keysRef.current, mint()]
                        const level = [5, 10, 20, 30, 50, 75, 100].find((step) => step > highest) ?? highest + 25
                        change([...rows, { level: Math.min(level, limits.level), roleId: "" }])
                    }}
                >
                    Add a reward
                </button>
            ) : (
                <p className="notice">That is every reward a server can have, {limits.rewards} of them</p>
            )}
            <Fold summary="Add many at once">
                <PasteRewards
                    rows={rows}
                    disabled={disabled}
                    onChange={(next, replace) => {
                        if (replace) keysRef.current = Array.from({ length: next.length }, () => mint())
                        change(next)
                    }}
                />
            </Fold>
        </>
    )
}
/**
 * Adds many rewards at once from pasted text, each a level and a role ID or mention, split by commas or lines, or replaces the list with
 * them. Rewards that are invalid, repeat a level or role, or pass the limit stay in the box
 */
function PasteRewards({
    rows,
    disabled,
    onChange,
}: {
    rows: RewardRow[]
    disabled?: boolean | undefined
    onChange: (next: RewardRow[], replace: boolean) => void
}) {
    const [text, setText] = useState(""),
        [note, setNote] = useState("")
    const apply = (replace: boolean) => {
        const next = replace ? [] : [...rows],
            left: string[] = []
        for (const entry of text.split(/[,\r\n]+/).map((line) => line.trim())) {
            if (!entry) continue
            const match = /^(\d{1,4})\s+(\S+)$/.exec(entry),
                level = Number(match?.[1]),
                rawRole = match?.[2] ?? "",
                parsedRole = format.tryParseMention(rawRole),
                roleId = parsedRole.ok && parsedRole.value.kind === "role" ? parsedRole.value.id : rawRole
            if (
                !match ||
                level < 1 ||
                level > limits.level ||
                !isId(roleId) ||
                next.length >= limits.rewards ||
                next.some((row) => Number(row.level) === level || row.roleId === roleId)
            )
                left.push(entry)
            else next.push({ level, roleId })
        }
        onChange(next, replace)
        setText(left.join("\n"))
        setNote(
            `The list now holds ${next.length}` +
                (left.length
                    ? `. ${left.length} left in the box, each needs a level from 1 to ${limits.level} and a role not used yet, and the list holds at most ${limits.rewards}`
                    : ""),
        )
    }
    return (
        <div className="paste-rows">
            <label>
                One reward per line: A level and a role ID or mention
                <textarea
                    value={text}
                    rows={4}
                    placeholder={"5 <@&123>\n10 <@&456>"}
                    disabled={disabled}
                    onChange={(event) => setText(event.target.value)}
                />
            </label>
            <div className="paste-rows-actions">
                <button
                    type="button"
                    className="secondary"
                    disabled={disabled || !text.trim()}
                    onClick={() => apply(false)}
                >
                    Add rewards
                </button>
                <button
                    type="button"
                    className="secondary"
                    disabled={disabled || !text.trim()}
                    onClick={() => apply(true)}
                >
                    Replace the rewards with these
                </button>
                {rows.length > 0 && (
                    <button type="button" className="quiet" disabled={disabled} onClick={() => onChange([], true)}>
                        Remove all rewards
                    </button>
                )}
            </div>
            {note && (
                <p role="status" className="field-help">
                    {note}
                </p>
            )}
        </div>
    )
}
function MilestoneInvite({ kind, channelId, serverId }: { kind: MilestonesKind; channelId: string; serverId: string }) {
    const multi =
        typeof window !== "undefined" && dashboardLocationFromPath(window.location.pathname)?.server === serverId
    const action = kind === "birthday" ? "birthday set MM-DD" : "anniversary on"
    const command = dmCommand(`!milestone ${action} confirm ${channelId}`, serverId, multi)
    const instruction =
        `For a public ${kind === "birthday" ? "birthday" : "join anniversary"} post in <#${channelId}>, DM NeonFlux: ${command}` +
        (kind === "birthday" ? " (replace MM-DD with month and day only)" : "")
    return (
        <div className="play-callout">
            <div>
                <p>Only members who send this are celebrated</p>
                <CopyInstruction text={instruction} label="Copy this for members" />
            </div>
        </div>
    )
}
const zones = ["UTC", ...Intl.supportedValuesOf("timeZone")].map((zone) => ({ id: zone, name: zone }))
const milestoneKinds = {
    birthday: "Birthdays",
    anniversary: "Join anniversaries",
} as const
export function MilestoneSettings(props: ConfigSectionProps<"milestones">) {
    const { data, jobs } = props.remote,
        snapshot = snapshotOf(props.remote),
        common = { queue: props.queue, connected: props.connected, jobs },
        run = useSteps(props)
    const noTemplates =
        !props.templates?.some((row) => row.kind === "template") &&
        !props.templatesLoading &&
        !props.templatesError &&
        !props.templatesHasMore
    return (
        <div className="role-section">
            <PowerForm<"milestones">
                section={props}
                title="Birthdays and anniversaries"
                on={data.settings.enabled}
                operation={(enabled) => ({ type: "settings", expectedRevision: data.settings.revision, enabled })}
            />
            <Items label="Celebrations">
                {(["birthday", "anniversary"] as MilestonesKind[]).map((kind) => {
                    const route = data.routes.find((row) => row.kind === kind),
                        name = milestoneKinds[kind]
                    const { missing, card } = rowCard(common, props.removedDefinitions, kind)
                    return (
                        <Item
                            key={kind}
                            row={kind}
                            name={name}
                            about={
                                route
                                    ? `At ${route.time} in #${channelName(props.catalog, route.channelId)}`
                                    : undefined
                            }
                            state={!route ? "off" : route.enabled && data.settings.enabled ? "on" : "off"}
                        >
                            {() => (
                                <>
                                    {missing && (
                                        <p className="notice" role="status">
                                            Not in loaded pages. This draft is kept for copying. Load remaining pages to
                                            check whether it moved
                                        </p>
                                    )}
                                    {route && !missing && (
                                        <MilestoneInvite
                                            kind={kind}
                                            channelId={route.channelId}
                                            serverId={props.remote.serverId}
                                        />
                                    )}
                                    {noTemplates && !route ? (
                                        <div className="play-callout">
                                            <p>
                                                No saved message with{" "}
                                                {kind === "birthday" ? "{user}" : "{user} and {years}"} in it yet
                                            </p>
                                            {props.openSection && (
                                                <button
                                                    type="button"
                                                    className="button"
                                                    onClick={() => props.openSection?.("publishing")}
                                                >
                                                    Write the message
                                                </button>
                                            )}
                                        </div>
                                    ) : (
                                        <SettingsForm
                                            {...card}
                                            embedded
                                            draftKey={`milestone:${kind}`}
                                            title={name}
                                            description=""
                                            submitLabel={route ? "Save changes" : `Start posting ${name.toLowerCase()}`}
                                            fieldLabels={{
                                                channelId: "Channel",
                                                time: "Time of day",
                                                zone: "Time zone",
                                                fold: "If the time comes twice",
                                                source: "Message",
                                            }}
                                            snapshot={{
                                                ...snapshot,
                                                values: {
                                                    channelId: route?.channelId ?? "",
                                                    zone: route?.zone ?? viewerZone(),
                                                    time: route?.time ?? "09:00",
                                                    fold: route?.fold ?? "earlier",
                                                    source: route
                                                        ? JSON.stringify({ kind: "template", ...route.template })
                                                        : "",
                                                },
                                            }}
                                            save={async (values, expectedRevision) => {
                                                const source = templateValue(values.source),
                                                    settings = {
                                                        channelId: idValue(values.channelId, "channel for the posts"),
                                                        zone: String(values.zone),
                                                        time: String(values.time),
                                                        fold: values.fold as "reject" | "earlier" | "later",
                                                        template: { name: source.name, revision: source.revision },
                                                    }
                                                const revision = (rows: typeof data.routes) =>
                                                    rows.find((row) => row.kind === kind)?.revision ?? 0
                                                return run(
                                                    [
                                                        ({ routes }) => ({
                                                            type: "configure",
                                                            kind,
                                                            expectedRevision: revision(routes),
                                                            ...settings,
                                                        }),
                                                        // A first setup starts at once, as its button says
                                                        ({ routes }) =>
                                                            route || routes.find((row) => row.kind === kind)?.enabled
                                                                ? undefined
                                                                : {
                                                                      type: "enable",
                                                                      kind,
                                                                      expectedRevision: revision(routes),
                                                                  },
                                                    ],
                                                    expectedRevision,
                                                )
                                            }}
                                            fields={(values, edit, disabled) => (
                                                <Split
                                                    preview={
                                                        <MilestonePost
                                                            route={route}
                                                            values={values}
                                                            catalog={props.catalog}
                                                            kind={kind}
                                                        />
                                                    }
                                                >
                                                    <SearchPicker
                                                        catalog
                                                        label="Channel"
                                                        options={publicationChannels(props.catalog)}
                                                        loading={props.catalogLoading}
                                                        allowManual={props.catalogError}
                                                        value={values.channelId ? [String(values.channelId)] : []}
                                                        onChange={(ids) => edit("channelId", ids[0] ?? "")}
                                                        disabled={disabled}
                                                    />
                                                    {route && values.channelId !== route.channelId && (
                                                        <p className="field-help">
                                                            Everyone has to sign up again after a move
                                                        </p>
                                                    )}
                                                    <label>
                                                        Time of day, {zoneName(values.zone)}
                                                        <input
                                                            required
                                                            type="time"
                                                            step={60}
                                                            value={String(values.time)}
                                                            disabled={disabled}
                                                            onChange={(event) => edit("time", event.target.value)}
                                                        />
                                                    </label>
                                                    <TemplatePicker
                                                        templates={props.templates}
                                                        loading={props.templatesLoading}
                                                        error={props.templatesError}
                                                        loadMore={props.loadTemplatesPage}
                                                        hasMore={props.templatesHasMore}
                                                        follows
                                                        label="Message"
                                                        value={String(values.source)}
                                                        onChange={(value) => edit("source", value)}
                                                        disabled={disabled}
                                                    />
                                                    <Fold summary="More options">
                                                        <SearchPicker
                                                            label="Time zone"
                                                            options={zones}
                                                            value={values.zone ? [String(values.zone)] : []}
                                                            disabled={disabled}
                                                            onChange={(ids) => edit("zone", ids[0] ?? "")}
                                                        />
                                                        <Choices
                                                            label="If the clocks change and the time comes twice"
                                                            value={String(values.fold)}
                                                            onChange={(value) => edit("fold", value)}
                                                            disabled={disabled}
                                                            options={[
                                                                { value: "earlier", label: "The first one" },
                                                                { value: "later", label: "The second one" },
                                                                { value: "reject", label: "Skip that day" },
                                                            ]}
                                                        />
                                                    </Fold>
                                                </Split>
                                            )}
                                        />
                                    )}
                                    {route && (
                                        <div className="play-acts">
                                            <ConfigForm<"milestones">
                                                {...card}
                                                embedded
                                                draftKey={`milestone-on:${kind}`}
                                                title={`Post ${name.toLowerCase()}`}
                                                description=""
                                                fieldLabels={{ enabled: `Post ${name.toLowerCase()}` }}
                                                snapshot={{ ...snapshot, values: { enabled: route.enabled } }}
                                                operation={(values) => ({
                                                    type: values.enabled ? "enable" : "disable",
                                                    kind,
                                                    expectedRevision: route.revision,
                                                })}
                                                fields={(values, edit, disabled) => (
                                                    <label>
                                                        <input
                                                            type="checkbox"
                                                            checked={Boolean(values.enabled)}
                                                            disabled={disabled}
                                                            onChange={(event) => edit("enabled", event.target.checked)}
                                                        />
                                                        Post {name.toLowerCase()}
                                                    </label>
                                                )}
                                            />
                                            <ConfigForm<"milestones">
                                                {...card}
                                                embedded
                                                draftKey={`milestone-clear:${kind}`}
                                                title={`Clear ${name.toLowerCase()}`}
                                                description="Forgets the channel, time and message"
                                                submitUnchanged
                                                snapshot={{ ...snapshot, values: {}, context: route.revision }}
                                                submitLabel={`Clear ${name.toLowerCase()}`}
                                                operation={() => ({
                                                    type: "clear",
                                                    kind,
                                                    expectedRevision: route.revision,
                                                })}
                                                fields={() => null}
                                            />
                                        </div>
                                    )}
                                </>
                            )}
                        </Item>
                    )
                })}
            </Items>
        </div>
    )
}
/** The saved message with a made-up member in it. Another choice shows only after saving, since the page never loads its text */
function MilestonePost({
    route,
    values,
    catalog,
    kind,
}: {
    route: MilestonesRoute | undefined
    values: FormValues
    catalog: ConfigSectionProps<"milestones">["catalog"]
    kind: MilestonesKind
}) {
    const channel = values.channelId ? channelName(catalog, String(values.channelId)) : undefined,
        same = route && values.source && templateValue(values.source).name === route.template.name
    const fill = <T,>(value: T): T =>
        JSON.parse(
            JSON.stringify(value)
                .replaceAll("{user}", "@Rin")
                .replaceAll("{server}", "this server")
                .replaceAll("{years}", "3"),
        ) as T
    return (
        <Posted
            channel={channel}
            message={
                same
                    ? fill(route.content)
                    : { content: kind === "birthday" ? "Happy birthday, @Rin!" : "@Rin joined 3 years ago today!" }
            }
        />
    )
}
