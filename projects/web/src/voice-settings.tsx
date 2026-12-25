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
import { idValue, numberValue } from "./configuration-values"
import { FluxerChannelGlyph } from "./fluxer-glyphs"
import { Item, Items } from "./page-parts"
import { Adder, Choices, Fold, NumberAmount, plural, snapshotOf, Split } from "./form-parts"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"
import { SearchPicker } from "./search-picker"

const categories = (catalog?: DashboardCatalog) =>
    catalog?.channels.filter((channel) => channel.type === ChannelType.Category) ?? []
const voiceChannels = (catalog?: DashboardCatalog) =>
    catalog?.channels.filter((channel) => channel.type === ChannelType.Voice) ?? []
function channelName(value: string | boolean | undefined) {
    const parsed = typeof value === "string" ? value.trim() : ""
    if (!isVoiceChannelName(parsed)) throw new FormInputError("Give the channel a name with 1 to 100 characters")
    return parsed
}
function templateValue(value: string | boolean | undefined) {
    const parsed = typeof value === "string" ? value.trim() : ""
    if (!isVoiceTemplate(parsed))
        throw new FormInputError(
            "Give rooms a name with 1 to 100 characters. {owner} is the only word in braces it can hold",
        )
    return parsed
}
const limitValue = (value: string | boolean | undefined) =>
    typeof value === "string" && value.trim() ? numberValue(value, 1, 99, "the number of people") : null
function regionValue(value: string | boolean | undefined) {
    const parsed = typeof value === "string" ? value.trim() : ""
    if (!parsed) return null
    if (!isVoiceRegion(parsed))
        throw new FormInputError(
            "Leave the region empty, or enter a region ID of up to 64 letters, digits, dots, underscores or hyphens",
        )
    return parsed
}
const categoryValue = (value: string | boolean | undefined) =>
    typeof value === "string" && value ? idValue(value, "room category") : null

const roomName = (template: string) =>
    isVoiceTemplate(template.trim())
        ? visibleText(
              text.truncate(visibleText(template.replaceAll("{owner}", "Rin")), { maxLength: 100, suffix: "" }),
          ) || "Voice room"
        : undefined
const roomSizes = [
    { value: "", label: "Everyone" },
    { value: "2", label: "2" },
    { value: "5", label: "5" },
    { value: "10", label: "10" },
]
/** The channel list once Rin joined the starting channel and got a room */
function RoomPreview({
    start,
    category,
    values,
}: {
    start: string
    category?: string | undefined
    values: FormValues
}) {
    const name = roomName(String(values.template)),
        room = (
            <>
                {category && (
                    <div className="fx-sidebar-category">
                        <FluxerChannelGlyph kind="category" size={14} className="fx-sidebar-cat-glyph" />
                        <span className="fx-sidebar-category-name">{category}</span>
                    </div>
                )}
                <div className="fx-sidebar-channel fx-sidebar-channel--active">
                    <FluxerChannelGlyph kind="voice" size={18} className="fx-sidebar-glyph" />
                    <span
                        className={
                            name ? "fx-sidebar-channel-name" : "fx-sidebar-channel-name fx-sidebar-channel--placeholder"
                        }
                    >
                        {name ?? "Only {owner} fits in braces"}
                    </span>
                    {values.userLimit !== "" && <span className="fx-sidebar-badge">1/{values.userLimit}</span>}
                </div>
                <div className="play-sidebar-person">
                    <span aria-hidden="true">R</span>
                    Rin
                </div>
            </>
        )
    return (
        <div
            className="fx-sidebar-frame play-sidebar-preview"
            role="img"
            aria-label={`${start} opens the room ${name ?? "?"}`}
        >
            <div className="fx-sidebar-channel">
                <FluxerChannelGlyph kind="voice" size={18} className="fx-sidebar-glyph" />
                <span className="fx-sidebar-channel-name">{start}</span>
            </div>
            {room}
        </div>
    )
}

const REFRESH_SETTLE_MS = 5000

