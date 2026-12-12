import type { MemberAccessLists } from "@neonflux/contracts/shared"
import { FluxerMessagePreview } from "./fluxer-preview"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { AccessForm, NumberField } from "./configuration-fields"
import { numberValue } from "./configuration-values"
import { SearchPicker } from "./search-picker"
import { postChannels } from "./catalog-options"
import type { FormValues } from "./settings-form"
import { FeaturePresetsBar, applyPresetToEdit } from "./feature-presets"
import type { FeaturePreset } from "./feature-presets"

const SHOWCASE_PRESETS: readonly FeaturePreset<FormValues>[] = [
    {
        id: "curated",
        label: "Curated",
        summary: "3 per member · 24h wait",
        values: { enabled: true, maxPerMember: "3", intervalMinutes: "1440" },
    },
    {
        id: "balanced",
        label: "Balanced",
        summary: "10 per member · 3h wait",
        values: { enabled: true, maxPerMember: "10", intervalMinutes: "180" },
    },
    {
        id: "open",
        label: "Open gallery",
        summary: "No per-member limit · no wait",
        values: { enabled: true, maxPerMember: "", intervalMinutes: "" },
    },
]
const PROFILE_PRESETS: readonly FeaturePreset<FormValues>[] = [
    {
        id: "active",
        label: "Active chat",
        summary: "Enabled · 30s cooldown",
        values: { enabled: true, cooldownSeconds: "30" },
    },
    {
        id: "relaxed",
        label: "Relaxed",
        summary: "Enabled · 60s cooldown",
        values: { enabled: true, cooldownSeconds: "60" },
    },
    {
        id: "open",
        label: "No cooldown",
        summary: "Enabled · no wait",
        values: { enabled: true, cooldownSeconds: "" },
    },
]

const optionalNumber = (value: string | boolean | undefined, min: number, max: number, label: string) =>
    typeof value === "string" && value.trim() ? numberValue(value.trim(), min, max, label) : null

function SavedAccess({
    access,
    catalog,
}: {
    access: MemberAccessLists
    catalog: ConfigSectionProps<"profile">["catalog"]
}) {
    const { allowRoleIds, blockRoleIds, allowUserIds, blockUserIds } = access
    const overlaps = [
        ...allowRoleIds
            .filter((id) => blockRoleIds.includes(id))
            .map((id) => catalog?.roles.find((role) => role.id === id)?.name ?? "role " + id),
        ...allowUserIds.filter((id) => blockUserIds.includes(id)).map((id) => "member " + id),
    ]
    const allowed =
        allowRoleIds.length || allowUserIds.length
            ? `Selected roles (${allowRoleIds.length}) or members (${allowUserIds.length})`
            : "Every member"
    return (
        <>
            <p>
                Saved access · {allowed}
                {blockRoleIds.length || blockUserIds.length
                    ? `, except blocked roles (${blockRoleIds.length}) and members (${blockUserIds.length})`
                    : ""}
            </p>
            {overlaps.length > 0 && <p className="notice">Blocked despite being allowed · {overlaps.join(", ")}</p>}
        </>
    )
}
export function ShowcaseSettings(props: ConfigSectionProps<"showcase">) {
    const {
        data: { settings, access },
        configRevision: revision,
        jobs,
    } = props.remote
    return (
        <div className="role-section">
            <ConfigForm<"showcase">
                queue={props.queue}
                connected={props.connected}
                jobs={jobs}
                title="Showcases"
                description="Choose where members publish their projects and how often"
                snapshot={{
                    revision,
                    values: {
                        enabled: settings.enabled,
                        channelId: settings.channelId ?? "",
                        maxPerMember: settings.maxPerMember === null ? "" : String(settings.maxPerMember),
                        intervalMinutes: settings.intervalMinutes === null ? "" : String(settings.intervalMinutes),
                    },
                }}
                operation={(values) => ({
                    type: "settings",
                    enabled: Boolean(values.enabled),
                    channelId: typeof values.channelId === "string" && values.channelId ? values.channelId : null,
                    maxPerMember: optionalNumber(values.maxPerMember, 1, 50, "a limit of 1 to 50 showcases"),
                    intervalMinutes: optionalNumber(values.intervalMinutes, 1, 10080, "a wait of 1 to 10080 minutes"),
                })}
                fields={(values, edit, disabled) => (
                    <>
                        <FeaturePresetsBar
                            presets={SHOWCASE_PRESETS}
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
                            Showcases enabled
                        </label>
                        <SearchPicker
                            catalog
                            label="Showcase channel"
                            options={postChannels(props.catalog)}
                            loading={props.catalogLoading}
                            allowManual={props.catalogError}
                            value={values.channelId ? [String(values.channelId)] : []}
                            disabled={disabled}
                            onChange={(next) => edit("channelId", next[0] ?? "")}
                        />
                        <p className="field-help">
                            Text, announcement, forum and media channels work. NeonFlux needs View channel, Send
                            messages and Embed links there, and Manage threads to delete forum posts. Existing showcases
                            stay in the channel they were posted in
                        </p>
                        <NumberField
                            label="Showcases per member"
                            value={String(values.maxPerMember)}
                            min={1}
                            max={50}
                            disabled={disabled}
                            required={false}
                            onChange={(value) => edit("maxPerMember", value)}
                        />
                        <p className="field-help">Leave empty for no limit. Only showcases that still exist count</p>
                        <NumberField
                            label="Minutes between a member's showcases"
                            value={String(values.intervalMinutes)}
                            min={1}
                            max={10080}
                            disabled={disabled}
                            required={false}
                            onChange={(value) => edit("intervalMinutes", value)}
                        />
                        <p className="field-help">
                            Leave empty for no wait. The wait counts from the member's newest showcase that still exists
                        </p>
                        <div className="message-preview">
                            <strong>
                                {!values.enabled && "Posting off · "}
                                {values.channelId
                                    ? "Destination · " +
                                      (props.catalog?.channels.find((item) => item.id === values.channelId)?.name ??
                                          String(values.channelId))
                                    : "Choose a destination"}
                            </strong>
                            <p>
                                {values.maxPerMember ? values.maxPerMember + " per member" : "No post limit"} ·{" "}
                                {values.intervalMinutes ? values.intervalMinutes + " min between posts" : "No wait"}
                            </p>
                            <p>
                                Automod checks the text and up to three links. Channel readers can see published posts
                            </p>
                            <SavedAccess access={access} catalog={props.catalog} />
                        </div>
                    </>
                )}
            />
            <details>
                <summary>Edit who may post showcases</summary>
                <AccessForm<"showcase"> {...props} access={access} what="post showcases" />
            </details>
        </div>
    )
}

