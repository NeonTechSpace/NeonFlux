import {
    STICKY_DEFAULT_INTERVAL,
    STICKY_LIMIT,
    STICKY_MAX_INTERVAL,
    STICKY_MIN_INTERVAL,
} from "@neonflux/contracts/sticky"
import { ChannelType } from "@neontechspace/fluxerly/core"
import { ConfigForm, rowCard, savedRows } from "./configuration-form"
import type { ConfigSectionProps } from "./configuration-form"
import { NumberField } from "./configuration-fields"
import { numberValue } from "./configuration-values"
import { FluxerChannelGlyph } from "./fluxer-glyphs"
import { FluxerMessagePreview } from "./fluxer-preview"
import { FormInputError } from "./settings-form"
import type { FormValues } from "./settings-form"
import { SearchPicker } from "./search-picker"
import { publicationChannels } from "./catalog-options"

function contentValue(value: string | boolean | undefined) {
    const text = typeof value === "string" ? value : ""
    if (!text.trim() || text.length > 2000) throw new FormInputError("Use sticky text with 1 to 2000 characters")
    return text
}
const intervalValue = (value: string | boolean | undefined) =>
    numberValue(value, STICKY_MIN_INTERVAL, STICKY_MAX_INTERVAL, "a repost interval in seconds")

