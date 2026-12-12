import { LFG_LIMITS } from "@neonflux/contracts/lfg"
import { useContext, useEffect, useRef } from "react"
import { selectGenerator, useGeneratorSelection } from "./group-generator"
import { ConfigForm, ConfigurationFreshContext } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { NumberField } from "./configuration-fields"
import { idValue, numberValue } from "./configuration-values"
import { SearchPicker } from "./search-picker"
import { publicationChannels } from "./catalog-options"
import type { FormValues } from "./settings-form"
import { FeaturePresetsBar, applyPresetToEdit } from "./feature-presets"
import type { FeaturePreset } from "./feature-presets"

const LFG_PRESETS: readonly FeaturePreset<FormValues>[] = [
    {
        id: "squads",
        label: "Quick squads",
        summary: "45m expiry · max 5 · 1 per host",
        values: { enabled: true, expiryMinutes: "45", maxSize: "5", memberGroups: "1", serverGroups: "15" },
    },
    {
        id: "raids",
        label: "Raid groups",
        summary: "120m expiry · max 12 · 2 per host",
        values: { enabled: true, expiryMinutes: "120", maxSize: "12", memberGroups: "2", serverGroups: "25" },
    },
    {
        id: "lobbies",
        label: "Open lobbies",
        summary: "180m expiry · max 25 · 3 per host",
        values: { enabled: true, expiryMinutes: "180", maxSize: "25", memberGroups: "3", serverGroups: "40" },
    },
]

const channelValue = (value: string | boolean | undefined, label: string) =>
    typeof value === "string" && value ? idValue(value, label) : null

function ReturnedGenerator({
    id,
    available,
    disabled,
    edit,
}: {
    id: string
    available: boolean
    disabled: boolean
    edit: (key: string, value: string) => void
}) {
    const fresh = useContext(ConfigurationFreshContext)
    const used = useRef(false)
    useEffect(() => {
        if (!fresh || disabled || used.current) return
        used.current = true
        if (available) edit("generatorChannelId", id)
    }, [fresh, disabled, available, id, edit])
    return fresh && !available ? (
        <p className="notice">The selected generator is no longer available. Choose another</p>
    ) : null
}
export function LfgSettings(props: ConfigSectionProps<"lfg">) {
    const { data, configRevision: revision, jobs } = props.remote,
        settings = data.settings
    const selected = useGeneratorSelection(props, "lfg")?.channelId
    const nameOf = (id: string) => props.catalog?.channels.find((channel) => channel.id === id)?.name ?? `Channel ${id}`
    // Only voice generators can give group rooms their category, member limit and region
    const generators = data.generators.map((id) => ({ id, name: nameOf(id) }))
    const picks = { catalog: true, loading: props.catalogLoading, allowManual: props.catalogError }
    return (
        <div className="role-section">
            <section className="panel">
                <h2>Looking for group</h2>
                <p className="muted">
                    Members post a group with !lfg "activity" size and others join with !lfg join. A full group, or one
                    its host starts, gets a temporary voice room from the chosen generator that only the group can see,
                    and its members are mentioned once. Open groups now: {data.open}
                </p>
            </section>
            <ConfigForm<"lfg">
                queue={props.queue}
                connected={props.connected}
                jobs={jobs}
                title="Group settings"
                description="The chat command !lfg config changes the same settings"
                submitLabel="Save settings"
                snapshot={{
                    revision,
                    values: {
                        enabled: settings.enabled,
                        channelId: settings.channelId ?? "",
                        generatorChannelId: settings.generatorChannelId ?? "",
                        expiryMinutes: String(settings.expiryMinutes),
                        maxSize: String(settings.maxSize),
                        memberGroups: String(settings.memberGroups),
                        serverGroups: String(settings.serverGroups),
                    },
                }}
                operation={(values) => ({
                    type: "settings",
                    patch: {
                        enabled: Boolean(values.enabled),
                        channelId: channelValue(values.channelId, "group channel"),
                        generatorChannelId: channelValue(values.generatorChannelId, "voice generator"),
                        expiryMinutes: numberValue(
                            values.expiryMinutes,
                            ...LFG_LIMITS.expiryMinutes,
                            "how many minutes a group stays open",
                        ),
                        maxSize: numberValue(values.maxSize, ...LFG_LIMITS.maxSize, "the largest group size"),
                        memberGroups: numberValue(
                            values.memberGroups,
                            ...LFG_LIMITS.memberGroups,
                            "open groups per host",
                        ),
                        serverGroups: numberValue(
                            values.serverGroups,
                            ...LFG_LIMITS.serverGroups,
                            "open groups per server",
                        ),
                    },
                })}
                fields={(values, edit, disabled) => (
                    <>
                        <FeaturePresetsBar
                            presets={LFG_PRESETS}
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
                            Looking for group is on
                        </label>
                        <SearchPicker
                            {...picks}
                            label="Group channel"
                            options={publicationChannels(props.catalog)}
                            value={values.channelId ? [String(values.channelId)] : []}
                            disabled={disabled}
                            onChange={(ids) => edit("channelId", ids[0] ?? "")}
                        />
                        <SearchPicker
                            {...picks}
                            label="Voice generator"
                            options={generators}
                            value={values.generatorChannelId ? [String(values.generatorChannelId)] : []}
                            disabled={disabled}
                            onChange={(ids) => edit("generatorChannelId", ids[0] ?? "")}
                        />
                        {selected && (
                            <ReturnedGenerator
                                id={selected}
                                available={data.generators.includes(selected)}
                                disabled={disabled}
                                edit={edit}
                            />
                        )}
                        {!generators.length && (
                            <div className="notice">
                                <p>A voice generator creates a private room when the group starts</p>
                                {props.openSection && (
                                    <button
                                        className="secondary"
                                        type="button"
                                        disabled={disabled}
                                        onClick={() => {
                                            selectGenerator(props, "voice")
                                            props.openSection?.("voice")
                                        }}
                                    >
                                        Set up temporary voice
                                    </button>
                                )}
                            </div>
                        )}
                        <NumberField
                            label="Minutes a group stays open"
                            value={String(values.expiryMinutes)}
                            min={LFG_LIMITS.expiryMinutes[0]}
                            max={LFG_LIMITS.expiryMinutes[1]}
                            disabled={disabled}
                            required={false}
                            onChange={(value) => edit("expiryMinutes", value)}
                        />
                        <NumberField
                            label="Largest group size"
                            value={String(values.maxSize)}
                            min={LFG_LIMITS.maxSize[0]}
                            max={LFG_LIMITS.maxSize[1]}
                            disabled={disabled}
                            required={false}
                            onChange={(value) => edit("maxSize", value)}
                        />
                        <NumberField
                            label="Open groups per host"
                            value={String(values.memberGroups)}
                            min={LFG_LIMITS.memberGroups[0]}
                            max={LFG_LIMITS.memberGroups[1]}
                            disabled={disabled}
                            required={false}
                            onChange={(value) => edit("memberGroups", value)}
                        />
                        <NumberField
                            label="Open groups per server"
                            value={String(values.serverGroups)}
                            min={LFG_LIMITS.serverGroups[0]}
                            max={LFG_LIMITS.serverGroups[1]}
                            disabled={disabled}
                            required={false}
                            onChange={(value) => edit("serverGroups", value)}
                        />
                        <p className="field-help">
                            NeonFlux posts one card per group in the group channel and needs View channel and Send
                            messages there. Group sizes count the host, and a group with a start time stays open that
                            many minutes after it
                        </p>
                    </>
                )}
            />
        </div>
    )
}
