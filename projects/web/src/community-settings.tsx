import { useRef, useState } from "react"
import { isId } from "@neonflux/contracts/common"
import { CopyInstruction } from "./copy-instruction"
import { dmCommand } from "./dm-command"
import { dashboardLocationFromPath } from "./dashboard-location"
import { FluxerMessagePreview } from "./fluxer-preview"
import { ChannelType, format } from "@neontechspace/fluxerly/core"
import { LEVELING_LIMITS as limits, LEVELING_XP_CAP, levelingRewardMode } from "@neonflux/contracts/leveling"
import type { LevelingMapping, LevelingRewardMode } from "@neonflux/contracts/leveling"
import type { MilestonesKind } from "@neonflux/contracts/publishing-base"
import { ConfigForm, ConfigurationPages, rowCard } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { ChoiceField, NumberField, TemplatePicker } from "./configuration-fields"
import { idValue, idsValue, numberValue, templateValue } from "./configuration-values"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"
import { SearchPicker } from "./search-picker"
import { messageChannels, postChannels, publicationChannels, selectableRoles } from "./catalog-options"
import { FeaturePresetsBar, applyPresetToEdit } from "./feature-presets"
import type { FeaturePreset } from "./feature-presets"
import { DisclosureCollapse } from "./neonflux-art"

const LEVELING_PRESETS: readonly FeaturePreset<FormValues>[] = [
    {
        id: "casual",
        label: "Casual chat",
        summary: "10 XP · 120s cooldown · reward-only notices",
        values: {
            enabled: true,
            xpPerMessage: "10",
            cooldownSeconds: "120",
            levelUp: "here",
            levelUpRewardsOnly: true,
            rewardMode: "stack",
        },
    },
    {
        id: "gaming",
        label: "Active gaming",
        summary: "20 XP · 60s cooldown · in-channel notices",
        values: {
            enabled: true,
            xpPerMessage: "20",
            cooldownSeconds: "60",
            levelUp: "here",
            levelUpRewardsOnly: false,
            rewardMode: "stack",
        },
    },
    {
        id: "fast",
        label: "Fast climb",
        summary: "30 XP · 45s cooldown · in-channel notices",
        values: {
            enabled: true,
            xpPerMessage: "30",
            cooldownSeconds: "45",
            levelUp: "here",
            levelUpRewardsOnly: false,
            rewardMode: "stack",
        },
    },
]

