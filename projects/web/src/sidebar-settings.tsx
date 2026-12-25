import { useEffect, useRef, useState } from "react"
import type { DashboardCatalog, DashboardConfigurationOperationMap } from "@neonflux/backend/dashboard-contracts"
import { ChannelType } from "@neontechspace/fluxerly/core"
import { useDraftScope } from "./drafts"
import { ConfigForm } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { idValue } from "./configuration-values"
import { FluxerChannelGlyph } from "./fluxer-glyphs"
import { FormInputError } from "./settings-form"
import { SearchPicker } from "./search-picker"

const categories = (catalog?: DashboardCatalog) =>
    catalog?.channels.filter((channel) => channel.type === ChannelType.Category) ?? []

function linkName(value: string | boolean | undefined) {
    const parsed = typeof value === "string" ? value.trim() : ""
    if (!parsed.replace(/[\u000c\u202E]/g, "") || parsed.length > 100)
        throw new FormInputError("Use a link name with 1 to 100 characters")
    return parsed
}

/** The link as it sits in the server's channel list */
function SidebarLinkPreview({ name, categoryName }: { name: string; categoryName?: string | undefined }) {
    const trimmed = name.trim()
    return (
        <div className="fx-sidebar-snippet" role="img" aria-label={`Channel list with the link ${trimmed}`}>
            <div className="fx-sidebar-frame">
                {categoryName && (
                    <div className="fx-sidebar-category">
                        <FluxerChannelGlyph kind="category" size={12} className="fx-sidebar-cat-glyph" />
                        <span className="fx-sidebar-category-name">{categoryName}</span>
                    </div>
                )}
                <div
                    className={`fx-sidebar-channel fx-sidebar-channel--active${categoryName ? " fx-sidebar-channel--nested" : ""}`}
                >
                    <FluxerChannelGlyph kind="link" size={18} className="fx-sidebar-glyph" />
                    <span className={`fx-sidebar-channel-name${trimmed ? "" : " fx-sidebar-channel--placeholder"}`}>
                        {trimmed || "Enter a name"}
                    </span>
                </div>
                {["rules", "general"].map((channel) => (
                    <div key={channel} className="fx-sidebar-channel fx-sidebar-other" aria-hidden="true">
                        <FluxerChannelGlyph kind="text" size={18} className="fx-sidebar-glyph" />
                        <span className="fx-sidebar-channel-name">{channel}</span>
                    </div>
                ))}
            </div>
        </div>
    )
}

