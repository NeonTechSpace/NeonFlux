import { ChannelType } from "@neontechspace/fluxerly/core"
import { reportSettings } from "@neonflux/contracts/moderation"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { numberValue } from "./configuration-values"
import { NumberAmount, Plain, Posted, snapshotOf, Split } from "./form-parts"
import type { FormValues } from "./settings-form"
import { SearchPicker } from "./search-picker"

const limits = ["3", "5", "10"].map((value) => ({ value, label: value }))
const limitValue = (values: FormValues) => numberValue(values.reportHourlyLimit, 1, 20, "reports per member and hour")

/** Where members' reports arrive. Choosing the staff channel turns reports on, and clearing it turns them off. The bot refuses a channel everyone can read */
export function ReportSettings(props: ConfigSectionProps<"moderation">) {
    const { data, jobs } = props.remote,
        saved = reportSettings(data.settings),
        prefix = props.prefix ?? "!"
    return (
        <div className="role-section">
            {saved.reportChannelId && !data.settings.manualModerationEnabled && (
                <p className="notice">
                    <span>Moderation is off, so 🗑️ and ⏳ do nothing yet</span>
                    {props.openSection && (
                        <button type="button" className="secondary" onClick={() => props.openSection?.("moderation")}>
                            Turn it on
                        </button>
                    )}
                </p>
            )}
            <Plain>
                <ConfigForm<"moderation">
                    queue={props.queue}
                    connected={props.connected}
                    jobs={jobs}
                    embedded
                    title="Member reports"
                    description=""
                    fieldLabels={{
                        reportChannelId: "Send reports to",
                        reportHourlyLimit: "Reports per member and hour",
                    }}
                    snapshot={{
                        ...snapshotOf(props.remote),
                        values: {
                            reportChannelId: saved.reportChannelId ?? "",
                            reportHourlyLimit: String(saved.reportHourlyLimit),
                        },
                    }}
                    operation={(values, meta) => ({
                        type: "settings",
                        patch: {
                            ...(meta.dirtyKeys.has("reportChannelId")
                                ? { reportChannelId: String(values.reportChannelId) || null }
                                : {}),
                            ...(meta.dirtyKeys.has("reportHourlyLimit")
                                ? { reportHourlyLimit: limitValue(values) }
                                : {}),
                        },
                    })}
                    fields={(values, edit, disabled) => (
                        <Split
                            preview={
                                <div className="exchange">
                                    <Posted
                                        channel="general"
                                        author="Rin"
                                        message={{ content: `${prefix}report spam links` }}
                                    />
                                    <Posted
                                        channel={
                                            props.catalog?.channels.find(
                                                (channel) => channel.id === values.reportChannelId,
                                            )?.name ?? "staff-chat"
                                        }
                                        message={{
                                            content: "",
                                            embed: {
                                                title: "Report about @Dusk",
                                                description: "“Free coins here, just log in”\nIn #general",
                                                fields: [
                                                    { name: "Reported by", value: "@Rin: spam links", inline: true },
                                                    { name: "Earlier cases", value: "2", inline: true },
                                                ],
                                            },
                                        }}
                                        reactions={["🗑️", "⏳", "✅"]}
                                    />
                                </div>
                            }
                        >
                            <SearchPicker
                                catalog
                                label="Send reports to"
                                options={props.catalog?.channels.filter(({ type }) => type === ChannelType.Text) ?? []}
                                loading={props.catalogLoading}
                                allowManual={props.catalogError}
                                value={values.reportChannelId ? [String(values.reportChannelId)] : []}
                                disabled={disabled}
                                onChange={(ids) => edit("reportChannelId", ids[0] ?? "")}
                            />
                            <NumberAmount
                                label="Reports per member and hour"
                                field="Number of reports"
                                value={String(values.reportHourlyLimit)}
                                options={limits}
                                min={1}
                                max={20}
                                disabled={disabled}
                                onChange={(value) => edit("reportHourlyLimit", value)}
                            />
                        </Split>
                    )}
                />
            </Plain>
        </div>
    )
}
