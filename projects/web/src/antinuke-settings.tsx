import { useContext } from "react"
import {
    ANTI_NUKE_DEFAULT_LIMITS,
    ANTI_NUKE_MAX_COUNT,
    ANTI_NUKE_MAX_SECONDS,
    ANTI_NUKE_MIN_COUNT,
    ANTI_NUKE_MIN_SECONDS,
    ANTI_NUKE_TRUST_LIMIT,
} from "@neonflux/contracts/anti-nuke"
import type { AntiNukeLimitName } from "@neonflux/contracts/anti-nuke"
import { ConfigForm, ConfigurationFreshContext } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { IdList, NumberField } from "./configuration-fields"
import { idsValue, numberValue } from "./configuration-values"
import { FeaturePresetsBar, FeaturePresetSync, useFeaturePresetGroup } from "./feature-presets"
import type { FeaturePreset } from "./feature-presets"
import { OwnerNote, wordsOf } from "./form-parts"
import { Choices, DurationField, Guard, Guards, lengthWords, switchField } from "./protect-parts"

const limitNames: ReadonlyArray<readonly [AntiNukeLimitName, string, string]> = [
    ["bans", "Bans", "bans"],
    ["kicks", "Kicks", "kicks"],
    ["channels", "Deleted channels", "deleted channels"],
    ["roles", "Deleted roles", "deleted roles"],
]
type LimitValues = Record<`${AntiNukeLimitName}${"Count" | "Seconds"}`, string>
const limitValues = (limits: Record<AntiNukeLimitName, { count: number; seconds: number }>) =>
    Object.fromEntries(
        limitNames.flatMap(([limit]) => [
            [`${limit}Count`, String(limits[limit].count)],
            [`${limit}Seconds`, String(limits[limit].seconds)],
        ]),
    ) as LimitValues