export function SidebarSettings(props: ConfigSectionProps<"sidebar"> & { refreshCatalog?: (() => void) | undefined }) {
    const server = useDraftScope()?.serverName ?? props.remote.serverId
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs },
        link = data.link,
        refreshCatalog = props.refreshCatalog
    const existingChannel = link ? props.catalog?.channels.find((channel) => channel.id === link.channelId) : undefined
    const initialAppliedIdsRef = useRef<Set<string> | null>(null)
    if (initialAppliedIdsRef.current === null) {
        initialAppliedIdsRef.current = new Set(jobs.filter((job) => job.state === "applied").map((job) => job.id))
    }
    const clearedJobIdsRef = useRef(new Set<string>())
    const seenRefreshedJobIdRef = useRef<string | undefined>(jobs.find((job) => job.state === "applied")?.id)
    const refreshedMissingRef = useRef<string | undefined>(undefined)
    const [held, setHeld] = useState<{
        jobId: string
        name: string
        categoryId?: string | null | undefined
        baseCatalog: DashboardCatalog | undefined
    } | null>(null)
    const latestApplied = jobs.find((job) => job.state === "applied")
    const latestAppliedOp =
        latestApplied?.family === "sidebar"
            ? (latestApplied.operation as DashboardConfigurationOperationMap["sidebar"])
            : undefined
    const newlyApplied =
        latestApplied &&
        latestAppliedOp &&
        !initialAppliedIdsRef.current.has(latestApplied.id) &&
        !clearedJobIdsRef.current.has(latestApplied.id)
            ? { id: latestApplied.id, operation: latestAppliedOp }
            : undefined
    const activeHeld =
        held ??
        (newlyApplied && (newlyApplied.operation.type === "set" || newlyApplied.operation.type === "add") && link
            ? {
                  jobId: newlyApplied.id,
                  name: newlyApplied.operation.name,
                  categoryId: newlyApplied.operation.type === "add" ? newlyApplied.operation.categoryId : undefined,
                  baseCatalog: props.catalog,
              }
            : null)
    const heldStillWaiting = Boolean(
        activeHeld &&
        link &&
        existingChannel?.name !== activeHeld.name &&
        (props.catalog === activeHeld.baseCatalog || props.catalogLoading),
    )
    useEffect(() => {
        if (latestApplied && latestApplied.id !== seenRefreshedJobIdRef.current) {
            seenRefreshedJobIdRef.current = latestApplied.id
            refreshCatalog?.()
            if (latestAppliedOp && (latestAppliedOp.type === "set" || latestAppliedOp.type === "add")) {
                setHeld({
                    jobId: latestApplied.id,
                    name: latestAppliedOp.name,
                    categoryId: latestAppliedOp.type === "add" ? latestAppliedOp.categoryId : undefined,
                    baseCatalog: props.catalog,
                })
            } else if (latestAppliedOp?.type === "remove") {
                clearedJobIdsRef.current.add(latestApplied.id)
                setHeld(null)
            }
        }
    }, [latestApplied, latestAppliedOp, refreshCatalog, props.catalog])
    useEffect(() => {
        if (!held) return
        if (
            !link ||
            existingChannel?.name === held.name ||
            (props.catalog !== held.baseCatalog && !props.catalogLoading)
        ) {
            clearedJobIdsRef.current.add(held.jobId)
            setHeld(null)
        }
    }, [held, link, existingChannel?.name, props.catalog, props.catalogLoading])
    useEffect(() => {
        if (!link || !props.catalog || props.catalogLoading || existingChannel) return
        const missingKey = `${link.channelId}:${link.revision}`
        if (refreshedMissingRef.current === missingKey) return
        refreshedMissingRef.current = missingKey
        refreshCatalog?.()
    }, [link, props.catalog, props.catalogLoading, existingChannel, refreshCatalog])
    const name = heldStillWaiting && activeHeld ? activeHeld.name : existingChannel?.name
    const existingCategoryId = existingChannel?.parentId ?? (heldStillWaiting ? activeHeld?.categoryId : undefined)
    const existingCategoryName = existingCategoryId
        ? props.catalog?.channels.find(
              (channel) => channel.id === existingCategoryId && channel.type === ChannelType.Category,
          )?.name
        : undefined
    const categoryNameOf = (categoryId: string | boolean | undefined) =>
        typeof categoryId === "string" && categoryId
            ? props.catalog?.channels.find(
                  (channel) => channel.id === categoryId && channel.type === ChannelType.Category,
              )?.name
            : undefined
    const nameField = (
        value: string | boolean | undefined,
        edit: (key: string, value: string | boolean) => void,
        disabled: boolean,
    ) => (
        <label>
            Name
            <input
                required
                maxLength={100}
                placeholder={link ? `Channel ${link.channelId}` : undefined}
                value={String(value)}
                disabled={disabled}
                onChange={(event) => edit("name", event.target.value)}
            />
        </label>
    )
    return (
        <div className="role-section">
            {link ? (
                <>
                    <ConfigForm<"sidebar">
                        {...common}
                        title="Dashboard link"
                        draftKey="Rename dashboard link"
                        description=""
                        submitLabel="Rename link"
                        fieldLabels={{ name: "Name" }}
                        snapshot={{ revision, values: { name: name ?? "" }, context: link.revision }}
                        operation={(values) => ({ type: "set", name: linkName(values.name) })}
                        fields={(values, edit, disabled) => (
                            <div className="with-preview">
                                <div>{nameField(values.name, edit, disabled)}</div>
                                <SidebarLinkPreview
                                    name={String(values.name ?? "")}
                                    categoryName={existingCategoryName}
                                />
                            </div>
                        )}
                    />
                    <details>
                        <summary>Remove the link</summary>
                        <ConfigForm<"sidebar">
                            {...common}
                            title="Remove dashboard link"
                            description=""
                            submitLabel="Remove link"
                            snapshot={{ revision, values: { confirm: false }, context: link.revision }}
                            operation={() => ({ type: "remove" })}
                            fields={(values, edit, disabled) => (
                                <label className="confirm-check">
                                    <input
                                        type="checkbox"
                                        checked={Boolean(values.confirm)}
                                        disabled={disabled}
                                        onChange={(event) => edit("confirm", event.target.checked)}
                                    />
                                    Delete the channel {name ?? link.channelId} on {server}
                                </label>
                            )}
                        />
                    </details>
                </>
            ) : (
                <ConfigForm<"sidebar">
                    {...common}
                    title="Dashboard link"
                    draftKey="Add dashboard link"
                    description=""
                    submitLabel="Add link"
                    submitUnchanged
                    snapshot={{ revision, values: { name: "NeonFlux dashboard", categoryId: "" } }}
                    operation={(values) => ({
                        type: "add",
                        name: linkName(values.name),
                        categoryId:
                            typeof values.categoryId === "string" && values.categoryId
                                ? idValue(values.categoryId, "category")
                                : null,
                    })}
                    fields={(values, edit, disabled) => (
                        <div className="with-preview">
                            <div>
                                {nameField(values.name, edit, disabled)}
                                <SearchPicker
                                    catalog
                                    label="Category"
                                    options={categories(props.catalog)}
                                    loading={props.catalogLoading}
                                    allowManual={props.catalogError}
                                    value={values.categoryId ? [String(values.categoryId)] : []}
                                    disabled={disabled}
                                    onChange={(ids) => edit("categoryId", ids[0] ?? "")}
                                />
                            </div>
                            <SidebarLinkPreview
                                name={String(values.name ?? "")}
                                categoryName={
                                    categoryNameOf(values.categoryId) ??
                                    (values.categoryId ? "Category " + String(values.categoryId) : undefined)
                                }
                            />
                        </div>
                    )}
                />
            )}
        </div>
    )
}
