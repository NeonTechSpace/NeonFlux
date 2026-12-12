import { useContext } from "react"
import { LOCKDOWN_CHANNEL_LIMIT } from "@neonflux/contracts/lockdown"
import type { LockdownFeatureToggle, LockdownView } from "@neonflux/contracts/lockdown"
import { ConfigForm, ConfigurationFreshContext } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { confirmValue } from "./configuration-values"
import { FeaturePresetsBar, FeaturePresetSync, useFeaturePresetGroup } from "./feature-presets"
import type { FeaturePreset } from "./feature-presets"
import { SearchPicker } from "./search-picker"
import { localTime } from "./time"

interface LockdownPresetValues extends Record<string, boolean> {
    pauseInvites: boolean
    pauseMemberDms: boolean
    endLiveStages: boolean
}

const LOCKDOWN_PRESETS: readonly FeaturePreset<LockdownPresetValues>[] = [
    {
        id: "calm",
        label: "Calm lockdown",
        summary: "Pause invites · keep member DMs and live stages open",
        values: { pauseInvites: true, pauseMemberDms: false, endLiveStages: false },
    },
    {
        id: "standard",
        label: "Standard containment",
        summary: "Pause invites and member DMs · keep live stages",
        values: { pauseInvites: true, pauseMemberDms: true, endLiveStages: false },
    },
    {
        id: "full",
        label: "Full containment",
        summary: "Pause invites, pause member DMs and end live stages",
        values: { pauseInvites: true, pauseMemberDms: true, endLiveStages: true },
    },
]

const stateText: Record<LockdownView["state"], string> = {
    locking: "On, still locking channels",
    active: "On",
    restoring: "Being lifted, still restoring channels",
    ended: "Off",
}
const toggleLabels: Record<LockdownFeatureToggle, string> = {
    INVITES_DISABLED: "Server invites paused",
    MEMBER_DMS_DISABLED: "Member DMs paused",
}