export function LevelingSettings(props: ConfigSectionProps<"leveling">) {
    const { data, configRevision: revision, jobs } = props.remote,
        { settings } = data,
        common = { queue: props.queue, connected: props.connected, jobs },
        picks = { loading: props.catalogLoading, allowManual: props.catalogError, catalog: true }
    return (
        <div className="role-section">
            <ConfigForm<"leveling">
                {...common}
                title="Leveling"
                description="Configure message XP, cooldown, the channels that earn XP and exclusions. This does not change existing member scores"
                snapshot={{
                    revision,
                    values: {
                        enabled: settings.enabled,
                        xpPerMessage: String(settings.xpPerMessage),
                        cooldownSeconds: String(settings.cooldownSeconds),
                        onlyChannelIds: JSON.stringify(settings.onlyChannelIds ?? []),
                        excludedChannelIds: JSON.stringify(settings.excludedChannelIds),
                        excludedRoleIds: JSON.stringify(settings.excludedRoleIds),
                        levelUp: !settings.levelUp ? "off" : settings.levelUp.channelId ? "channel" : "here",
                        levelUpChannelId: settings.levelUp?.channelId ?? "",
                        levelUpRewardsOnly: settings.levelUp?.rewardsOnly ?? false,
                        rewardMode: levelingRewardMode(settings),
                    },
                }}
                operation={(values) => ({
                    type: "settings",
                    expectedRevision: settings.revision,
                    patch: {
                        enabled: Boolean(values.enabled),
                        xpPerMessage: numberValue(values.xpPerMessage, ...limits.xpPerMessage, "XP per message"),
                        cooldownSeconds: numberValue(
                            values.cooldownSeconds,
                            ...limits.cooldownSeconds,
                            "XP cooldown seconds",
                        ),
                        onlyChannelIds: idsValue(values.onlyChannelIds, limits.onlyChannels, "channels that earn XP"),
                        excludedChannelIds: idsValue(
                            values.excludedChannelIds,
                            limits.excludedChannels,
                            "excluded XP channels",
                        ),
                        excludedRoleIds: idsValue(values.excludedRoleIds, limits.excludedRoles, "excluded XP roles"),
                        levelUp:
                            values.levelUp === "off"
                                ? null
                                : {
                                      channelId:
                                          values.levelUp === "channel"
                                              ? idValue(values.levelUpChannelId, "level-up message channel")
                                              : null,
                                      rewardsOnly: Boolean(values.levelUpRewardsOnly),
                                  },
                        rewardMode: values.rewardMode === "replace" ? ("replace" as LevelingRewardMode) : "stack",
                    },
                })}
                fields={(values, edit, disabled) => (
                    <>
                        <FeaturePresetsBar
                            presets={LEVELING_PRESETS}
                            values={values}
                            apply={applyPresetToEdit(edit)}
                            disabled={disabled}
                        />
                        <label>
                            <input
                                type="checkbox"
                                checked={Boolean(values.enabled)}
                                disabled={disabled}
                                onChange={(event) => edit("enabled", event.target.checked)}
                            />
                            Leveling enabled
                        </label>
                        <NumberField
                            label="XP per message"
                            value={String(values.xpPerMessage)}
                            onChange={(value) => edit("xpPerMessage", value)}
                            disabled={disabled}
                            min={limits.xpPerMessage[0]}
                            max={limits.xpPerMessage[1]}
                        />
                        <NumberField
                            label="XP cooldown (seconds)"
                            value={String(values.cooldownSeconds)}
                            onChange={(value) => edit("cooldownSeconds", value)}
                            disabled={disabled}
                            min={limits.cooldownSeconds[0]}
                            max={limits.cooldownSeconds[1]}
                        />
                        <SearchPicker
                            {...picks}
                            label="Channels that earn XP"
                            options={messageChannels(props.catalog)}
                            multiple
                            value={JSON.parse(String(values.onlyChannelIds)) as string[]}
                            disabled={disabled}
                            onChange={(ids) => edit("onlyChannelIds", JSON.stringify(ids))}
                        />
                        <SearchPicker
                            {...picks}
                            label="Excluded XP channels"
                            options={messageChannels(props.catalog)}
                            multiple
                            value={JSON.parse(String(values.excludedChannelIds)) as string[]}
                            disabled={disabled}
                            onChange={(ids) => edit("excludedChannelIds", JSON.stringify(ids))}
                        />
                        <SearchPicker
                            {...picks}
                            label="Excluded XP roles"
                            options={selectableRoles(props.catalog)}
                            multiple
                            value={JSON.parse(String(values.excludedRoleIds)) as string[]}
                            disabled={disabled}
                            onChange={(ids) => edit("excludedRoleIds", JSON.stringify(ids))}
                        />
                        <p className="field-help">
                            Leave the channels that earn XP empty and every channel earns XP. Excluded channels and
                            roles apply either way. Up to {limits.onlyChannels} channels in each channel list and{" "}
                            {limits.excludedRoles} excluded roles. Paste several IDs or mentions, split by spaces,
                            commas or lines, to add them at once
                        </p>
                        <ChoiceField
                            label="Reward role mode"
                            value={String(values.rewardMode)}
                            onChange={(value) => edit("rewardMode", value)}
                            disabled={disabled}
                            options={[
                                { value: "stack", label: "Stack (keep earlier reward roles)" },
                                { value: "replace", label: "Replace (keep only the highest earned role)" },
                            ]}
                        />
                        <ChoiceField
                            label="Level-up messages"
                            value={String(values.levelUp)}
                            onChange={(value) => edit("levelUp", value)}
                            disabled={disabled}
                            options={[
                                { value: "off", label: "Off" },
                                { value: "here", label: "Where the member levels up" },
                                { value: "channel", label: "In one channel" },
                            ]}
                        />
                        <DisclosureCollapse open={values.levelUp === "channel"}>
                            <SearchPicker
                                {...picks}
                                label="Level-up message channel"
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
                                Only levels with a reward role
                            </label>
                        </DisclosureCollapse>
                    </>
                )}
            />
            <ConfigForm<"leveling">
                {...common}
                title="Level reward roles"
                description="Give roles at set levels. Removing a reward may remove that role from members"
                snapshot={{ revision, values: { mappings: JSON.stringify(settings.mappings) } }}
                operation={(values) => {
                    const rows = JSON.parse(String(values.mappings)) as Array<{
                        level: number | string
                        roleId: string
                    }>
                    if (rows.length > limits.rewards)
                        throw new FormInputError(`Choose up to ${limits.rewards} reward mappings`)
                    const mappings: LevelingMapping[] = rows.map((row) => ({
                        level: numberValue(String(row.level), 1, limits.level, "reward level"),
                        roleId: idValue(row.roleId, "reward role"),
                    }))
                    if (
                        new Set(mappings.map((row) => row.level)).size !== mappings.length ||
                        new Set(mappings.map((row) => row.roleId)).size !== mappings.length
                    )
                        throw new FormInputError("Each reward needs a distinct level and role")
                    return { type: "mappings", expectedMappingRevision: settings.mappingRevision, mappings }
                }}
                fields={(values, edit, disabled) => (
                    <LevelRewardFields
                        value={String(values.mappings)}
                        onChange={(next) => edit("mappings", next)}
                        disabled={disabled}
                        roles={selectableRoles(props.catalog)}
                        picks={picks}
                    />
                )}
            />
            <details>
                <summary>Member maintenance · Adjust or reset XP</summary>
                <div className="role-section">
                    <ConfigForm<"leveling">
                        {...common}
                        title="Adjust member XP"
                        description="Set a member's total XP to an exact value. Reward roles update on the next leveling pass. Needs Owner or Administrator"
                        submitLabel="Adjust XP"
                        resetAfterApplied
                        snapshot={{ revision, values: { userId: "", xp: "0", reason: "" } }}
                        operation={(values) => {
                            const reason = String(values.reason ?? "").trim()
                            if (!reason || reason.length > 500)
                                throw new FormInputError("Enter a reason of 1 to 500 characters")
                            return {
                                type: "adjust",
                                userId: idValue(values.userId, "member ID"),
                                xp: numberValue(values.xp, 0, LEVELING_XP_CAP, "member XP"),
                                reason,
                            }
                        }}
                        fields={(values, edit, disabled) => (
                            <>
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
                                <NumberField
                                    label="New total XP"
                                    value={String(values.xp)}
                                    onChange={(value) => edit("xp", value)}
                                    disabled={disabled}
                                    min={0}
                                    max={LEVELING_XP_CAP}
                                />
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
                            </>
                        )}
                    />
                    <ConfigForm<"leveling">
                        {...common}
                        title="Reset member XP"
                        description="Set one member's XP back to zero. Needs Owner or Administrator"
                        submitLabel="Reset member XP"
                        resetAfterApplied
                        snapshot={{ revision, values: { userId: "", reason: "", confirm: false } }}
                        operation={(values) => {
                            if (!values.confirm) throw new FormInputError("Confirm resetting this member's XP")
                            const reason = String(values.reason ?? "").trim()
                            if (!reason || reason.length > 500)
                                throw new FormInputError("Enter a reason of 1 to 500 characters")
                            return {
                                type: "reset-member",
                                userId: idValue(values.userId, "member ID"),
                                confirm: "reset-member" as const,
                                reason,
                            }
                        }}
                        fields={(values, edit, disabled) => (
                            <>
                                <label>
                                    Reset member ID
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
                                    Reset member reason
                                    <input
                                        required
                                        maxLength={500}
                                        value={String(values.reason)}
                                        disabled={disabled}
                                        onChange={(event) => edit("reason", event.target.value)}
                                    />
                                </label>
                                <label>
                                    <input
                                        type="checkbox"
                                        className="confirm-check"
                                        checked={Boolean(values.confirm)}
                                        disabled={disabled}
                                        onChange={(event) => edit("confirm", event.target.checked)}
                                    />
                                    Confirm resetting this member's XP to zero
                                </label>
                            </>
                        )}
                    />
                </div>
            </details>
            <details>
                <summary>Server maintenance · Reset XP for everyone</summary>
                <div className="role-section">
                    <ConfigForm<"leveling">
                        {...common}
                        title="Reset server XP"
                        description="Reset all member XP in this server to zero (Owner or Admin only)"
                        submitLabel="Reset server XP"
                        resetAfterApplied
                        snapshot={{ revision, values: { reason: "", confirmText: "" } }}
                        operation={(values) => {
                            if (String(values.confirmText ?? "").trim() !== "RESET")
                                throw new FormInputError("Type RESET to confirm resetting all server XP")
                            const reason = String(values.reason ?? "").trim()
                            if (!reason || reason.length > 500)
                                throw new FormInputError("Enter a reason of 1 to 500 characters")
                            return {
                                type: "reset-server",
                                confirm: "reset-server" as const,
                                reason,
                            }
                        }}
                        fields={(values, edit, disabled) => (
                            <>
                                <label>
                                    Server reset reason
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
                            </>
                        )}
                    />
                </div>
            </details>
        </div>
    )
}
type RewardRow = { level: number | string; roleId: string }
function LevelRewardFields({
    value,
    onChange,
    disabled,
    roles,
    picks,
}: {
    value: string
    onChange: (next: string) => void
    disabled: boolean
    roles: ReturnType<typeof selectableRoles>
    picks: { loading?: boolean | undefined; allowManual?: boolean | undefined; catalog?: boolean | undefined }
}) {
    const rows = JSON.parse(value) as RewardRow[]
    const nextIdRef = useRef(0)
    const keysRef = useRef<string[]>([])
    const mint = () => `reward-${++nextIdRef.current}`
    while (keysRef.current.length < rows.length) keysRef.current.push(mint())
    if (keysRef.current.length > rows.length) keysRef.current = keysRef.current.slice(0, rows.length)
    const change = (next: RewardRow[]) => onChange(JSON.stringify(next))
    return (
        <>
            {rows.map((row, index) => (
                <fieldset className="mapping-row" key={keysRef.current[index]}>
                    <legend>Reward {index + 1}</legend>
                    <NumberField
                        label={`Reward level ${index + 1}`}
                        value={String(row.level)}
                        onChange={(level) =>
                            change(rows.map((current, i) => (i === index ? { ...current, level } : current)))
                        }
                        disabled={disabled}
                        min={1}
                        max={limits.level}
                    />
                    <SearchPicker
                        {...picks}
                        label={`Reward role ${index + 1}`}
                        options={roles}
                        value={row.roleId ? [row.roleId] : []}
                        disabled={disabled}
                        onChange={(ids) =>
                            change(
                                rows.map((current, i) =>
                                    i === index ? { ...current, roleId: ids[0] ?? "" } : current,
                                ),
                            )
                        }
                    />
                    <button
                        type="button"
                        className="secondary"
                        disabled={disabled}
                        onClick={() => {
                            keysRef.current = keysRef.current.filter((_, i) => i !== index)
                            change(rows.filter((_, i) => i !== index))
                        }}
                    >
                        Remove reward {index + 1}
                    </button>
                </fieldset>
            ))}
            <button
                type="button"
                className="secondary"
                disabled={disabled || rows.length >= limits.rewards}
                onClick={() => {
                    keysRef.current = [...keysRef.current, mint()]
                    change([...rows, { level: 1, roleId: "" }])
                }}
            >
                Add level reward
            </button>
            <PasteRewards
                rows={rows}
                disabled={disabled}
                onChange={(next, replace) => {
                    if (replace) keysRef.current = Array.from({ length: next.length }, () => mint())
                    change(next)
                }}
            />
            {rows.length > 0 && (
                <button
                    type="button"
                    className="secondary"
                    disabled={disabled}
                    onClick={() => {
                        keysRef.current = []
                        change([])
                    }}
                >
                    Remove all level rewards
                </button>
            )}
            <p className="field-help">Up to {limits.rewards} rewards, as many as a server has roles</p>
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
                Add several rewards, a level and a role ID or mention each, split by commas or lines
                <textarea value={text} rows={4} disabled={disabled} onChange={(event) => setText(event.target.value)} />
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
    return <CopyInstruction text={instruction} label="Copy opt-in instructions" />
}
const milestoneLabels = { birthday: "Birthday", anniversary: "Join anniversary" }
export function MilestoneSettings(props: ConfigSectionProps<"milestones">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs },
        templates = {
            templates: props.templates,
            loading: props.templatesLoading,
            error: props.templatesError,
            loadMore: props.loadTemplatesPage,
            hasMore: props.templatesHasMore,
        }
    return (
        <div className="role-section">
            <ConfigForm<"milestones">
                {...common}
                title="Milestones"
                description="Birthday and join-anniversary announcements require member opt-in"
                snapshot={{ revision, values: { enabled: data.settings.enabled } }}
                operation={(values) => ({
                    type: "settings",
                    expectedRevision: data.settings.revision,
                    enabled: Boolean(values.enabled),
                })}
                fields={(values, edit, disabled) => (
                    <label>
                        <input
                            type="checkbox"
                            checked={Boolean(values.enabled)}
                            disabled={disabled}
                            onChange={(event) => edit("enabled", event.target.checked)}
                        />
                        Milestones enabled
                    </label>
                )}
            />
            {(["birthday", "anniversary"] as MilestonesKind[]).map((kind) => {
                const route = data.routes.find((route) => route.kind === kind),
                    title = milestoneLabels[kind]
                const { missing, card } = rowCard(common, props.removedDefinitions, kind)
                return (
                    <details key={kind}>
                        <summary>
                            {title}:{" "}
                            {!route
                                ? "No announcement channel"
                                : !route.enabled || !data.settings.enabled
                                  ? "Configured · Paused"
                                  : "Enabled · Members must opt in"}
                            {route &&
                                !missing &&
                                " · " +
                                    (props.catalog?.channels.find((channel) => channel.id === route.channelId)?.name ??
                                        "Channel " + route.channelId)}
                        </summary>
                        <div className="role-section">
                            {missing && (
                                <p className="notice" role="status">
                                    Not in loaded pages. This draft is kept for copying. Load remaining pages to check
                                    whether it moved
                                </p>
                            )}
                            {route && !missing && (
                                <MilestoneInvite
                                    kind={kind}
                                    channelId={route.channelId}
                                    serverId={props.remote.serverId}
                                />
                            )}
                            <ConfigForm<"milestones">
                                {...card}
                                title={`${title} route`}
                                description="Choose the local time, channel and template this route uses"
                                snapshot={{
                                    revision,
                                    values: {
                                        channelId: route?.channelId ?? "",
                                        zone: route?.zone ?? "UTC",
                                        time: route?.time ?? "09:00",
                                        fold: route?.fold ?? "reject",
                                        source: route ? JSON.stringify({ kind: "template", ...route.template }) : "",
                                    },
                                }}
                                operation={(values) => {
                                    const source = templateValue(values.source)
                                    return {
                                        type: "configure",
                                        kind,
                                        expectedRevision: route?.revision ?? 0,
                                        channelId: idValue(values.channelId, "milestone channel"),
                                        zone: String(values.zone),
                                        time: String(values.time),
                                        fold: values.fold as "reject" | "earlier" | "later",
                                        template: { name: source.name, revision: source.revision },
                                    }
                                }}
                                fields={(values, edit, disabled) => (
                                    <>
                                        <SearchPicker
                                            catalog
                                            label={`${title} channel`}
                                            options={publicationChannels(props.catalog)}
                                            loading={props.catalogLoading}
                                            allowManual={props.catalogError}
                                            value={values.channelId ? [String(values.channelId)] : []}
                                            onChange={(ids) => edit("channelId", ids[0] ?? "")}
                                            disabled={disabled}
                                        />
                                        <label>
                                            {title} timezone
                                            <input
                                                required
                                                maxLength={128}
                                                value={String(values.zone)}
                                                disabled={disabled}
                                                onChange={(event) => edit("zone", event.target.value)}
                                            />
                                        </label>
                                        <label>
                                            {title} local time
                                            <input
                                                required
                                                type="time"
                                                step={60}
                                                value={String(values.time)}
                                                disabled={disabled}
                                                onChange={(event) => edit("time", event.target.value)}
                                            />
                                        </label>
                                        <ChoiceField
                                            label={`${title} if clocks turn back (DST)`}
                                            value={String(values.fold)}
                                            onChange={(value) => edit("fold", value)}
                                            disabled={disabled}
                                            options={[
                                                { value: "reject", label: "Ask for a different time" },
                                                { value: "earlier", label: "First time" },
                                                { value: "later", label: "Second time" },
                                            ]}
                                        />
                                        <TemplatePicker
                                            {...templates}
                                            follows
                                            label={`${title} template`}
                                            value={String(values.source)}
                                            onChange={(value) => edit("source", value)}
                                            disabled={disabled}
                                        />
                                        <p className="field-help">
                                            Requires Owner or Admin access to the channel. Template placeholders:{" "}
                                            {"{user}, {server}"}
                                            {kind === "anniversary" && ", {years}"}
                                        </p>
                                    </>
                                )}
                            />
                            {route && (
                                <>
                                    <ConfigForm<"milestones">
                                        {...card}
                                        title={`${title} enabled`}
                                        description="Sends announcements for upcoming dates after you turn this on"
                                        snapshot={{ revision, values: { enabled: route.enabled } }}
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
                                                {title} route enabled
                                            </label>
                                        )}
                                    />
                                    <ConfigForm<"milestones">
                                        {...card}
                                        title={`Clear ${title.toLowerCase()} route`}
                                        description="Remove this announcement route"
                                        submitUnchanged
                                        snapshot={{ revision, values: {}, context: route.revision }}
                                        submitLabel="Clear milestone route"
                                        operation={() => ({ type: "clear", kind, expectedRevision: route.revision })}
                                        fields={() => null}
                                    />
                                </>
                            )}
                        </div>
                    </details>
                )
            })}
        </div>
    )
}
function SuggestionPreview({
    channelId,
    catalog,
}: {
    channelId: FormValues[string] | undefined
    catalog: ConfigSectionProps<"suggestions">["catalog"]
}) {
    const channel = catalog?.channels.find((item) => item.id === channelId)
    if (!channel)
        return (
            <p className="field-help">
                {channelId
                    ? "Channel type unavailable. Confirm the destination before saving"
                    : "Choose the destination before enabling suggestions"}
            </p>
        )
    const forum = channel.type === ChannelType.Forum || channel.type === ChannelType.Media
    return (
        <FluxerMessagePreview
            heading={forum ? "New post · Status tag" : "Channel card"}
            channelLabel={channel.name}
            message={{
                content: "",
                embed: {
                    title: "Suggestion #1",
                    description: "Can we add a book club?",
                    fields: [
                        { name: "Author", value: "Rin" },
                        { name: "Status", value: "Under review" },
                        { name: "Votes", value: "0 up, 0 down" },
                    ],
                },
            }}
        />
    )
}
export function SuggestionSettings(props: ConfigSectionProps<"suggestions">) {
    const { data, configRevision: revision, jobs } = props.remote,
        { settings } = data,
        common = { queue: props.queue, connected: props.connected, jobs }
    return (
        <div className="role-section">
            <ConfigForm<"suggestions">
                {...common}
                title="Suggestion destination"
                description="Choose the suggestion channel. In a forum or media channel, each suggestion becomes its own post with a status tag"
                snapshot={{
                    revision,
                    values: { channelId: settings.channelId ?? "", ownerId: "" },
                }}
                operation={(values) => {
                    const rawOwner = String(values.ownerId ?? "").trim()
                    return {
                        type: "configure",
                        expectedRevision: settings.revision,
                        channelId: idValue(values.channelId, "suggestion channel"),
                        ownerId: idValue(rawOwner || props.defaultOwnerId, "suggestion owner ID"),
                    }
                }}
                fields={(values, edit, disabled) => (
                    <>
                        <SearchPicker
                            catalog
                            label="Suggestion channel"
                            options={postChannels(props.catalog)}
                            loading={props.catalogLoading}
                            allowManual={props.catalogError}
                            value={values.channelId ? [String(values.channelId)] : []}
                            onChange={(ids) => edit("channelId", ids[0] ?? "")}
                            disabled={disabled}
                        />
                        <SuggestionPreview channelId={values.channelId} catalog={props.catalog} />
                        <label>
                            Confirming admin ID
                            <input
                                required={!props.defaultOwnerId}
                                inputMode="numeric"
                                maxLength={19}
                                placeholder={props.defaultOwnerId || "Server owner (automatic)"}
                                value={String(values.ownerId)}
                                disabled={disabled}
                                onChange={(event) => edit("ownerId", event.target.value)}
                            />
                        </label>
                        <p className="field-help">
                            NeonFlux checks that this owner or administrator can post in the channel.{" "}
                            {props.defaultOwnerId && "Leave blank to use the server owner. "}Existing suggestions stay
                            in their original channels
                        </p>
                    </>
                )}
            />
            <ConfigForm<"suggestions">
                {...common}
                title="Suggestions"
                description="Set up new suggestion cards. Existing suggestions stay in their current channel"
                snapshot={{ revision, values: { enabled: settings.enabled } }}
                operation={(values) => ({
                    type: "settings",
                    expectedRevision: settings.revision,
                    enabled: Boolean(values.enabled),
                })}
                fields={(values, edit, disabled) => (
                    <label>
                        <input
                            type="checkbox"
                            checked={Boolean(values.enabled)}
                            disabled={disabled}
                            onChange={(event) => edit("enabled", event.target.checked)}
                        />
                        Suggestions enabled
                    </label>
                )}
            />
            {settings.channelId && (
                <ConfigForm<"suggestions">
                    {...common}
                    title="Clear suggestion channel"
                    description="Remove the suggestion channel and turn suggestions off. Existing suggestions keep their destination. Only the server owner or an Administrator can clear it"
                    submitUnchanged
                    snapshot={{ revision, values: {}, context: settings.revision }}
                    submitLabel="Clear suggestion channel"
                    operation={() => ({ type: "configure", expectedRevision: settings.revision, channelId: null })}
                    fields={() => null}
                />
            )}
            {(data.suggestions?.length ?? 0) > 0 && (
                <section className="panel" aria-labelledby="tracked-suggestions-title">
                    <h2 id="tracked-suggestions-title">Tracked suggestions</h2>
                    <p className="muted">
                        Review member suggestions, update their status, or clear closed ones. Status updates refresh the
                        card automatically
                    </p>
                    <div className="role-section">
                        {(data.suggestions ?? []).map((row) => {
                            const { missing, card } = rowCard(
                                common,
                                props.removedDefinitions,
                                `suggestion:${row.suggestionNo}`,
                            )
                            const editable = row.state !== "withdrawn" && !row.forgetting
                            return (
                                <details key={row.suggestionNo}>
                                    <summary>
                                        #{row.suggestionNo} ({row.state}, +{row.up} / -{row.down}):{" "}
                                        {row.text.slice(0, 80)}
                                        {row.text.length > 80 ? "…" : ""}
                                    </summary>
                                    <div className="role-section">
                                        {missing && (
                                            <p className="notice" role="status">
                                                Not in loaded pages. This draft is kept for copying. Load remaining
                                                pages to check whether it moved
                                            </p>
                                        )}
                                        <p>{row.text}</p>
                                        {row.reason && <p className="muted">Latest reason: {row.reason}</p>}
                                        {editable && (
                                            <ConfigForm<"suggestions">
                                                {...card}
                                                draftKey={`suggestion-status:${row.suggestionNo}`}
                                                title={`Update status for suggestion #${row.suggestionNo}`}
                                                description="Choose a staff status and enter a reason. Needs Owner or Administrator"
                                                submitLabel="Save status"
                                                resetAfterApplied
                                                snapshot={{
                                                    revision,
                                                    values: {
                                                        state: row.state,
                                                        reason: row.reason ?? "",
                                                    },
                                                    context: row.revision,
                                                }}
                                                operation={(values) => {
                                                    const reason = String(values.reason ?? "").trim()
                                                    if (!reason || reason.length > 500)
                                                        throw new FormInputError(
                                                            "Enter a reason of 1 to 500 characters",
                                                        )
                                                    return {
                                                        type: "status",
                                                        suggestionNo: row.suggestionNo,
                                                        expectedRevision: row.revision,
                                                        state: values.state as
                                                            "under-review" | "planned" | "completed" | "declined",
                                                        reason,
                                                    }
                                                }}
                                                fields={(values, edit, disabled) => (
                                                    <>
                                                        <ChoiceField
                                                            label={`Status for suggestion #${row.suggestionNo}`}
                                                            value={String(values.state)}
                                                            onChange={(value) => edit("state", value)}
                                                            disabled={disabled}
                                                            options={[
                                                                { value: "under-review", label: "Under review" },
                                                                { value: "planned", label: "Planned" },
                                                                { value: "completed", label: "Completed" },
                                                                { value: "declined", label: "Declined" },
                                                            ]}
                                                        />
                                                        <label>
                                                            Status reason for suggestion #{row.suggestionNo}
                                                            <input
                                                                required
                                                                maxLength={500}
                                                                value={String(values.reason)}
                                                                disabled={disabled}
                                                                onChange={(event) => edit("reason", event.target.value)}
                                                            />
                                                        </label>
                                                    </>
                                                )}
                                            />
                                        )}
                                        {!row.forgetting &&
                                            (row.state === "completed" ||
                                                row.state === "declined" ||
                                                row.state === "withdrawn") && (
                                                <ConfigForm<"suggestions">
                                                    {...card}
                                                    draftKey={`suggestion-forget:${row.suggestionNo}`}
                                                    title={`Forget suggestion #${row.suggestionNo}`}
                                                    description="Remove this closed suggestion and its votes (Owner or Admin only)"
                                                    submitLabel="Forget suggestion"
                                                    snapshot={{
                                                        revision,
                                                        values: { confirm: false },
                                                        context: row.revision,
                                                    }}
                                                    operation={(values) => {
                                                        if (!values.confirm)
                                                            throw new FormInputError(
                                                                `Confirm forgetting suggestion #${row.suggestionNo}`,
                                                            )
                                                        return {
                                                            type: "forget",
                                                            suggestionNo: row.suggestionNo,
                                                            expectedRevision: row.revision,
                                                            confirm: true as const,
                                                        }
                                                    }}
                                                    fields={(values, edit, disabled) => (
                                                        <label>
                                                            <input
                                                                type="checkbox"
                                                                className="confirm-check"
                                                                checked={Boolean(values.confirm)}
                                                                disabled={disabled}
                                                                onChange={(event) =>
                                                                    edit("confirm", event.target.checked)
                                                                }
                                                            />
                                                            Confirm forgetting suggestion #{row.suggestionNo}
                                                        </label>
                                                    )}
                                                />
                                            )}
                                    </div>
                                </details>
                            )
                        })}
                    </div>
                </section>
            )}
            <ConfigurationPages
                nextCursors={props.remote.nextCursors}
                loadPage={props.loadPage}
                loading={props.loadingPage}
            />
        </div>
    )
}