export function ProfileSettings(props: ConfigSectionProps<"profile">) {
    const {
        data: { settings, access },
        configRevision: revision,
        jobs,
    } = props.remote
    return (
        <div className="role-section">
            <ConfigForm<"profile">
                queue={props.queue}
                connected={props.connected}
                jobs={jobs}
                title="Profiles"
                description="Members can set a bio, up to 3 links, and an accent color to display with !profile. Automod word and link rules apply"
                snapshot={{
                    revision,
                    values: {
                        enabled: settings.enabled,
                        cooldownSeconds: settings.cooldownSeconds === null ? "" : String(settings.cooldownSeconds),
                    },
                }}
                operation={(values) => ({
                    type: "settings",
                    enabled: Boolean(values.enabled),
                    cooldownSeconds: optionalNumber(values.cooldownSeconds, 1, 3600, "a cooldown of 1 to 3600 seconds"),
                })}
                fields={(values, edit, disabled) => (
                    <>
                        <FeaturePresetsBar
                            presets={PROFILE_PRESETS}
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
                            Profiles enabled
                        </label>
                        <NumberField
                            label="Seconds between a member's !profile commands"
                            value={String(values.cooldownSeconds)}
                            min={1}
                            max={3600}
                            disabled={disabled}
                            required={false}
                            onChange={(value) => edit("cooldownSeconds", value)}
                        />
                        <p className="field-help">Leave empty for no cooldown</p>
                        <FluxerMessagePreview
                            heading={values.enabled ? "Sample profile" : "Sample profile · Profiles off"}
                            showDisclaimer={false}
                            message={{
                                content: "",
                                embed: {
                                    title: "Rin",
                                    description: "Map maker and weekend hiker\nexample.org/maps",
                                    color: 0x48bca5,
                                },
                            }}
                        />
                        <SavedAccess access={access} catalog={props.catalog} />
                        <p className="field-help">
                            Access applies to both the person asking and the profile shown. Anyone reading the channel
                            can see the reply
                        </p>
                    </>
                )}
            />
            <AccessForm<"profile"> {...props} access={access} what="use profiles" />
        </div>
    )
}
