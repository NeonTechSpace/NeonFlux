import { PolicyGroup } from "./policy-group"
import { useContext } from "react"
import {
    ANTI_NUKE_MAX_COUNT,
    ANTI_NUKE_MAX_SECONDS,
    ANTI_NUKE_MIN_COUNT,
    ANTI_NUKE_MIN_SECONDS,
    ANTI_NUKE_TRUST_LIMIT,
} from "@neonflux/contracts/anti-nuke"
import type { AntiNukeLimitName } from "@neonflux/contracts/anti-nuke"
import { ConfigForm, ConfigurationFreshContext } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { ChoiceField, IdList, NumberField } from "./configuration-fields"
import { idsValue, numberValue } from "./configuration-values"
import { FeaturePresetsBar, FeaturePresetSync, useFeaturePresetGroup } from "./feature-presets"
import type { FeaturePreset } from "./feature-presets"

interface AntiNukePresetValues extends Record<string, string | boolean> {
    enabled: boolean
    mode: string
    response: string
    lockdown: boolean
    bansCount: string
    bansSeconds: string
    kicksCount: string
    kicksSeconds: string
    channelsCount: string
    channelsSeconds: string
    rolesCount: string
    rolesSeconds: string
}

const ANTINUKE_PRESETS: readonly FeaturePreset<AntiNukePresetValues>[] = [
    {
        id: "dry-run",
        label: "Dry-run monitor",
        summary: "Enabled · dry run · default limits · no lockdown",
        values: {
            enabled: true,
            mode: "dry-run",
            response: "strip",
            lockdown: false,
            bansCount: "10",
            bansSeconds: "30",
            kicksCount: "10",
            kicksSeconds: "30",
            channelsCount: "5",
            channelsSeconds: "30",
            rolesCount: "5",
            rolesSeconds: "30",
        },
    },
    {
        id: "standard",
        label: "Standard guard",
        summary: "Enforce · strip roles · default limits · no lockdown",
        values: {
            enabled: true,
            mode: "enforce",
            response: "strip",
            lockdown: false,
            bansCount: "10",
            bansSeconds: "30",
            kicksCount: "10",
            kicksSeconds: "30",
            channelsCount: "5",
            channelsSeconds: "30",
            rolesCount: "5",
            rolesSeconds: "30",
        },
    },
    {
        id: "hardened",
        label: "Hardened defense",
        summary: "Enforce · kick · tighter limits · auto-lockdown",
        values: {
            enabled: true,
            mode: "enforce",
            response: "kick",
            lockdown: true,
            bansCount: "5",
            bansSeconds: "30",
            kicksCount: "5",
            kicksSeconds: "30",
            channelsCount: "3",
            channelsSeconds: "30",
            rolesCount: "3",
            rolesSeconds: "30",
        },
    },
]

const limitFieldKeys: Record<AntiNukeLimitName, Record<string, keyof AntiNukePresetValues & string>> = {
    bans: { count: "bansCount", seconds: "bansSeconds" },
    kicks: { count: "kicksCount", seconds: "kicksSeconds" },
    channels: { count: "channelsCount", seconds: "channelsSeconds" },
    roles: { count: "rolesCount", seconds: "rolesSeconds" },
}

const limitNames: ReadonlyArray<readonly [AntiNukeLimitName, string]> = [
    ["bans", "Bans"],
    ["kicks", "Kicks"],
    ["channels", "Channels deleted"],
    ["roles", "Roles deleted"],
]
const responses = [
    { value: "strip", label: "Remove dangerous roles" },
    { value: "kick", label: "Kick" },
    { value: "ban", label: "Ban" },
]
const modes = [
    { value: "dry-run", label: "Dry run: Record and alert only" },
    { value: "enforce", label: "Enforce: Also act" },
]
function effect({
    enabled,
    mode,
    response,
    lockdown,
}: Pick<AntiNukePresetValues, "enabled" | "mode" | "response" | "lockdown">) {
    if (!enabled) return "Off · No monitoring"
    if (mode === "dry-run") return "Dry run · Record and alert only"
    return `Enforce · ${responses.find((item) => item.value === response)?.label} · Automatic lockdown ${lockdown ? "allowed" : "off"}`
}

