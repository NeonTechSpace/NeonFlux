import { REMINDER_MEMBER_LIMITS } from "@neonflux/contracts/reminders"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { NumberField } from "./configuration-fields"
import { numberValue } from "./configuration-values"
import type { FormValues } from "./settings-form"
import { FeaturePresetsBar, applyPresetToEdit } from "./feature-presets"
import type { FeaturePreset } from "./feature-presets"

const REMINDER_PRESETS: readonly FeaturePreset<FormValues>[] = [
    {
        id: "light",
        label: "Light",
        summary: "Enabled · 10 per member",
        values: { enabled: true, memberLimit: "10" },
    },
    {
        id: "standard",
        label: "Standard",
        summary: "Enabled · 15 per member",
        values: { enabled: true, memberLimit: "15" },
    },
    {
        id: "generous",
        label: "Generous",
        summary: "Enabled · 25 per member",
        values: { enabled: true, memberLimit: "25" },
    },
]

// Staff see only the switch and the limit. A member's reminders stay between them and NeonFlux
export function ReminderSettingsSection(props: ConfigSectionProps<"reminders">) {
    const { data, configRevision: revision, jobs } = props.remote
    return (
        <div className="role-section">
            <ConfigForm<"reminders">
                queue={props.queue}
                connected={props.connected}
                jobs={jobs}
                title="Personal reminders"
                description="Personal reminder text stays out of the dashboard"
                submitLabel="Save reminders"
                snapshot={{
                    revision,
                    values: { enabled: data.settings.enabled, memberLimit: String(data.settings.memberLimit) },
                }}
                operation={(values) => ({
                    type: "settings",
                    patch: {
                        enabled: Boolean(values.enabled),
                        memberLimit: numberValue(
                            values.memberLimit,
                            ...REMINDER_MEMBER_LIMITS,
                            "how many reminders each member keeps",
                        ),
                    },
                })}
                fields={(values, edit, disabled) => (
                    <>
                        <FeaturePresetsBar
                            presets={REMINDER_PRESETS}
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
                            Reminders are on
                        </label>
                        <div className="message-preview">
                            <code>!remind 2h water the plants</code> (default prefix)
                            <p>
                                NeonFlux sends a DM first. If Fluxer refuses it, the reminder may appear once in the
                                original channel if permissions and automod allow it
                            </p>
                            {!values.enabled && (
                                <strong>
                                    Paused after saving · No new reminders. Pending reminders wait for reactivation and
                                    expire after 30 days overdue. Members can still list or cancel them
                                </strong>
                            )}
                        </div>
                        <NumberField
                            label="Reminders each member keeps"
                            value={String(values.memberLimit)}
                            min={REMINDER_MEMBER_LIMITS[0]}
                            max={REMINDER_MEMBER_LIMITS[1]}
                            disabled={disabled}
                            required={false}
                            onChange={(value) => edit("memberLimit", value)}
                        />
                    </>
                )}
            />
        </div>
    )
}
