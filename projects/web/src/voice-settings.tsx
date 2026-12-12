import type { DashboardCatalog, DashboardConfigurationOperationMap } from "@neonflux/backend/dashboard-contracts"
import { visibleText } from "@neonflux/contracts/common"
import { ChannelType, text } from "@neontechspace/fluxerly/core"
import {
    VOICE_GENERATOR_LIMIT,
    VOICE_ROOM_LIMIT,
    isVoiceChannelName,
    isVoiceRegion,
    isVoiceTemplate,
} from "@neonflux/contracts/voice"
import { useEffect, useRef, useState } from "react"
import { ConfigForm, rowCard, savedRows } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { selectGenerator, useGeneratorSelection } from "./group-generator"
import { ChoiceField, NumberField } from "./configuration-fields"
import { idValue, numberValue } from "./configuration-values"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"
import { SearchPicker } from "./search-picker"

const categories = (catalog?: DashboardCatalog) =>
    catalog?.channels.filter((channel) => channel.type === ChannelType.Category) ?? []
const voiceChannels = (catalog?: DashboardCatalog) =>
    catalog?.channels.filter((channel) => channel.type === ChannelType.Voice) ?? []
function channelName(value: string | boolean | undefined) {
    const parsed = typeof value === "string" ? value.trim() : ""
    if (!isVoiceChannelName(parsed)) throw new FormInputError("Use a generator name with 1 to 100 characters")
    return parsed
}
function templateValue(value: string | boolean | undefined) {
    const parsed = typeof value === "string" ? value.trim() : ""
    if (!isVoiceTemplate(parsed))
        throw new FormInputError("Use a room name template with 1 to 100 characters and only the {owner} placeholder")
    return parsed
}
const limitValue = (value: string | boolean | undefined) =>
    typeof value === "string" && value.trim() ? numberValue(value, 1, 99, "default member limit") : null
function regionValue(value: string | boolean | undefined) {
    const parsed = typeof value === "string" ? value.trim() : ""
    if (!parsed) return null
    if (!isVoiceRegion(parsed))
        throw new FormInputError(
            "Leave the region empty for automatic routing, or enter a region ID of up to 64 letters, digits, dots, underscores or hyphens",
        )
    return parsed
}
const categoryValue = (value: string | boolean | undefined) =>
    typeof value === "string" && value ? idValue(value, "room category") : null

const REFRESH_SETTLE_MS = 5000