export function AntiNukeSettings(props: ConfigSectionProps<"antinuke">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs },
        settings = data.settings
    const fresh = useContext(ConfigurationFreshContext)
    const awaitingQueuedOrConfigured = Boolean(
        jobs?.some((job) => job.state === "queued" || (job.state as string) === "configured"),
    )
    const presetGroup = useFeaturePresetGroup<AntiNukePresetValues>({
        enabled: settings.enabled,
        mode: settings.mode,
        response: settings.response,
        lockdown: settings.lockdown,
        bansCount: String(settings.limits.bans.count),
        bansSeconds: String(settings.limits.bans.seconds),
        kicksCount: String(settings.limits.kicks.count),
        kicksSeconds: String(settings.limits.kicks.seconds),
        channelsCount: String(settings.limits.channels.count),
        channelsSeconds: String(settings.limits.channels.seconds),
        rolesCount: String(settings.limits.roles.count),
        rolesSeconds: String(settings.limits.roles.seconds),
    })
    return (
        <div className="role-section">
            <section className="panel">
                <h2>Anti-nuke</h2>
                <p>
                    <strong>Saved · {effect(settings)}</strong>
                </p>
                {effect(settings) !== effect(presetGroup.values) && (
                    <p role="status">After all edits · {effect(presetGroup.values)}</p>
                )}
                <p className="muted">
                    Watches the activity log for rapid bans, kicks, or deletions. Starts off in dry-run mode (Owner or
                    Admin only)
                </p>
                <FeaturePresetsBar
                    presets={ANTINUKE_PRESETS}
                    values={presetGroup.values}
                    apply={presetGroup.apply}
                    disabled={!props.connected || !fresh || awaitingQueuedOrConfigured}
                    hint="Fill starter values into the forms below without changing trusted accounts, then save when ready"
                />
            </section>
            <div
                style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 18rem), 1fr))",
                    gap: "12px",
                }}
            >
                <ConfigForm<"antinuke">
                    {...common}
                    draftKey="module"
                    title="Anti-nuke on"
                    description="Count what accounts do. It costs nothing while off"
                    submitLabel="Save anti-nuke"
                    snapshot={{ revision, values: { enabled: settings.enabled } }}
                    operation={(values) => ({ type: "module", enabled: Boolean(values.enabled) })}
                    fields={(values, edit, disabled) => (
                        <>
                            <FeaturePresetSync
                                signal={presetGroup.signal}
                                values={values}
                                edit={edit}
                                disabled={disabled}
                                fields={{ enabled: "enabled" }}
                                sync={presetGroup.sync}
                            />
                            <label>
                                <input
                                    type="checkbox"
                                    checked={Boolean(values.enabled)}
                                    disabled={disabled}
                                    onChange={(event) => edit("enabled", event.target.checked)}
                                />
                                Anti-nuke on
                            </label>
                        </>
                    )}
                />
                <ConfigForm<"antinuke">
                    {...common}
                    draftKey="mode"
                    title="Mode"
                    description="Enforcing needs Manage roles and Kick members, or Ban members for that response"
                    submitLabel="Save mode"
                    snapshot={{ revision, values: { mode: settings.mode } }}
                    operation={(values) => ({ type: "mode", mode: values.mode === "enforce" ? "enforce" : "dry-run" })}
                    fields={(values, edit, disabled) => (
                        <>
                            <FeaturePresetSync
                                signal={presetGroup.signal}
                                values={values}
                                edit={edit}
                                disabled={disabled}
                                fields={{ mode: "mode" }}
                                sync={presetGroup.sync}
                            />
                            <ChoiceField
                                label="Mode"
                                value={String(values.mode)}
                                options={modes}
                                disabled={disabled}
                                onChange={(value) => edit("mode", value)}
                            />
                        </>
                    )}
                />
                <ConfigForm<"antinuke">
                    {...common}
                    draftKey="response"
                    title="Response"
                    description="What enforce does to an account. Removing roles keeps a record so they can be given back, and a bot with no such role is kicked"
                    submitLabel="Save response"
                    snapshot={{ revision, values: { response: settings.response } }}
                    operation={(values) => ({
                        type: "response",
                        response: values.response === "kick" ? "kick" : values.response === "ban" ? "ban" : "strip",
                    })}
                    fields={(values, edit, disabled) => (
                        <>
                            <FeaturePresetSync
                                signal={presetGroup.signal}
                                values={values}
                                edit={edit}
                                disabled={disabled}
                                fields={{ response: "response" }}
                                sync={presetGroup.sync}
                            />
                            <ChoiceField
                                label="Response"
                                value={String(values.response)}
                                options={responses}
                                disabled={disabled}
                                onChange={(value) => edit("response", value)}
                            />
                        </>
                    )}
                />
            </div>
            <section className="panel">
                <h2>Limits per account</h2>
                <p>
                    For example, {settings.limits.bans.count} bans by one account within {settings.limits.bans.seconds}{" "}
                    seconds reach the saved ban threshold. Trusted accounts only trigger alerts
                </p>
                <p className="field-help">Each limit saves separately. Other activity can also trigger an incident</p>
            </section>
            {limitNames.map(([limit, label]) => (
                <PolicyGroup
                    key={limit}
                    title={
                        <span style={{ display: "grid", gridTemplateColumns: "minmax(8rem, 1fr) auto", gap: "12px" }}>
                            <span>{label}</span>
                            <span>
                                {settings.limits[limit].count} in {settings.limits[limit].seconds}s
                            </span>
                        </span>
                    }
                >
                    <ConfigForm<"antinuke">
                        {...common}
                        draftKey={`limit-${limit}`}
                        title={label}
                        description={`How many one account may do that fast, ${ANTI_NUKE_MIN_COUNT} to ${ANTI_NUKE_MAX_COUNT} in ${ANTI_NUKE_MIN_SECONDS} to ${ANTI_NUKE_MAX_SECONDS} seconds`}
                        submitLabel={`Save ${label.toLowerCase()}`}
                        snapshot={{
                            revision,
                            values: {
                                count: String(settings.limits[limit].count),
                                seconds: String(settings.limits[limit].seconds),
                            },
                        }}
                        operation={(values) => ({
                            type: "limit",
                            limit,
                            value: {
                                count: numberValue(values.count, ANTI_NUKE_MIN_COUNT, ANTI_NUKE_MAX_COUNT, "The count"),
                                seconds: numberValue(
                                    values.seconds,
                                    ANTI_NUKE_MIN_SECONDS,
                                    ANTI_NUKE_MAX_SECONDS,
                                    "The seconds",
                                ),
                            },
                        })}
                        fields={(values, edit, disabled) => (
                            <>
                                <FeaturePresetSync
                                    signal={presetGroup.signal}
                                    values={values}
                                    edit={edit}
                                    disabled={disabled}
                                    fields={limitFieldKeys[limit]}
                                    sync={presetGroup.sync}
                                />
                                <NumberField
                                    label="Count"
                                    value={String(values.count)}
                                    min={ANTI_NUKE_MIN_COUNT}
                                    max={ANTI_NUKE_MAX_COUNT}
                                    disabled={disabled}
                                    onChange={(value) => edit("count", value)}
                                />
                                <NumberField
                                    label="Seconds"
                                    value={String(values.seconds)}
                                    min={ANTI_NUKE_MIN_SECONDS}
                                    max={ANTI_NUKE_MAX_SECONDS}
                                    disabled={disabled}
                                    onChange={(value) => edit("seconds", value)}
                                />
                            </>
                        )}
                    />
                </PolicyGroup>
            ))}
            <ConfigForm<"antinuke">
                {...common}
                draftKey="lockdown"
                title="Allow the lockdown"
                description="Let an incident start the server-wide lockdown when stopping one account cannot contain it: Two accounts at once, or one ranked at or above NeonFlux. It needs enforce"
                submitLabel="Save lockdown"
                snapshot={{ revision, values: { enabled: settings.lockdown } }}
                operation={(values) => ({ type: "lockdown", enabled: Boolean(values.enabled) })}
                fields={(values, edit, disabled) => (
                    <>
                        <FeaturePresetSync
                            signal={presetGroup.signal}
                            values={values}
                            edit={edit}
                            disabled={disabled}
                            fields={{ enabled: "lockdown" }}
                            sync={presetGroup.sync}
                        />
                        <label>
                            <input
                                type="checkbox"
                                checked={Boolean(values.enabled)}
                                disabled={disabled}
                                onChange={(event) => edit("enabled", event.target.checked)}
                            />
                            Incidents may start the lockdown
                        </label>
                    </>
                )}
            />
            <ConfigForm<"antinuke">
                {...common}
                draftKey="trust"
                title="Trusted accounts"
                description={`Anti-nuke only alerts about these, up to ${ANTI_NUKE_TRUST_LIMIT}. Saving replaces the whole list`}
                submitLabel="Save trusted accounts"
                snapshot={{ revision, values: { ids: JSON.stringify(settings.trustedIds) } }}
                operation={(values) => ({
                    type: "trust-set",
                    userIds: idsValue(values.ids, ANTI_NUKE_TRUST_LIMIT, "trusted accounts"),
                })}
                fields={(values, edit, disabled) => (
                    <IdList
                        label="Trusted accounts"
                        value={String(values.ids)}
                        onChange={(value) => edit("ids", value)}
                        disabled={disabled}
                        max={ANTI_NUKE_TRUST_LIMIT}
                    />
                )}
            />
            <section className="panel" aria-label="Anti-nuke incidents">
                <h2>Incidents</h2>
                <p>
                    {data.incidentCount} kept
                    {data.unconfirmedCount ? `, ${data.unconfirmedCount} not confirmed` : ""}
                </p>
                <p className="muted">
                    Incidents name accounts, so they are private data. The server owner and members with the private
                    data role read them under Private cases, which is also where roles are given back. The chat command
                    !antinuke incidents shows them to the owner and Administrators, also while logs are off
                </p>
            </section>
        </div>
    )
}
