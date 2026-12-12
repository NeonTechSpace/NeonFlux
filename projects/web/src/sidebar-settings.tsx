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

function SidebarLinkPreview({
    caption,
    name,
    categoryName,
}: {
    caption: string
    name: string
    categoryName?: string | undefined
}) {
    const trimmed = name.trim()
    const hasName = trimmed.length > 0
    return (
        <div className="fx-sidebar-snippet">
            <div className="fx-sidebar-snippet-head">
                <span className="fx-sidebar-snippet-caption">{caption}</span>
                <span className="fx-sidebar-chip">{categoryName ? "In category" : "Top-level"}</span>
            </div>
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
                    <FluxerChannelGlyph kind="link" size={16} className="fx-sidebar-glyph" />
                    <span className={`fx-sidebar-channel-name${hasName ? "" : " fx-sidebar-channel--placeholder"}`}>
                        {hasName ? trimmed : "Enter a link name"}
                    </span>
                    <span className="fx-sidebar-badge">Link</span>
                </div>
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
            Link name
            <input
                required
                maxLength={100}
                value={String(value)}
                disabled={disabled}
                onChange={(event) => edit("name", event.target.value)}
            />
        </label>
    )
    return (
        <div className="role-section">
            <section className="panel">
                <h2>Dashboard link</h2>
                <p className="muted">
                    A link channel in the server sidebar that opens this server's NeonFlux dashboard page. The bot
                    creates the channel and needs Manage channels, and the bot's website address must be set. The chat
                    command <code>{props.prefix ?? "!"}sidebar</code> changes the same settings
                </p>
                {link && (
                    <>
                        <p>
                            Current link:{" "}
                            {name ??
                                (props.catalogLoading
                                    ? "Loading channel name"
                                    : `Channel ${link.channelId}. Refresh the channel list to show its name`)}
                        </p>
                        <SidebarLinkPreview
                            caption="Current Fluxer sidebar link"
                            name={name ?? `Channel ${link.channelId}`}
                            categoryName={existingCategoryName}
                        />
                    </>
                )}
            </section>
            {link ? (
                <>
                    <ConfigForm<"sidebar">
                        {...common}
                        title="Rename dashboard link"
                        description="Renaming also points the link at the bot's current website address"
                        submitLabel="Rename link"
                        snapshot={{ revision, values: { name: name ?? "" }, context: link.revision }}
                        operation={(values) => ({ type: "set", name: linkName(values.name) })}
                        fields={(values, edit, disabled) => (
                            <>
                                {nameField(values.name, edit, disabled)}
                                <SidebarLinkPreview
                                    caption="Fluxer sidebar preview"
                                    name={String(values.name ?? "")}
                                    categoryName={existingCategoryName}
                                />
                            </>
                        )}
                    />
                    <ConfigForm<"sidebar">
                        {...common}
                        title="Remove dashboard link"
                        description={`NeonFlux deletes its link channel ${name ?? ""} (ID ${link.channelId}) on server ${server}`}
                        submitLabel="Remove link"
                        snapshot={{ revision, values: { confirm: false }, context: link.revision }}
                        operation={() => ({ type: "remove" })}
                        fields={(values, edit, disabled) => (
                            <label>
                                <input
                                    type="checkbox"
                                    className="confirm-check"
                                    checked={Boolean(values.confirm)}
                                    disabled={disabled}
                                    onChange={(event) => edit("confirm", event.target.checked)}
                                />
                                Confirm removing the dashboard link
                            </label>
                        )}
                    />
                </>
            ) : (
                <ConfigForm<"sidebar">
                    {...common}
                    title="Add dashboard link"
                    description={`NeonFlux creates one link channel to the dashboard of server ${server}`}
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
                        <>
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
                            <p className="field-help">Leave the category empty for a top-level link</p>
                            <SidebarLinkPreview
                                caption="Fluxer sidebar preview"
                                name={String(values.name ?? "")}
                                categoryName={
                                    categoryNameOf(values.categoryId) ??
                                    (values.categoryId ? "Category " + String(values.categoryId) : undefined)
                                }
                            />
                        </>
                    )}
                />
            )}
        </div>
    )
}
