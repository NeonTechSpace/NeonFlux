import type { DashboardCatalog } from "@neonflux/backend/dashboard-contracts"
import { ChannelType } from "@neontechspace/fluxerly/core"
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

export function SidebarSettings(props: ConfigSectionProps<"sidebar">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs },
        link = data.link
    const existingChannel = link ? props.catalog?.channels.find((channel) => channel.id === link.channelId) : undefined
    const name = existingChannel?.name
    const existingCategoryName = existingChannel?.parentId
        ? props.catalog?.channels.find(
              (channel) => channel.id === existingChannel.parentId && channel.type === ChannelType.Category,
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
                    command !sidebar changes the same settings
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
                        description="NeonFlux deletes the link channel it created"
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
                    description="NeonFlux creates one link channel, at the top level or in the category you choose"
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
                                categoryName={categoryNameOf(values.categoryId)}
                            />
                        </>
                    )}
                />
            )}
        </div>
    )
}