export function StickySettings(props: ConfigSectionProps<"sticky">) {
    const { data, configRevision: revision, jobs } = props.remote,
        common = { queue: props.queue, connected: props.connected, jobs }
    const channels = publicationChannels(props.catalog),
        channelOf = (id: string) => props.catalog?.channels.find((channel) => channel.id === id),
        nameOf = (id: string) => channelOf(id)?.name ?? `Channel ${id}`
    const fields = (
        values: FormValues,
        edit: (key: string, value: string | boolean) => void,
        disabled: boolean,
        channelId: string,
    ) => {
        const channel = channelId ? channelOf(channelId) : undefined
        const channelLabel = channel ? `#${channel.name}` : channelId ? `#channel-${channelId}` : "#channel"
        const glyphKind = channel?.type === ChannelType.Announcement ? "announcement" : "text"
        const parsedInterval = Number(values.intervalSeconds)
        const validInterval =
            Number.isInteger(parsedInterval) &&
            parsedInterval >= STICKY_MIN_INTERVAL &&
            parsedInterval <= STICKY_MAX_INTERVAL
        const intervalLabel = validInterval ? `Reposts at most every ${parsedInterval}s` : "Pinned at channel bottom"
        return (
            <>
                <label>
                    Sticky text
                    <textarea
                        required
                        maxLength={2000}
                        rows={4}
                        value={String(values.content)}
                        disabled={disabled}
                        onChange={(event) => edit("content", event.target.value)}
                    />
                </label>
                <NumberField
                    label="Repost interval in seconds"
                    value={String(values.intervalSeconds)}
                    min={STICKY_MIN_INTERVAL}
                    max={STICKY_MAX_INTERVAL}
                    disabled={disabled}
                    required={false}
                    onChange={(value) => edit("intervalSeconds", value)}
                />
                <p className="field-help">
                    After members post, NeonFlux sends the text again and deletes its previous copy, at most once per
                    interval, so a busy channel stays readable. Mentions in the text do not notify anyone
                </p>
                {validInterval && (
                    <p className="field-help">
                        Example: If someone posts right after the sticky, the next copy can appear after{" "}
                        {parsedInterval} seconds. The old copy is removed once the new one posts
                    </p>
                )}
                <div className="fx-sticky-preview">
                    <div className="fx-sticky-banner">
                        <span className="fx-sticky-banner-label">
                            <FluxerChannelGlyph kind={glyphKind} size={14} className="fx-sticky-banner-glyph" />
                            Pinned to bottom of {channelLabel}
                        </span>
                        <span className="fx-sticky-interval">{intervalLabel}</span>
                    </div>
                    <div className="fx-sticky-body">
                        <FluxerMessagePreview
                            message={{ content: String(values.content ?? "") }}
                            heading="Sticky message"
                            authorName="NeonFlux"
                            authorBadge="BOT"
                            channelLabel={channelLabel}
                            hideChrome
                            timestampLabel="Pinned at bottom"
                            showDisclaimer={false}
                            emptyText="Type sticky text above to preview the message kept at the bottom of the channel"
                        />
                    </div>
                    <div className="fx-sticky-composer" aria-hidden="true">
                        <span className="fx-sticky-composer-plus">+</span>
                        <span>Message {channelLabel}</span>
                    </div>
                </div>
            </>
        )
    }
    const saved = savedRows(data.stickies, props.removedDefinitions, (sticky) => `sticky:${sticky.channelId}`),
        used = new Set(saved.map((sticky) => sticky.channelId))
    return (
        <div className="role-section">
            <section className="panel">
                <h2>Sticky messages</h2>
                <p className="muted">
                    Sticky messages {saved.length}/{STICKY_LIMIT}. Each keeps one bot message at the bottom of its
                    channel. The chat command !sticky changes the same settings
                </p>
            </section>
            {data.stickies.map((sticky) => {
                const { card } = rowCard(common, props.removedDefinitions, `sticky:${sticky.channelId}`)
                return (
                    <details key={sticky.channelId}>
                        <summary>
                            {nameOf(sticky.channelId)}: Every {sticky.intervalSeconds} seconds at most
                        </summary>
                        <div className="role-section">
                            <ConfigForm<"sticky">
                                {...card}
                                draftKey={`sticky:${sticky.channelId}`}
                                title={`Sticky in ${nameOf(sticky.channelId)}`}
                                description="Saving posts the new text at once and deletes the previous copy"
                                snapshot={{
                                    revision,
                                    values: {
                                        content: sticky.content,
                                        intervalSeconds: String(sticky.intervalSeconds),
                                    },
                                }}
                                operation={(values) => ({
                                    type: "set",
                                    channelId: sticky.channelId,
                                    content: contentValue(values.content),
                                    intervalSeconds: intervalValue(values.intervalSeconds),
                                })}
                                fields={(values, edit, disabled) => fields(values, edit, disabled, sticky.channelId)}
                            />
                            <ConfigForm<"sticky">
                                {...card}
                                draftKey={`sticky-remove:${sticky.channelId}`}
                                title={`Remove the sticky in ${nameOf(sticky.channelId)}`}
                                description="NeonFlux stops reposting and deletes its last copy"
                                submitLabel="Remove sticky"
                                snapshot={{ revision, values: { confirm: false }, context: sticky.revision }}
                                operation={() => ({ type: "remove", channelId: sticky.channelId })}
                                fields={(values, edit, disabled) => (
                                    <label>
                                        <input
                                            type="checkbox"
                                            className="confirm-check"
                                            checked={Boolean(values.confirm)}
                                            disabled={disabled}
                                            onChange={(event) => edit("confirm", event.target.checked)}
                                        />
                                        Confirm removing this sticky
                                    </label>
                                )}
                            />
                        </div>
                    </details>
                )
            })}
            {saved.length < STICKY_LIMIT ? (
                <ConfigForm<"sticky">
                    {...common}
                    title="Add sticky message"
                    description="Choose a text or announcement channel. NeonFlux needs View channel and Send messages there"
                    submitLabel="Add sticky"
                    snapshot={{
                        revision,
                        values: { channelId: "", content: "", intervalSeconds: String(STICKY_DEFAULT_INTERVAL) },
                    }}
                    operation={(values) => {
                        const channelId = typeof values.channelId === "string" ? values.channelId : ""
                        if (!channelId) throw new FormInputError("Choose a channel")
                        if (used.has(channelId))
                            throw new FormInputError("This channel already has a sticky message. Change it above")
                        return {
                            type: "set",
                            channelId,
                            content: contentValue(values.content),
                            intervalSeconds: intervalValue(values.intervalSeconds),
                        }
                    }}
                    fields={(values, edit, disabled) => (
                        <>
                            <SearchPicker
                                catalog
                                label="Channel"
                                options={channels}
                                loading={props.catalogLoading}
                                allowManual={props.catalogError}
                                value={values.channelId ? [String(values.channelId)] : []}
                                disabled={disabled}
                                onChange={(ids) => edit("channelId", ids[0] ?? "")}
                            />
                            {fields(
                                values,
                                edit,
                                disabled,
                                typeof values.channelId === "string" ? values.channelId : "",
                            )}
                        </>
                    )}
                />
            ) : (
                <section className="panel">
                    <h2>Add sticky message</h2>
                    <p className="muted">
                        This server has the maximum of {STICKY_LIMIT} sticky messages. Remove one to add another
                    </p>
                </section>
            )}
        </div>
    )
}