const responses = [
    { value: "strip", label: "Take away its dangerous roles" },
    { value: "kick", label: "Kick it" },
    { value: "ban", label: "Ban it" },
]
const strict = { bans: 5, kicks: 5, channels: 3, roles: 3 }
/** Eight numbers in one press. They only fill the fields, and nothing changes before saving */
const paces: readonly FeaturePreset<LimitValues>[] = [
    {
        id: "standard",
        label: "Standard",
        summary: "10 bans or kicks, 5 channels or roles in 30 seconds",
        values: limitValues(ANTI_NUKE_DEFAULT_LIMITS),
    },
    {
        id: "strict",
        label: "Strict",
        summary: "5 bans or kicks, 3 channels or roles in 30 seconds",
        values: limitValues(
            Object.fromEntries(
                Object.entries(strict).map(([limit, count]) => [limit, { count, seconds: 30 }]),
            ) as Record<AntiNukeLimitName, { count: number; seconds: number }>,
        ),
    },
]
export function AntiNukeSettings(props: ConfigSectionProps<"antinuke">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs, description: "" },
        { settings } = data,
        acts = settings.mode === "enforce"
    const fresh = useContext(ConfigurationFreshContext),
        waiting = Boolean(jobs?.some((job) => job.state === "queued")),
        pace = useFeaturePresetGroup<LimitValues>(limitValues(settings.limits))
    return (
        <div className="role-section">
            <ConfigForm<"antinuke">
                {...common}
                power
                draftKey="module"
                title="Anti-nuke"
                snapshot={{ revision, values: { enabled: settings.enabled } }}
                operation={(values) => ({ type: "module", enabled: Boolean(values.enabled) })}
                fields={switchField("enabled", "Anti-nuke")}
            />
            <OwnerNote section={props} />
            <Guards
                name="When one account goes wild"

                control={
                    <ConfigForm<"antinuke">
                        {...common}
                        draftKey="mode"
                        title="What anti-nuke may do"
                        fieldLabels={{ mode: "What anti-nuke may do" }}
                        snapshot={{ revision, values: { mode: acts ? "Act" : "Watch only" } }}
                        operation={(values) => ({ type: "mode", mode: values.mode === "Act" ? "enforce" : "dry-run" })}
                        fields={(values, edit, disabled) => (
                            <Choices
                                slim
                                hideLabel
                                label="What anti-nuke may do"
                                value={String(values.mode)}
                                options={[
                                    { value: "Watch only", label: "Watch only" },
                                    { value: "Act", label: "Act" },
                                ]}
                                disabled={disabled}
                                onChange={(value) => edit("mode", value)}
                            />
                        )}
                    />
                }
            >
                <div className="guard-part">
                    <ConfigForm<"antinuke">
                        {...common}
                        draftKey="response"
                        title="How it acts"
                        fieldLabels={{ response: "How it acts" }}
                        fieldWords={{ response: wordsOf(responses) }}
                        snapshot={{ revision, values: { response: settings.response } }}
                        operation={(values) => ({
                            type: "response",
                            response: values.response === "kick" ? "kick" : values.response === "ban" ? "ban" : "strip",
                        })}
                        fields={(values, edit, disabled) => (
                            <Choices
                                label="How it acts"
                                value={String(values.response)}
                                options={responses}
                                disabled={disabled}
                                onChange={(value) => edit("response", value)}
                            />
                        )}
                    />
                </div>
                <Guard
                    name="Lock the server when stopping one account is not enough"
                    control={
                        <ConfigForm<"antinuke">
                            {...common}
                            draftKey="lockdown"
                            title="Lock the server too"
                            snapshot={{ revision, values: { enabled: settings.lockdown } }}
                            operation={(values) => ({ type: "lockdown", enabled: Boolean(values.enabled) })}
                            fields={switchField("enabled", "Lock the server too")}
                        />
                    }
                />
                <Guard name="Trusted accounts" value={settings.trustedIds.length || "None"}>
                    <ConfigForm<"antinuke">
                        {...common}
                        draftKey="trust"
                        title="Trusted accounts"
                        fieldLabels={{ ids: "Trusted accounts" }}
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
                </Guard>
            </Guards>

            <Guards name="How fast is too fast for one account">
                <div className="guard-part">
                    <FeaturePresetsBar
                        presets={paces}
                        values={pace.values}
                        apply={pace.apply}
                        disabled={!props.connected || !fresh || waiting}
                    />
                </div>
                <Guard name="Own numbers">
                    <div className="guard-grid">
                        {limitNames.map(([limit, title]) => (
                            <ConfigForm<"antinuke">
                                {...common}
                                key={limit}
                                draftKey={`limit-${limit}`}
                                title={title}
                                fieldLabels={{ count: "At most", seconds: "Within" }}
                                fieldWords={{ seconds: lengthWords() }}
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
                                        count: numberValue(
                                            values.count,
                                            ANTI_NUKE_MIN_COUNT,
                                            ANTI_NUKE_MAX_COUNT,
                                            "the count",
                                        ),
                                        seconds: numberValue(
                                            values.seconds,
                                            ANTI_NUKE_MIN_SECONDS,
                                            ANTI_NUKE_MAX_SECONDS,
                                            "the seconds",
                                        ),
                                    },
                                })}
                                fields={(values, edit, disabled) => (
                                    <div className="field-pair">
                                        <FeaturePresetSync
                                            signal={pace.signal}
                                            values={values}
                                            edit={edit}
                                            disabled={disabled}
                                            fields={{ count: `${limit}Count`, seconds: `${limit}Seconds` }}
                                            sync={pace.sync}
                                        />
                                        <NumberField
                                            label={title}
                                            value={String(values.count)}
                                            min={ANTI_NUKE_MIN_COUNT}
                                            max={ANTI_NUKE_MAX_COUNT}
                                            disabled={disabled}
                                            onChange={(value) => edit("count", value)}
                                        />
                                        <DurationField
                                            label="Within"
                                            value={String(values.seconds)}
                                            min={ANTI_NUKE_MIN_SECONDS}
                                            max={ANTI_NUKE_MAX_SECONDS}
                                            choices={[10, 30, 60, 300, 3600]}
                                            disabled={disabled}
                                            onChange={(value) => edit("seconds", value)}
                                        />
                                    </div>
                                )}
                            />
                        ))}
                    </div>
                </Guard>
            </Guards>

            <Guards
                name={
                    data.incidentCount
                        ? `Caught ${data.incidentCount}${data.unconfirmedCount ? `, ${data.unconfirmedCount} not confirmed` : ""}`
                        : "Nothing caught yet"
                }
                control={
                    props.openSection && (
                        <button type="button" className="secondary" onClick={() => props.openSection?.("private")}>
                            Open cases
                        </button>
                    )
                }
            />
        </div>
    )
}