export function VoiceSettings(props: ConfigSectionProps<"voice"> & { refreshCatalog?: (() => void) | undefined }) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs },
        saved = savedRows(data.generators, props.removedDefinitions, (generator) => `generator:${generator.channelId}`)
    const group = useGeneratorSelection(props, "voice")
    const catalogNameOf = (id: string) => props.catalog?.channels.find((channel) => channel.id === id)?.name
    const initialAppliedIdsRef = useRef<Set<string> | null>(null)
    if (initialAppliedIdsRef.current === null) {
        initialAppliedIdsRef.current = new Set(jobs.filter((job) => job.state === "applied").map((job) => job.id))
    }
    const clearedJobIdsRef = useRef(new Set<string>())
    const [heldNames, setHeldNames] = useState<
        Record<string, { jobId: string; name: string; baseCatalog: DashboardCatalog | undefined }>
    >({})
    const latestApplied = jobs.find((job) => job.state === "applied")
    const latestAppliedOp =
        latestApplied?.family === "voice"
            ? (latestApplied.operation as DashboardConfigurationOperationMap["voice"])
            : undefined
    const newlyAppliedRename =
        latestApplied &&
        latestAppliedOp &&
        !initialAppliedIdsRef.current.has(latestApplied.id) &&
        !clearedJobIdsRef.current.has(latestApplied.id) &&
        latestAppliedOp.type === "generator-set" &&
        latestAppliedOp.patch.channelName
            ? {
                  jobId: latestApplied.id,
                  channelId: latestAppliedOp.channelId,
                  name: latestAppliedOp.patch.channelName,
              }
            : undefined
    useEffect(() => {
        if (!newlyAppliedRename) return
        setHeldNames((current) => {
            if (current[newlyAppliedRename.channelId]?.jobId === newlyAppliedRename.jobId) return current
            return {
                ...current,
                [newlyAppliedRename.channelId]: {
                    jobId: newlyAppliedRename.jobId,
                    name: newlyAppliedRename.name,
                    baseCatalog: props.catalog,
                },
            }
        })
    }, [newlyAppliedRename?.jobId, newlyAppliedRename?.channelId, newlyAppliedRename?.name, props.catalog])
    useEffect(() => {
        const entries = Object.entries(heldNames)
        if (!entries.length) return
        let changed = false
        const next: typeof heldNames = {}
        for (const [channelId, entry] of entries) {
            const liveName = catalogNameOf(channelId)
            const catalogUpdated = props.catalog !== entry.baseCatalog && !props.catalogLoading
            const generatorExists = data.generators.some((generator) => generator.channelId === channelId)
            if (!generatorExists || liveName === entry.name || catalogUpdated) {
                clearedJobIdsRef.current.add(entry.jobId)
                changed = true
            } else {
                next[channelId] = entry
            }
        }
        if (changed) setHeldNames(next)
    }, [heldNames, props.catalog, props.catalogLoading, data.generators])
    const nameOf = (id: string) => {
        const liveName = catalogNameOf(id)
        const held = heldNames[id]
        if (held && liveName !== held.name && (props.catalog === held.baseCatalog || props.catalogLoading)) {
            return held.name
        }
        if (newlyAppliedRename && newlyAppliedRename.channelId === id && liveName !== newlyAppliedRename.name) {
            return newlyAppliedRename.name
        }
        return liveName
    }
    // Channel names come from the channel list loaded with the dashboard. A generator created or renamed after that,
    // from the dashboard or from chat, reloads the list once so its current name shows instead of its ID
    const signature = data.generators.map((generator) => `${generator.channelId}:${generator.revision}`).join(","),
        shown = useRef(signature),
        requestedSig = useRef<string | undefined>(undefined)
    const [refreshState, setRefreshState] = useState<{
        signature: string
        baseCatalog: DashboardCatalog | undefined
        sawLoading: boolean
        settled: boolean
    } | null>(null)
    const ready = Boolean(props.catalog) && !props.catalogLoading,
        missing = ready && data.generators.some((generator) => !catalogNameOf(generator.channelId))
    const refreshCatalog = props.refreshCatalog
    useEffect(() => {
        if (!ready || requestedSig.current === signature || (!missing && shown.current === signature)) return
        requestedSig.current = signature
        shown.current = signature
        if (refreshCatalog) {
            refreshCatalog()
            setRefreshState({ signature, baseCatalog: props.catalog, sawLoading: false, settled: false })
        } else {
            setRefreshState({ signature, baseCatalog: props.catalog, sawLoading: false, settled: true })
        }
    }, [ready, missing, signature, refreshCatalog, props.catalog])
    useEffect(() => {
        if (!refreshState || refreshState.signature !== signature || refreshState.settled) return
        if (props.catalogLoading && !refreshState.sawLoading) {
            setRefreshState((current) => (current ? { ...current, sawLoading: true } : current))
            return
        }
        if (
            (refreshState.sawLoading && !props.catalogLoading) ||
            props.catalog !== refreshState.baseCatalog ||
            props.catalogError
        ) {
            setRefreshState((current) => (current ? { ...current, settled: true } : current))
            return
        }
        const timer = setTimeout(() => {
            setRefreshState((current) =>
                current && current.signature === signature ? { ...current, settled: true } : current,
            )
        }, REFRESH_SETTLE_MS)
        return () => clearTimeout(timer)
    }, [refreshState, signature, props.catalogLoading, props.catalog, props.catalogError])
    const refreshSettled = Boolean(
        refreshState &&
        refreshState.signature === signature &&
        (refreshState.settled || props.catalog !== refreshState.baseCatalog || props.catalogError),
    )
    const label = (id: string) =>
        nameOf(id) ??
        (props.catalogLoading
            ? "Loading channel name"
            : !props.catalog
              ? `Channel ${id}`
              : refreshSettled || !refreshCatalog
                ? `Unavailable channel ${id}`
                : "Loading channel name")
    const attachable = voiceChannels(props.catalog).filter(
        (channel) => !data.generators.some((generator) => generator.channelId === channel.id),
    )
    const roomFields = (
        values: FormValues,
        edit: (key: string, value: string | boolean) => void,
        disabled: boolean,
    ) => (
        <>
            <SearchPicker
                catalog
                label="Room category"
                options={categories(props.catalog)}
                loading={props.catalogLoading}
                allowManual={props.catalogError}
                value={values.categoryId ? [String(values.categoryId)] : []}
                disabled={disabled}
                onChange={(ids) => edit("categoryId", ids[0] ?? "")}
            />
            <label>
                Room name template
                <input
                    required
                    maxLength={100}
                    value={String(values.template)}
                    disabled={disabled}
                    onChange={(event) => edit("template", event.target.value)}
                />
            </label>
            <p className="field-help">
                Sample room ·{" "}
                {isVoiceTemplate(String(values.template).trim())
                    ? visibleText(
                          text.truncate(visibleText(String(values.template).replaceAll("{owner}", "Rin")), {
                              maxLength: 100,
                              suffix: "",
                          }),
                      ) || "Voice room"
                    : "Use a name with only the {owner} placeholder"}
            </p>
            <NumberField
                label="Default member limit"
                value={String(values.userLimit)}
                min={1}
                max={99}
                disabled={disabled}
                required={false}
                onChange={(value) => edit("userLimit", value)}
            />
            <label>
                Voice region
                <input
                    maxLength={64}
                    value={String(values.region)}
                    disabled={disabled}
                    onChange={(event) => edit("region", event.target.value)}
                />
            </label>
            <p className="field-help">
                Leave the category empty for top-level rooms, the limit empty for no limit and the region empty for
                automatic routing. {"{owner}"} becomes the room owner's name
            </p>
            {values.panel !== undefined && (
                <label>
                    <input
                        type="checkbox"
                        checked={Boolean(values.panel)}
                        disabled={disabled}
                        onChange={(event) => edit("panel", event.target.checked)}
                    />
                    Post a controls card with reactions in each new room
                </label>
            )}
        </>
    )
    const fields = (
        values: FormValues,
        edit: (key: string, value: string | boolean) => void,
        disabled: boolean,
        label: string,
    ) => (
        <>
            <label>
                {label}
                <input
                    required
                    maxLength={100}
                    value={String(values.channelName)}
                    disabled={disabled}
                    onChange={(event) => edit("channelName", event.target.value)}
                />
            </label>
            {roomFields(values, edit, disabled)}
        </>
    )
    return (
        <div className="role-section">
            <section className="panel">
                <h2>Temporary voice rooms</h2>
                <p className="muted">
                    Generators {saved.length}/{VOICE_GENERATOR_LIMIT}, live rooms {data.rooms}/{VOICE_ROOM_LIMIT}.
                    Members who join a generator get their own room, which NeonFlux deletes after it has been empty for
                    45 seconds
                </p>
                {group && props.openSection && (
                    <div className="actions">
                        {saved.map((generator) => (
                            <button
                                key={generator.channelId}
                                type="button"
                                className="secondary"
                                disabled={!props.connected}
                                onClick={() => {
                                    selectGenerator(props, "lfg", generator.channelId)
                                    props.openSection?.("lfg")
                                }}
                            >
                                Use {label(generator.channelId)} for groups
                            </button>
                        ))}
                        <button className="secondary" type="button" onClick={() => props.openSection?.("lfg")}>
                            Return to group settings
                        </button>
                    </div>
                )}
            </section>
            <ConfigForm<"voice">
                {...common}
                title="Add generator"
                description="Choose the channel members join, then set the defaults for their rooms"
                resetAfterApplied
                submitLabel="Add generator"
                submitUnchanged
                snapshot={{
                    revision,
                    values: {
                        mode: "create",
                        existingChannelId: "",
                        channelName: "Join to create",
                        categoryId: "",
                        template: "{owner}'s room",
                        userLimit: "",
                        region: "",
                        panel: true,
                    },
                }}
                operation={(values) => {
                    if (saved.length >= VOICE_GENERATOR_LIMIT)
                        throw new FormInputError(
                            `A server can have at most ${VOICE_GENERATOR_LIMIT} generators. Remove one first`,
                        )
                    const attach = values.mode === "attach"
                    if (attach && !values.existingChannelId) throw new FormInputError("Choose a voice channel")
                    const existingChannelId = attach ? idValue(values.existingChannelId, "voice channel") : undefined
                    const known = existingChannelId && nameOf(existingChannelId)?.trim()
                    return {
                        type: "generator-add",
                        ...(existingChannelId
                            ? {
                                  existingChannelId,
                                  channelName: known && isVoiceChannelName(known) ? known : "Voice generator",
                              }
                            : { channelName: channelName(values.channelName) }),
                        categoryId: categoryValue(values.categoryId),
                        template: templateValue(values.template),
                        userLimit: limitValue(values.userLimit),
                        region: regionValue(values.region),
                        panel: Boolean(values.panel),
                    }
                }}
                fields={(values, edit, disabled) => (
                    <>
                        <ChoiceField
                            label="Generator channel"
                            value={String(values.mode)}
                            disabled={disabled}
                            onChange={(mode) => edit("mode", mode)}
                            options={[
                                { value: "create", label: "Create a new voice channel" },
                                { value: "attach", label: "Attach existing voice channel" },
                            ]}
                        />
                        {values.mode === "attach" ? (
                            <SearchPicker
                                catalog
                                label="Voice channel"
                                options={attachable}
                                loading={props.catalogLoading}
                                allowManual={props.catalogError}
                                value={values.existingChannelId ? [String(values.existingChannelId)] : []}
                                disabled={disabled}
                                onChange={(ids) => edit("existingChannelId", ids[0] ?? "")}
                            />
                        ) : (
                            <label>
                                New generator name
                                <input
                                    required
                                    maxLength={100}
                                    value={String(values.channelName)}
                                    disabled={disabled}
                                    onChange={(event) => edit("channelName", event.target.value)}
                                />
                            </label>
                        )}
                        {roomFields(values, edit, disabled)}
                    </>
                )}
            />
            {data.generators.map((generator) => {
                const name = nameOf(generator.channelId)
                const { card } = rowCard(common, props.removedDefinitions, `generator:${generator.channelId}`)
                return (
                    <details key={generator.channelId}>
                        <summary>{label(generator.channelId)}</summary>
                        <div className="role-section">
                            <ConfigForm<"voice">
                                {...card}
                                draftKey={`generator:${generator.channelId}`}
                                title={`Generator ${name ?? generator.channelId}`}
                                description="Room settings apply to rooms created after saving. A new name renames the generator channel"
                                snapshot={{
                                    revision,
                                    values: {
                                        channelName: name ?? "",
                                        categoryId: generator.categoryId ?? "",
                                        template: generator.template,
                                        userLimit: generator.userLimit === null ? "" : String(generator.userLimit),
                                        region: generator.region ?? "",
                                        panel: generator.panel !== false,
                                    },
                                }}
                                operation={(values) => {
                                    const renamed =
                                        typeof values.channelName === "string" &&
                                        values.channelName.trim() &&
                                        values.channelName.trim() !== name
                                            ? { channelName: channelName(values.channelName) }
                                            : {}
                                    return {
                                        type: "generator-set",
                                        channelId: generator.channelId,
                                        expectedRevision: generator.revision,
                                        patch: {
                                            ...renamed,
                                            categoryId: categoryValue(values.categoryId),
                                            template: templateValue(values.template),
                                            userLimit: limitValue(values.userLimit),
                                            region: regionValue(values.region),
                                            panel: Boolean(values.panel),
                                        },
                                    }
                                }}
                                fields={(values, edit, disabled) => fields(values, edit, disabled, "Generator name")}
                            />
                            <ConfigForm<"voice">
                                {...card}
                                draftKey={`generator-remove:${generator.channelId}`}
                                title={`Remove generator ${name ?? generator.channelId}`}
                                description="The channel stays as an ordinary voice channel. Existing rooms are still deleted once they are empty"
                                submitLabel="Remove generator"
                                submitUnchanged
                                snapshot={{ revision, values: {}, context: generator.revision }}
                                operation={() => ({
                                    type: "generator-remove",
                                    channelId: generator.channelId,
                                    expectedRevision: generator.revision,
                                })}
                                fields={() => null}
                            />
                        </div>
                    </details>
                )
            })}
        </div>
    )
}
