import { useState } from "react"
import { isId } from "@neonflux/contracts/common"
import { LEVELING_LIMITS as limits, LEVELING_XP_CAP, levelingRewardMode } from "@neonflux/contracts/leveling"
import type { LevelingMapping, LevelingRewardMode } from "@neonflux/contracts/leveling"
import type { MilestonesKind } from "@neonflux/contracts/publishing-base"
import { ConfigForm, ConfigurationPages, rowCard } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { ChoiceField, NumberField, TemplatePicker } from "./configuration-fields"
import { idValue, idsValue, numberValue, templateValue } from "./configuration-values"
import { FormInputError } from "./settings-form"
import { SearchPicker } from "./search-picker"
import { messageChannels, postChannels, publicationChannels, selectableRoles } from "./catalog-options"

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
                        {values.levelUp === "channel" && (
                            <SearchPicker
                                {...picks}
                                label="Level-up message channel"
                                options={publicationChannels(props.catalog)}
                                value={values.levelUpChannelId ? [String(values.levelUpChannelId)] : []}
                                disabled={disabled}
                                onChange={(ids) => edit("levelUpChannelId", ids[0] ?? "")}
                            />
                        )}
                        {values.levelUp !== "off" && (
                            <label>
                                <input
                                    type="checkbox"
                                    checked={Boolean(values.levelUpRewardsOnly)}
                                    disabled={disabled}
                                    onChange={(event) => edit("levelUpRewardsOnly", event.target.checked)}
                                />
                                Only levels with a reward role
                            </label>
                        )}
                    </>
                )}
            />
            <ConfigForm<"leveling">
                {...common}
                title="Level reward roles"
                description="Configure safe roles earned at distinct levels. Mapping changes may withdraw obsolete roles owned by the bot"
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
                fields={(values, edit, disabled) => {
                    const rows = JSON.parse(String(values.mappings)) as Array<{
                            level: number | string
                            roleId: string
                        }>,
                        change = (next: typeof rows) => edit("mappings", JSON.stringify(next))
                    return (
                        <>
                            {rows.map((row, index) => (
                                <fieldset className="mapping-row" key={index}>
                                    <legend>Reward {index + 1}</legend>
                                    <NumberField
                                        label={`Reward level ${index + 1}`}
                                        value={String(row.level)}
                                        onChange={(level) =>
                                            change(
                                                rows.map((current, i) =>
                                                    i === index ? { ...current, level } : current,
                                                ),
                                            )
                                        }
                                        disabled={disabled}
                                        min={1}
                                        max={limits.level}
                                    />
                                    <SearchPicker
                                        {...picks}
                                        label={`Reward role ${index + 1}`}
                                        options={selectableRoles(props.catalog)}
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
                                        onClick={() => change(rows.filter((_, i) => i !== index))}
                                    >
                                        Remove reward {index + 1}
                                    </button>
                                </fieldset>
                            ))}
                            <button
                                type="button"
                                className="secondary"
                                disabled={disabled || rows.length >= limits.rewards}
                                onClick={() => change([...rows, { level: 1, roleId: "" }])}
                            >
                                Add level reward
                            </button>
                            <PasteRewards rows={rows} disabled={disabled} onChange={change} />
                            {rows.length > 0 && (
                                <button
                                    type="button"
                                    className="secondary"
                                    disabled={disabled}
                                    onClick={() => change([])}
                                >
                                    Remove all level rewards
                                </button>
                            )}
                            <p className="field-help">Up to {limits.rewards} rewards, as many as a server has roles</p>
                        </>
                    )
                }}
            />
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
                                checked={Boolean(values.confirm)}
                                disabled={disabled}
                                onChange={(event) => edit("confirm", event.target.checked)}
                            />
                            Confirm resetting this member's XP to zero
                        </label>
                    </>
                )}
            />
            <ConfigForm<"leveling">
                {...common}
                title="Reset server XP"
                description="Clear all member XP scores across the server and start a new score epoch. Needs Owner or Administrator"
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
    )
}
type RewardRow = { level: number | string; roleId: string }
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
    onChange: (next: RewardRow[]) => void
}) {
    const [text, setText] = useState(""),
        [note, setNote] = useState("")
    const apply = (replace: boolean) => {
        const next = replace ? [] : [...rows],
            left: string[] = []
        for (const entry of text.split(/[,\r\n]+/).map((line) => line.trim())) {
            if (!entry) continue
            const match = /^(\d{1,4})\s+(?:<@&)?(\d+)>?$/.exec(entry),
                level = Number(match?.[1]),
                roleId = match?.[2] ?? ""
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
        onChange(next)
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
                description="Birthday and join-anniversary routes require member consent and enabled publishing"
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
                            {title}: {route ? (route.enabled ? "Enabled" : "Disabled") : "Not configured"}
                        </summary>
                        <div className="role-section">
                            {missing && (
                                <p className="notice" role="status">
                                    Not in loaded pages. This draft is kept for copying. Load remaining pages to check
                                    whether it moved
                                </p>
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
                                            label={`${title} repeated local time`}
                                            value={String(values.fold)}
                                            onChange={(value) => edit("fold", value)}
                                            disabled={disabled}
                                            options={[
                                                { value: "reject", label: "Reject ambiguous time" },
                                                { value: "earlier", label: "Earlier offset" },
                                                { value: "later", label: "Later offset" },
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
                                            Use a current Owner or Administrator with destination access. Template
                                            placeholders: {"{user}, {server}"}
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
                                        description="Enabling starts future delivery eligibility at the new activation time"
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
                                        description="Remove the configured route. Existing retained delivery outcomes stay with their owning lifecycle"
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
export function SuggestionSettings(props: ConfigSectionProps<"suggestions">) {
    const { data, configRevision: revision, jobs } = props.remote,
        { settings } = data,
        common = { queue: props.queue, connected: props.connected, jobs }
    return (
        <div className="role-section">
            <ConfigForm<"suggestions">
                {...common}
                title="Suggestions"
                description="Configure future suggestion cards. Existing suggestions retain their destination"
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
            <ConfigForm<"suggestions">
                {...common}
                title="Suggestion destination"
                description="Choose the channel. In a forum or media channel each suggestion becomes its own post with a status tag, new member posts become tracked suggestions automatically, and NeonFlux adds the tags it needs. A current Owner or Administrator with destination access confirms it"
                snapshot={{
                    revision,
                    values: { channelId: settings.channelId ?? "", ownerId: props.defaultOwnerId ?? "" },
                }}
                operation={(values) => ({
                    type: "configure",
                    expectedRevision: settings.revision,
                    channelId: idValue(values.channelId, "suggestion channel"),
                    ownerId: idValue(values.ownerId, "suggestion owner ID"),
                })}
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
                        <label>
                            Confirming administrator ID
                            <input
                                required
                                inputMode="numeric"
                                maxLength={19}
                                value={String(values.ownerId)}
                                disabled={disabled}
                                onChange={(event) => edit("ownerId", event.target.value)}
                            />
                        </label>
                    </>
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
                        Review member suggestions, update their status with a reason or forget closed ones. Updating a
                        status queues a card refresh automatically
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
                                                    description="Remove this tracked suggestion and its vote records once settled. Needs Owner or Administrator"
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
