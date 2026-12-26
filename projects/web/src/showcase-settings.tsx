import type { MemberAccessLists } from "@neonflux/contracts/shared"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { AccessForm } from "./configuration-fields"
import { numberValue } from "./configuration-values"
import { SearchPicker } from "./search-picker"
import { postChannels } from "./catalog-options"
import { channelName, NumberAmount, Plain, Posted, PowerForm, roleName, snapshotOf, Split, wordsOf } from "./form-parts"

const optionalNumber = (value: string | boolean | undefined, min: number, max: number, label: string) =>
    typeof value === "string" && value.trim() ? numberValue(value.trim(), min, max, label) : null

/** Someone on both lists stays out, which is easy to miss when a list is long */
function BlockedAnyway({
    access,
    catalog,
}: {
    access: MemberAccessLists
    catalog: ConfigSectionProps<"profile">["catalog"]
}) {
    const both = [
        ...access.allowRoleIds.filter((id) => access.blockRoleIds.includes(id)).map((id) => roleName(catalog, id)),
        ...access.allowUserIds.filter((id) => access.blockUserIds.includes(id)).map((id) => `member ${id}`),
    ]
    return both.length ? (
        <p className="notice" role="status">
            On both lists, so blocked: {both.join(", ")}
        </p>
    ) : null
}
const counts = [
    { value: "", label: "Any number" },
    { value: "1", label: "1" },
    { value: "3", label: "3" },
    { value: "10", label: "10" },
]
const waits = [
    { value: "", label: "No wait" },
    { value: "60", label: "1 hour" },
    { value: "1440", label: "1 day" },
    { value: "10080", label: "1 week" },
]
export function ShowcaseSettings(props: ConfigSectionProps<"showcase">) {
    const {
            data: { settings, access },
            jobs,
        } = props.remote,
        snapshot = snapshotOf(props.remote)
    return (
        <div className="role-section">
            <PowerForm<"showcase">
                section={props}
                title="Showcases"
                on={settings.enabled}
                carries
                operation={(enabled, now) => ({ type: "settings", ...now.settings, enabled })}
                expectedBase={(enabled, now) => ({ ...now.settings, enabled })}
            />
            <Plain>
                <ConfigForm<"showcase">
                    queue={props.queue}
                    connected={props.connected}
                    jobs={jobs}
                    embedded
                    title="Posting"
                    description=""
                    fieldLabels={{
                        channelId: "Channel",
                        maxPerMember: "Showcases per member",
                        intervalMinutes: "Minutes between two showcases",
                    }}
                    fieldWords={{ maxPerMember: wordsOf(counts), intervalMinutes: wordsOf(waits) }}
                    snapshot={{
                        ...snapshot,
                        values: {
                            channelId: settings.channelId ?? "",
                            maxPerMember: settings.maxPerMember === null ? "" : String(settings.maxPerMember),
                            intervalMinutes: settings.intervalMinutes === null ? "" : String(settings.intervalMinutes),
                        },
                    }}
                    data={props.remote.data}
                    operation={(values, _, now) => ({
                        type: "settings",
                        enabled: now.settings.enabled,
                        channelId: typeof values.channelId === "string" && values.channelId ? values.channelId : null,
                        maxPerMember: optionalNumber(values.maxPerMember, 1, 50, "a limit of 1 to 50 showcases"),
                        intervalMinutes: optionalNumber(
                            values.intervalMinutes,
                            1,
                            10080,
                            "a wait of 1 to 10080 minutes",
                        ),
                    })}
                    expectedBase={(meta, _, now) => ({
                        enabled: now.settings.enabled,
                        channelId: meta.baseValues.channelId || null,
                        maxPerMember: meta.baseValues.maxPerMember ? Number(meta.baseValues.maxPerMember) : null,
                        intervalMinutes: meta.baseValues.intervalMinutes
                            ? Number(meta.baseValues.intervalMinutes)
                            : null,
                    })}
                    fields={(values, edit, disabled) => (
                        <Split
                            preview={
                                <Posted
                                    channel={
                                        values.channelId
                                            ? channelName(props.catalog, String(values.channelId))
                                            : undefined
                                    }
                                    message={{
                                        content: "",
                                        embed: {
                                            author: { name: "Rin" },
                                            title: "A map of the harbor",
                                            description:
                                                "Drawn over three weekends, all by hand\n\nhttps://example.org/maps",
                                        },
                                    }}
                                />
                            }
                        >
                            <SearchPicker
                                catalog
                                label="Channel"
                                options={postChannels(props.catalog)}
                                loading={props.catalogLoading}
                                allowManual={props.catalogError}
                                value={values.channelId ? [String(values.channelId)] : []}
                                disabled={disabled}
                                onChange={(next) => edit("channelId", next[0] ?? "")}
                            />
                            <NumberAmount
                                label="Showcases per member"
                                field="Most showcases"
                                value={String(values.maxPerMember)}
                                options={counts}
                                min={1}
                                max={50}
                                disabled={disabled}
                                onChange={(value) => edit("maxPerMember", value)}
                            />
                            <NumberAmount
                                label="Wait between two showcases"
                                field="Minutes to wait"
                                value={String(values.intervalMinutes)}
                                options={waits}
                                min={1}
                                max={10080}
                                disabled={disabled}
                                onChange={(value) => edit("intervalMinutes", value)}
                            />
                        </Split>
                    )}
                />
            </Plain>
            <BlockedAnyway access={access} catalog={props.catalog} />
            <AccessForm<"showcase"> {...props} access={access} what="post showcases" />
        </div>
    )
}

