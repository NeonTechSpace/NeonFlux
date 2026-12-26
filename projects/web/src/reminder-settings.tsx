import { REMINDER_MEMBER_LIMITS } from "@neonflux/contracts/reminders"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { numberValue } from "./configuration-values"
import { NumberAmount, Plain, PowerForm, Posted, snapshotOf, Split } from "./form-parts"
import type { FormValues } from "./settings-form"

const limits = ["5", "10", "25"].map((value) => ({ value, label: value }))
const memberLimit = (values: FormValues) =>
    numberValue(values.memberLimit, ...REMINDER_MEMBER_LIMITS, "how many reminders each member keeps")

// Staff see only the switch and the limit. A member's reminders stay between them and NeonFlux
export function ReminderSettingsSection(props: ConfigSectionProps<"reminders">) {
    const { data, jobs } = props.remote,
        snapshot = snapshotOf(props.remote)
    return (
        <div className="role-section">
            <PowerForm<"reminders">
                section={props}
                title="Personal reminders"
                on={data.settings.enabled}
                operation={(enabled) => ({ type: "settings", patch: { enabled } })}
            />
            {!data.settings.enabled && <p className="notice">Reminders already set are kept for 30 days</p>}
            <Plain>
                <ConfigForm<"reminders">
                    queue={props.queue}
                    connected={props.connected}
                    jobs={jobs}
                    embedded
                    title="Reminders"
                    description=""
                    fieldLabels={{ memberLimit: "Reminders each member keeps" }}
                    snapshot={{ ...snapshot, values: { memberLimit: String(data.settings.memberLimit) } }}
                    operation={(values) => ({ type: "settings", patch: { memberLimit: memberLimit(values) } })}
                    expectedBase={(meta) => ({ memberLimit: memberLimit(meta.baseValues) })}
                    fields={(values, edit, disabled) => (
                        <Split
                            preview={
                                <div className="play-exchange">
                                    <Posted
                                        channel="general"
                                        author="Rin"
                                        time="Today at 12:00"
                                        message={{ content: `${props.prefix ?? "!"}remind 2h water the plants` }}
                                    />
                                    <Posted
                                        channel="NeonFlux"
                                        prefix="@"
                                        time="Today at 14:00"
                                        message={{ content: "Reminder from Neon Harbor: water the plants" }}
                                    />
                                </div>
                            }
                        >
                            <NumberAmount
                                label="Reminders each member keeps"
                                field="Number of reminders"
                                value={String(values.memberLimit)}
                                options={limits}
                                min={REMINDER_MEMBER_LIMITS[0]}
                                max={REMINDER_MEMBER_LIMITS[1]}
                                disabled={disabled}
                                onChange={(value) => edit("memberLimit", value)}
                            />
                        </Split>
                    )}
                />
            </Plain>
        </div>
    )
}
