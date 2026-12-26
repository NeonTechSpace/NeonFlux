import { LFG_LIMITS } from "@neonflux/contracts/lfg"
import type { LfgSettingsPatch } from "@neonflux/contracts/lfg"
import { useContext, useEffect, useRef } from "react"
import { selectGenerator, useGeneratorSelection } from "./group-generator"
import { ConfigForm, ConfigurationFreshContext } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { idValue, numberValue } from "./configuration-values"
import { SearchPicker } from "./search-picker"
import { publicationChannels } from "./catalog-options"
import {
    changedSettings,
    channelName,
    Fold,
    lengthText,
    NumberAmount,
    Plain,
    plural,
    Posted,
    PowerForm,
    settingsBefore,
    shortTime,
    snapshotOf,
    Split,
} from "./form-parts"
import type { FormValues } from "./settings-form"

const channelValue = (value: string | boolean | undefined, label: string) =>
    typeof value === "string" && value ? idValue(value, label) : null
const amounts = (...values: number[]) => values.map((value) => ({ value: String(value), label: String(value) }))
const stays = [45, 60, 120, 180].map((minutes) => ({ value: String(minutes), label: lengthText(minutes) }))
type Patch = Required<Omit<LfgSettingsPatch, "enabled">>
const settingsOf = {
    channelId: (values: FormValues) => channelValue(values.channelId, "channel for the groups"),
    generatorChannelId: (values: FormValues) => channelValue(values.generatorChannelId, "voice channel"),
    expiryMinutes: (values: FormValues) =>
        numberValue(values.expiryMinutes, ...LFG_LIMITS.expiryMinutes, "how many minutes a group stays open"),
    maxSize: (values: FormValues) => numberValue(values.maxSize, ...LFG_LIMITS.maxSize, "the largest group size"),
    memberGroups: (values: FormValues) =>
        numberValue(values.memberGroups, ...LFG_LIMITS.memberGroups, "open groups per person"),
    serverGroups: (values: FormValues) =>
        numberValue(values.serverGroups, ...LFG_LIMITS.serverGroups, "open groups at once"),
}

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
        <p className="notice">The voice channel you picked is not available any more. Choose another</p>
    ) : null
}
export function LfgSettings(props: ConfigSectionProps<"lfg">) {
    const { data, jobs } = props.remote,
        { settings } = data,
        snapshot = snapshotOf(props.remote)
    const selected = useGeneratorSelection(props, "lfg")?.channelId
    // Only channels that open voice rooms can give group rooms their category, member limit and region
    const generators = data.generators.map((id) => ({ id, name: channelName(props.catalog, id) }))
    const picks = { catalog: true, loading: props.catalogLoading, allowManual: props.catalogError }
    return (
        <div className="role-section">
            <PowerForm<"lfg">
                section={props}
                title="Looking for group"
                on={settings.enabled}
                operation={(enabled) => ({ type: "settings", patch: { enabled } })}
            />
            <Plain>
                <ConfigForm<"lfg">
                    queue={props.queue}
                    connected={props.connected}
                    jobs={jobs}
                    embedded
                    title="Groups"
                    description=""
                    fieldLabels={{
                        channelId: "Channel",
                        generatorChannelId: "Full groups get a room from",
                        expiryMinutes: "A group stays open for",
                        maxSize: "Most people in a group",
                        memberGroups: "Open groups per person",
                        serverGroups: "Open groups at once",
                    }}
                    fieldWords={{ expiryMinutes: (value) => lengthText(Number(value) || 0) }}
                    snapshot={{
                        ...snapshot,
                        values: {
                            channelId: settings.channelId ?? "",
                            generatorChannelId: settings.generatorChannelId ?? "",
                            expiryMinutes: String(settings.expiryMinutes),
                            maxSize: String(settings.maxSize),
                            memberGroups: String(settings.memberGroups),
                            serverGroups: String(settings.serverGroups),
                        },
                    }}
                    operation={(values, meta) => ({
                        type: "settings",
                        patch: changedSettings<Patch>(settingsOf, values, meta.baseValues),
                    })}
                    expectedBase={(meta, operation) =>
                        settingsBefore<Patch>(settingsOf, operation.patch, meta.baseValues)
                    }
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
                                            title: "Group #1: Deep Rock",
                                            description: "Newcomers welcome",
                                            fields: [
                                                { name: "Host", value: "@Rin" },
                                                { name: "Members, 2 of 4", value: "@Rin, @Kai" },
                                                {
                                                    name: "Open until",
                                                    value: shortTime(
                                                        Date.now() + (Number(values.expiryMinutes) || 0) * 60000,
                                                    ),
                                                },
                                                {
                                                    name: "Join",
                                                    value: `React with ✅ or send \`${props.prefix ?? "!"}lfg join 1\``,
                                                },
                                            ],
                                        },
                                    }}
                                    reactions={["✅"]}
                                />
                            }
                        >
                            <SearchPicker
                                {...picks}
                                label="Channel"
                                options={publicationChannels(props.catalog)}
                                value={values.channelId ? [String(values.channelId)] : []}
                                disabled={disabled}
                                onChange={(ids) => edit("channelId", ids[0] ?? "")}
                            />
                            {generators.length > 0 ? (
                                <>
                                    <SearchPicker
                                        {...picks}
                                        label="Full groups get a room from"
                                        options={generators}
                                        value={values.generatorChannelId ? [String(values.generatorChannelId)] : []}
                                        disabled={disabled}
                                        onChange={(ids) => edit("generatorChannelId", ids[0] ?? "")}
                                    />
                                </>
                            ) : (
                                <div className="notice">
                                    <p>No voice rooms for full groups yet</p>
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
                                            Set up voice rooms
                                        </button>
                                    )}
                                </div>
                            )}
                            {selected && (
                                <ReturnedGenerator
                                    id={selected}
                                    available={data.generators.includes(selected)}
                                    disabled={disabled}
                                    edit={edit}
                                />
                            )}
                            <NumberAmount
                                label="A group stays open for"
                                field="Minutes"
                                value={String(values.expiryMinutes)}
                                options={stays}
                                min={LFG_LIMITS.expiryMinutes[0]}
                                max={LFG_LIMITS.expiryMinutes[1]}
                                disabled={disabled}
                                onChange={(value) => edit("expiryMinutes", value)}
                            />
                            <NumberAmount
                                label="Most people in a group"
                                field="Number of people"
                                value={String(values.maxSize)}
                                options={amounts(5, 10, 25)}
                                min={LFG_LIMITS.maxSize[0]}
                                max={LFG_LIMITS.maxSize[1]}
                                disabled={disabled}
                                onChange={(value) => edit("maxSize", value)}
                            />
                            <Fold summary="More options">
                                <NumberAmount
                                    label="Open groups per person"
                                    field="Groups per person"
                                    value={String(values.memberGroups)}
                                    options={amounts(1, 2, 3)}
                                    min={LFG_LIMITS.memberGroups[0]}
                                    max={LFG_LIMITS.memberGroups[1]}
                                    disabled={disabled}
                                    onChange={(value) => edit("memberGroups", value)}
                                />
                                <NumberAmount
                                    label="Open groups at once"
                                    field="Groups in the server"
                                    value={String(values.serverGroups)}
                                    options={amounts(10, 20, 50)}
                                    min={LFG_LIMITS.serverGroups[0]}
                                    max={LFG_LIMITS.serverGroups[1]}
                                    disabled={disabled}
                                    onChange={(value) => edit("serverGroups", value)}
                                />
                            </Fold>
                        </Split>
                    )}
                />
            </Plain>
            {data.open > 0 && <p className="play-aside">{plural(data.open, "group")} open right now</p>}
        </div>
    )
}