const cooldowns = [
    { value: "", label: "No wait" },
    { value: "30", label: "30 seconds" },
    { value: "60", label: "1 minute" },
    { value: "300", label: "5 minutes" },
]
export function ProfileSettings(props: ConfigSectionProps<"profile">) {
    const {
            data: { settings, access },
            jobs,
        } = props.remote,
        snapshot = snapshotOf(props.remote),
        command = `${props.prefix ?? "!"}profile`
    return (
        <div className="role-section">
            <PowerForm<"profile">
                section={props}
                title="Profiles"
                on={settings.enabled}
                carries
                operation={(enabled, now) => ({ type: "settings", ...now.settings, enabled })}
                expectedBase={(enabled, now) => ({ ...now.settings, enabled })}
            />
            <Plain>
                <ConfigForm<"profile">
                    queue={props.queue}
                    connected={props.connected}
                    jobs={jobs}
                    embedded
                    title="In chat"
                    description=""
                    fieldLabels={{ cooldownSeconds: `Seconds between two ${command} commands` }}
                    fieldWords={{ cooldownSeconds: wordsOf(cooldowns) }}
                    snapshot={{
                        ...snapshot,
                        values: {
                            cooldownSeconds: settings.cooldownSeconds === null ? "" : String(settings.cooldownSeconds),
                        },
                    }}
                    data={props.remote.data}
                    operation={(values, _, now) => ({
                        type: "settings",
                        enabled: now.settings.enabled,
                        cooldownSeconds: optionalNumber(values.cooldownSeconds, 1, 3600, "a wait of 1 to 3600 seconds"),
                    })}
                    expectedBase={(meta, _, now) => ({
                        enabled: now.settings.enabled,
                        cooldownSeconds: meta.baseValues.cooldownSeconds
                            ? Number(meta.baseValues.cooldownSeconds)
                            : null,
                    })}
                    fields={(values, edit, disabled) => (
                        <Split
                            preview={
                                <Posted
                                    channel="general"
                                    message={{
                                        content: "",
                                        embed: {
                                            title: "Rin",
                                            description: "Map maker and weekend hiker\n\nhttps://example.org/maps",
                                            color: 0x48bca5,
                                            fields: [
                                                { name: "Level", value: "Level 12, rank #4" },
                                                { name: "Birthday", value: "March 3" },
                                            ],
                                        },
                                    }}
                                />
                            }
                        >
                            <NumberAmount
                                label={`Wait between two ${command} commands`}
                                field="Seconds to wait"
                                value={String(values.cooldownSeconds)}
                                options={cooldowns}
                                min={1}
                                max={3600}
                                disabled={disabled}
                                onChange={(value) => edit("cooldownSeconds", value)}
                            />
                        </Split>
                    )}
                />
            </Plain>
            <BlockedAnyway access={access} catalog={props.catalog} />
            <AccessForm<"profile"> {...props} access={access} what="use profiles" />
        </div>
    )
}