export function LockdownSettings(props: ConfigSectionProps<"lockdown">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs }
    const row = data.lockdown,
        on = row?.state === "locking" || row?.state === "active",
        restoring = row?.state === "restoring",
        owes = !!row && row.counts.failed + row.counts.uncertain > 0,
        // An ended lockdown that owes channels refuses a new start, so the form offers what it needs
        lifts = on || (row?.state === "ended" && owes)
    const nameOf = (id: string) => props.catalog?.channels.find((channel) => channel.id === id)?.name ?? `Channel ${id}`
    const reason = (values: Record<string, string | boolean>) =>
        typeof values.reason === "string" && values.reason.trim() ? { reason: values.reason.trim() } : {}
    const fresh = useContext(ConfigurationFreshContext)
    const awaitingQueuedOrConfigured = Boolean(
        jobs?.some((job) => job.state === "queued" || (job.state as string) === "configured"),
    )
    const presetGroup = useFeaturePresetGroup<LockdownPresetValues>({
        pauseInvites: Boolean(data.settings.pauseInvites),
        pauseMemberDms: Boolean(data.settings.pauseMemberDms),
        endLiveStages: Boolean(data.settings.endLiveStages),
    })
    return (
        <div className="role-section">
            <section className="panel" aria-label="Lockdown status">
                <h2>Server-wide lockdown</h2>
                <p>{row ? stateText[row.state] : "Off. No lockdown has run in this server"}</p>
                <p className="muted">
                    Temporarily stop posting in all public channels and restore previous permissions when lifted. Run
                    !lockdown in chat to do the same
                </p>
                {row && (
                    <ul className="panel-list">
                        <li>
                            Started {localTime(row.startedAt)}
                            {row.origin === "antinuke" ? " by anti-nuke" : ""}
                            {row.reason ? `: ${row.reason}` : ""}
                        </li>
                        <li>Locked: {row.counts.locked}</li>
                        <li>Waiting: {row.counts.queued + row.counts.writing}</li>
                        <li>Left alone: {row.counts.skipped}</li>
                        <li>Restored: {row.counts.restored}</li>
                        <li>Failed: {row.counts.failed}</li>
                        <li>Uncertain: {row.counts.uncertain}</li>
                        {row.state !== "ended" && row.pausedToggles && row.pausedToggles.length > 0 && (
                            <li>Active pauses: {row.pausedToggles.map((toggle) => toggleLabels[toggle]).join(", ")}</li>
                        )}
                        {row.problems.slice(0, 10).map((problem) => (
                            <li key={problem.channelId}>
                                {nameOf(problem.channelId)}: {problem.state === "failed" ? "Failed" : "Uncertain"}
                            </li>
                        ))}
                    </ul>
                )}
            </section>
            {!restoring && (
                <ConfigForm<"lockdown">
                    {...common}
                    key={lifts ? "lift" : "start"}
                    draftKey={lifts ? "lockdown-lift" : "lockdown-start"}
                    persistDraft={false}
                    title={lifts ? "Lift the lockdown" : "Start a lockdown"}
                    description={
                        on
                            ? "Give every channel back what the lockdown took. A channel locked with !security lock stays locked"
                            : lifts
                              ? "Some channels from the last lockdown still need to be restored before starting a new one"
                              : "Saving locks the channels at once. Needs the server owner, an Administrator or security staff. NeonFlux needs Manage roles"
                    }
                    submitLabel={on ? "Lift lockdown" : lifts ? "Repeat restoring channels" : "Start lockdown"}
                    snapshot={{
                        revision,
                        values: { confirm: false, reason: "" },
                        context: { lifts, state: row?.state ?? "none", ...(!lifts ? { settings: data.settings } : {}) },
                    }}
                    operation={(values) => {
                        confirmValue(values.confirm, lifts ? "lifting the lockdown" : "locking the server")
                        return { type: lifts ? "off" : "on", ...reason(values) }
                    }}
                    fields={(values, edit, disabled) => (
                        <>
                            {!lifts && (
                                <div>
                                    <h3>Starting now uses saved settings</h3>
                                    <ul className="panel-list">
                                        <li>
                                            Exempt channels ·{" "}
                                            {data.settings.exemptChannelIds.map(nameOf).join(", ") || "None"}
                                        </li>
                                        <li>
                                            Pause ·{" "}
                                            {[
                                                data.settings.pauseInvites && "Invites",
                                                data.settings.pauseMemberDms && "Member DMs",
                                            ]
                                                .filter(Boolean)
                                                .join(" and ") || "Neither invites nor member DMs"}
                                        </li>
                                        <li>
                                            {data.settings.endLiveStages
                                                ? "End live stages in locked channels and disconnect everyone. Lifting cannot restart them"
                                                : "Leave live stages running"}
                                        </li>
                                    </ul>
                                </div>
                            )}
                            <label>
                                Reason (optional)
                                <input
                                    type="text"
                                    maxLength={512}
                                    value={String(values.reason ?? "")}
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
                                {lifts ? "Confirm lifting the lockdown" : "Confirm locking the server"}
                            </label>
                        </>
                    )}
                />
            )}
            {on && row.counts.failed > 0 && (
                <ConfigForm<"lockdown">
                    {...common}
                    draftKey="repeat-failed"
                    title="Failed channels"
                    description={`Try the ${row.counts.failed} failed ${row.counts.failed === 1 ? "channel" : "channels"} again, once what stopped them is fixed`}
                    submitLabel="Repeat failed channels"
                    submitUnchanged
                    snapshot={{ revision, values: {} }}
                    operation={() => ({ type: "on" })}
                    fields={() => null}
                />
            )}
            {owes && (
                <ConfigForm<"lockdown">
                    {...common}
                    draftKey="repeat"
                    title="Channels with a problem"
                    description={
                        on
                            ? "Recheck uncertain channels without editing them. Run !lockdown in chat to retry failed channels"
                            : "Recheck uncertain channels without editing them, or run !lockdown off to retry remaining channels"
                    }
                    submitLabel="Read uncertain channels"
                    submitUnchanged
                    snapshot={{ revision, values: {} }}
                    operation={() => ({ type: "settle" })}
                    fields={() => null}
                />
            )}
            <div className="panel feature-presets-panel">
                <h2>Defaults for the next lockdown</h2>
                <p>Save each change before starting. These settings do not start a lockdown</p>
                <FeaturePresetsBar
                    presets={LOCKDOWN_PRESETS}
                    values={presetGroup.values}
                    apply={presetGroup.apply}
                    disabled={!props.connected || !fresh || awaitingQueuedOrConfigured}
                    hint="Fill starter values into the pause and live-stage forms below without changing exempt channels, then save when ready"
                />
            </div>
            <ConfigForm<"lockdown">
                {...common}
                draftKey="toggles"
                title="Server pauses during lockdown"
                description="When on, starting a lockdown also pauses server invites or member DMs and restores them when the lockdown ends. Needs Manage Server"
                submitLabel="Save server pauses"
                snapshot={{
                    revision,
                    values: {
                        pauseInvites: Boolean(data.settings.pauseInvites),
                        pauseMemberDms: Boolean(data.settings.pauseMemberDms),
                    },
                }}
                operation={(values) => ({
                    type: "toggles",
                    pauseInvites: Boolean(values.pauseInvites),
                    pauseMemberDms: Boolean(values.pauseMemberDms),
                })}
                fields={(values, edit, disabled) => (
                    <>
                        <FeaturePresetSync
                            signal={presetGroup.signal}
                            values={values}
                            edit={edit}
                            disabled={disabled}
                            fields={{ pauseInvites: "pauseInvites", pauseMemberDms: "pauseMemberDms" }}
                            sync={presetGroup.sync}
                        />
                        <label>
                            <input
                                type="checkbox"
                                checked={Boolean(values.pauseInvites)}
                                disabled={disabled}
                                onChange={(event) => edit("pauseInvites", event.target.checked)}
                            />
                            Pause invites during lockdown
                        </label>
                        <label>
                            <input
                                type="checkbox"
                                checked={Boolean(values.pauseMemberDms)}
                                disabled={disabled}
                                onChange={(event) => edit("pauseMemberDms", event.target.checked)}
                            />
                            Pause member DMs during lockdown
                        </label>
                    </>
                )}
            />
            <ConfigForm<"lockdown">
                {...common}
                draftKey="stages"
                title="Live stages"
                description="When on, locking a stage channel also ends any live stage in it and disconnects everyone in the channel. Needs Manage channels, Mute members and Move members on those channels"
                submitLabel="Save live stages"
                snapshot={{ revision, values: { enabled: Boolean(data.settings.endLiveStages) } }}
                operation={(values) => ({ type: "stages", enabled: Boolean(values.enabled) })}
                fields={(values, edit, disabled) => (
                    <>
                        <FeaturePresetSync
                            signal={presetGroup.signal}
                            values={values}
                            edit={edit}
                            disabled={disabled}
                            fields={{ enabled: "endLiveStages" }}
                            sync={presetGroup.sync}
                        />
                        <label>
                            <input
                                type="checkbox"
                                checked={Boolean(values.enabled)}
                                disabled={disabled}
                                onChange={(event) => edit("enabled", event.target.checked)}
                            />
                            End live stages when locking stage channels
                        </label>
                    </>
                )}
            />
            <ConfigForm<"lockdown">
                {...common}
                draftKey="exempt"
                title="Exempt channels"
                description={`Leave these out of the next lockdown, up to ${LOCKDOWN_CHANNEL_LIMIT}. A lockdown already on is not changed`}
                submitLabel="Save exempt channels"
                snapshot={{ revision, values: { channelIds: JSON.stringify(data.settings.exemptChannelIds) } }}
                operation={(values) => ({
                    type: "exempt-set",
                    channelIds: JSON.parse(String(values.channelIds)) as string[],
                })}
                fields={(values, edit, disabled) => (
                    <SearchPicker
                        catalog
                        multiple
                        label="Exempt channels"
                        options={props.catalog?.channels.filter((channel) => channel.type !== 4) ?? []}
                        loading={props.catalogLoading}
                        allowManual={props.catalogError}
                        value={JSON.parse(String(values.channelIds)) as string[]}
                        disabled={disabled}
                        onChange={(ids) => edit("channelIds", JSON.stringify(ids))}
                    />
                )}
            />
        </div>
    )
}