export function VoiceSettings(props: ConfigSectionProps<"voice"> & { refreshCatalog?: (() => void) | undefined }) {
    const { data, jobs } = props.remote,
        snapshot = snapshotOf(props.remote),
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
    const categoryName = (id: string | boolean | null | undefined) => (id ? catalogNameOf(String(id)) : undefined)
    const roomFields = (
        values: FormValues,
        edit: (key: string, value: string | boolean) => void,
        disabled: boolean,
    ) => (
        <>
            <label>
                Rooms are called
                <input
                    required
                    maxLength={100}
                    value={String(values.template)}
                    disabled={disabled}
                    onChange={(event) => edit("template", event.target.value)}
                />
            </label>
            <NumberAmount
                label="Room for"
                field="Number of people"
                value={String(values.userLimit)}
                options={roomSizes}
                min={1}
                max={99}
                disabled={disabled}
                onChange={(value) => edit("userLimit", value)}
            />
            <label>
                <input
                    type="checkbox"
                    checked={Boolean(values.panel)}
                    disabled={disabled}
                    onChange={(event) => edit("panel", event.target.checked)}
                />
                Post a card in each room to lock, hide or resize it
            </label>
            <Fold summary="More options">
                <SearchPicker
                    catalog
                    label="Category for the rooms"
                    options={categories(props.catalog)}
                    loading={props.catalogLoading}
                    allowManual={props.catalogError}
                    value={values.categoryId ? [String(values.categoryId)] : []}
                    disabled={disabled}
                    onChange={(ids) => edit("categoryId", ids[0] ?? "")}
                />
                <label>
                    Voice region
                    <input
                        maxLength={64}
                        placeholder="Automatic"
                        value={String(values.region)}
                        disabled={disabled}
                        onChange={(event) => edit("region", event.target.value)}
                    />
                </label>
            </Fold>
        </>
    )
    const fieldLabels = {
        channelName: "Channel people join",
        categoryId: "Category for the rooms",
        template: "Rooms are called",
        userLimit: "Room for",
        region: "Voice region",
        panel: "Controls in each room",
    }
    return (
        <div className="role-section">
            {group && props.openSection && (
                <div className="notice">
                    <p>
                        {saved.length
                            ? "Choose the channel whose rooms groups should get"
                            : "Create a channel here, then use its rooms for groups"}
                    </p>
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
                        <button className="quiet" type="button" onClick={() => props.openSection?.("lfg")}>
                            Back to Looking for group
                        </button>
                    </div>
                </div>
            )}
            {data.generators.length > 0 && (
                <Items label="Channels that open rooms">
                    {data.generators.map((generator) => {
                        const name = nameOf(generator.channelId),
                            row = `generator:${generator.channelId}`
                        const { card } = rowCard(common, props.removedDefinitions, row)
                        return (
                            <Item
                                key={generator.channelId}
                                row={row}
                                name={label(generator.channelId)}
                                about={[
                                    `Opens “${roomName(generator.template) ?? generator.template}”`,
                                    generator.userLimit === null
                                        ? ""
                                        : `for ${plural(generator.userLimit, "person").replace("persons", "people")}`,
                                    categoryName(generator.categoryId)
                                        ? `in ${categoryName(generator.categoryId)}`
                                        : "",
                                ]
                                    .filter(Boolean)
                                    .join(" ")}
                            >
                                {() => (
                                    <>
                                        <ConfigForm<"voice">
                                            {...card}
                                            embedded
                                            draftKey={row}
                                            title={`Rooms of ${name ?? generator.channelId}`}
                                            description=""
                                            fieldLabels={fieldLabels}
                                            snapshot={{
                                                ...snapshot,
                                                values: {
                                                    channelName: name ?? "",
                                                    categoryId: generator.categoryId ?? "",
                                                    template: generator.template,
                                                    userLimit:
                                                        generator.userLimit === null ? "" : String(generator.userLimit),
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
                                            fields={(values, edit, disabled) => (
                                                <Split
                                                    preview={
                                                        <RoomPreview
                                                            start={
                                                                String(values.channelName) || label(generator.channelId)
                                                            }
                                                            category={categoryName(values.categoryId)}
                                                            values={values}
                                                        />
                                                    }
                                                >
                                                    <label>
                                                        Channel people join
                                                        <input
                                                            required
                                                            maxLength={100}
                                                            value={String(values.channelName)}
                                                            disabled={disabled}
                                                            onChange={(event) =>
                                                                edit("channelName", event.target.value)
                                                            }
                                                        />
                                                    </label>
                                                    {roomFields(values, edit, disabled)}
                                                </Split>
                                            )}
                                        />
                                        <div className="play-acts">
                                            <ConfigForm<"voice">
                                                {...card}
                                                embedded
                                                draftKey={`generator-remove:${generator.channelId}`}
                                                title={`Stop opening rooms from ${name ?? generator.channelId}`}
                                                description=""
                                                submitLabel="Stop opening rooms"
                                                submitUnchanged
                                                snapshot={{ ...snapshot, values: {}, context: generator.revision }}
                                                operation={() => ({
                                                    type: "generator-remove",
                                                    channelId: generator.channelId,
                                                    expectedRevision: generator.revision,
                                                })}
                                                fields={() => null}
                                            />
                                        </div>
                                    </>
                                )}
                            </Item>
                        )
                    })}
                </Items>
            )}
            {saved.length < VOICE_GENERATOR_LIMIT ? (
                <Adder
                    label="New voice rooms"
                    open={!data.generators.length}
                    draftKey="Add voice rooms"
                    made={saved.length}
                >
                    <ConfigForm<"voice">
                        {...common}
                        embedded
                        title="Add voice rooms"
                        description=""
                        resetAfterApplied
                        submitLabel="Create"
                        submitUnchanged
                        fieldLabels={fieldLabels}
                        snapshot={{
                            ...snapshot,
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
                            const attach = values.mode === "attach"
                            if (attach && !values.existingChannelId) throw new FormInputError("Choose a voice channel")
                            const existingChannelId = attach
                                ? idValue(values.existingChannelId, "voice channel")
                                : undefined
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
                            <Split
                                preview={
                                    <RoomPreview
                                        start={
                                            values.mode === "attach"
                                                ? values.existingChannelId
                                                    ? label(String(values.existingChannelId))
                                                    : "Your channel"
                                                : String(values.channelName) || "Your channel"
                                        }
                                        category={categoryName(values.categoryId)}
                                        values={values}
                                    />
                                }
                            >
                                <Choices
                                    label="People join"
                                    value={String(values.mode)}
                                    disabled={disabled}
                                    onChange={(mode) => edit("mode", mode)}
                                    options={[
                                        { value: "create", label: "A new channel" },
                                        { value: "attach", label: "One that exists" },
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
                                        Its name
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
                            </Split>
                        )}
                    />
                </Adder>
            ) : (
                <p className="notice">
                    A server can have {VOICE_GENERATOR_LIMIT} channels that open rooms. Remove one to add another
                </p>
            )}
            {data.rooms > 0 && (
                <p className="play-aside">
                    {data.rooms >= VOICE_ROOM_LIMIT
                        ? `All ${VOICE_ROOM_LIMIT} rooms a server can have are open, so new ones wait until one closes`
                        : `${plural(data.rooms, "room")} open right now`}
                </p>
            )}
        </div>
    )
}
