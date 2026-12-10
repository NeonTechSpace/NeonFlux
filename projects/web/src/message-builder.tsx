import { useId, useRef, useState } from "react"
import type { JSX, ReactNode } from "react"
import type { PublishingContent, PublishingEmbed } from "@neonflux/contracts/publishing-base"
import { colors, EmbedLimits } from "@neontechspace/fluxerly/core"
import { FluxerMessagePreview, safeHttpsUrl } from "./fluxer-preview"
import { useAnimatedMount } from "./neonflux-art"
import { FormInputError } from "./settings-form"
import { importMessage, validateResponseMessage } from "./message-content"

export { safeHttpsUrl }

function DisclosureCollapse({ open, children }: { open: boolean; children: () => ReactNode }) {
    const presence = useAnimatedMount(open, 240)
    if (!presence.mounted) return null
    return (
        <div
            className="disclosure-collapse"
            data-state={presence.state}
            aria-hidden={presence.isClosing || undefined}
            inert={presence.isClosing ? true : undefined}
            onTransitionEnd={presence.onTransitionEnd}
        >
            <div className="disclosure-collapse-inner">{children()}</div>
        </div>
    )
}

function OptionalDisclosure<T>({
    value,
    render,
}: {
    value: T | undefined
    render: (current: T, closing: boolean) => ReactNode
}) {
    const lastRef = useRef<T | undefined>(value)
    if (value !== undefined) lastRef.current = value
    const presence = useAnimatedMount(value !== undefined, 240)
    const shown = value ?? lastRef.current
    if (!presence.mounted || shown === undefined) return null
    return (
        <div
            className="disclosure-collapse"
            data-state={presence.state}
            aria-hidden={presence.isClosing || undefined}
            inert={presence.isClosing ? true : undefined}
            onTransitionEnd={presence.onTransitionEnd}
        >
            <div className="disclosure-collapse-inner">{render(shown, presence.isClosing)}</div>
        </div>
    )
}

export function MessageBuilder({
    value,
    onChange,
    disabled = false,
    profile = "publishing",
    channelLabel,
    authorName,
    authorBadge,
}: {
    value: string
    onChange: (value: string) => void
    disabled?: boolean
    profile?: "publishing" | "response"
    channelLabel?: string | undefined
    authorName?: string | undefined
    authorBadge?: string | null | undefined
}) {
    const id = useId(),
        [json, setJson] = useState(""),
        [jsonOpen, setJsonOpen] = useState(false),
        [error, setError] = useState("")
    const message = JSON.parse(value) as PublishingContent,
        embed = message.embed
    const change = (next: PublishingContent) => {
        onChange(JSON.stringify(next))
        setError("")
    }
    const patchEmbed = (patch: Partial<PublishingEmbed>) => change({ ...message, embed: { ...embed, ...patch } })
    const remove = (key: keyof PublishingEmbed) => {
        const next = { ...embed }
        delete next[key]
        change({ ...message, embed: next })
    }
    const input = (
        label: string,
        value: string,
        maxLength: number,
        onChange: (value: string) => void,
        multiline = false,
        fieldDisabled = disabled,
    ) => (
        <label>
            {label}
            {multiline ? (
                <textarea
                    rows={3}
                    maxLength={maxLength}
                    value={value}
                    disabled={fieldDisabled}
                    onChange={(event) => onChange(event.target.value)}
                />
            ) : (
                <input
                    maxLength={maxLength}
                    value={value}
                    disabled={fieldDisabled}
                    onChange={(event) => onChange(event.target.value)}
                />
            )}
        </label>
    )
    const defaults: Record<string, unknown> = {
        author: { name: "" },
        footer: { text: "" },
        thumbnail: { url: "" },
        image: { url: "" },
        fields: [],
    }
    return (
        <div className="message-builder">
            <div className="message-builder-layout">
                <div className="message-builder-editor">
                    {input("Message text", message.content, 2000, (content) => change({ ...message, content }), true)}
                    {profile === "response" && (
                        <p className="field-help">
                            Responses use message text or one embed with title, description and color. Leave message
                            text empty when using an embed
                        </p>
                    )}
                    <div className="actions">
                        <button
                            type="button"
                            className="secondary"
                            disabled={disabled}
                            onClick={() => {
                                if (embed) {
                                    const next = { ...message }
                                    delete next.embed
                                    change(next)
                                } else change({ ...message, embed: { color: 0x648ccc } })
                            }}
                        >
                            {embed ? "Remove embed" : "Add embed"}
                        </button>
                        <button
                            type="button"
                            className="secondary"
                            disabled={disabled}
                            aria-expanded={jsonOpen}
                            onClick={() => setJsonOpen(!jsonOpen)}
                        >
                            Import / export JSON
                        </button>
                    </div>
                    <OptionalDisclosure
                        value={embed}
                        render={(shownEmbed, embedClosing) => {
                            const embedDisabled = disabled || embedClosing
                            return (
                                <fieldset className="builder-embed">
                                    <legend>Embed</legend>
                                    {input(
                                        "Embed title",
                                        shownEmbed.title ?? "",
                                        EmbedLimits.title,
                                        (title) => patchEmbed({ title }),
                                        false,
                                        embedDisabled,
                                    )}
                                    {input(
                                        "Embed description",
                                        shownEmbed.description ?? "",
                                        profile === "response" ? 4000 : EmbedLimits.description,
                                        (description) => patchEmbed({ description }),
                                        true,
                                        embedDisabled,
                                    )}
                                    <div className="builder-columns">
                                        {profile === "publishing" &&
                                            input(
                                                "Title URL",
                                                shownEmbed.url ?? "",
                                                EmbedLimits.url,
                                                (url) => {
                                                    if (url) patchEmbed({ url })
                                                    else remove("url")
                                                },
                                                false,
                                                embedDisabled,
                                            )}
                                        <label>
                                            Accent color
                                            <input
                                                type="color"
                                                value={
                                                    shownEmbed.color !== undefined &&
                                                    colors.tryParse(shownEmbed.color).ok
                                                        ? colors.toHex(shownEmbed.color)
                                                        : "#000000"
                                                }
                                                disabled={embedDisabled}
                                                onChange={(event) =>
                                                    patchEmbed({ color: colors.parse(event.target.value) })
                                                }
                                            />
                                        </label>
                                    </div>
                                    {profile === "publishing" &&
                                        input(
                                            "Timestamp (ISO, optional)",
                                            shownEmbed.timestamp ?? "",
                                            128,
                                            (timestamp) => {
                                                if (timestamp) patchEmbed({ timestamp })
                                                else remove("timestamp")
                                            },
                                            false,
                                            embedDisabled,
                                        )}
                                    {profile === "publishing" && (
                                        <>
                                            <OptionalDisclosure
                                                value={shownEmbed.author}
                                                render={(author, partClosing) => {
                                                    const partDisabled = embedDisabled || partClosing
                                                    return (
                                                        <fieldset className="builder-part">
                                                            <legend>Author</legend>
                                                            <button
                                                                className="secondary remove-part"
                                                                type="button"
                                                                disabled={partDisabled}
                                                                onClick={() => remove("author")}
                                                            >
                                                                Remove author
                                                            </button>
                                                            {input(
                                                                "Author name",
                                                                author.name ?? "",
                                                                EmbedLimits.authorName,
                                                                (name) => patchEmbed({ author: { ...author, name } }),
                                                                false,
                                                                partDisabled,
                                                            )}
                                                            {input(
                                                                "Author URL",
                                                                author.url ?? "",
                                                                EmbedLimits.url,
                                                                (url) => {
                                                                    const next = { ...author }
                                                                    if (url) next.url = url
                                                                    else delete next.url
                                                                    patchEmbed({ author: next })
                                                                },
                                                                false,
                                                                partDisabled,
                                                            )}
                                                            {input(
                                                                "Author icon URL",
                                                                author.iconUrl ?? "",
                                                                EmbedLimits.url,
                                                                (iconUrl) => {
                                                                    const next = { ...author }
                                                                    if (iconUrl) next.iconUrl = iconUrl
                                                                    else delete next.iconUrl
                                                                    patchEmbed({ author: next })
                                                                },
                                                                false,
                                                                partDisabled,
                                                            )}
                                                        </fieldset>
                                                    )
                                                }}
                                            />
                                            <OptionalDisclosure
                                                value={shownEmbed.footer}
                                                render={(footer, partClosing) => {
                                                    const partDisabled = embedDisabled || partClosing
                                                    return (
                                                        <fieldset className="builder-part">
                                                            <legend>Footer</legend>
                                                            <button
                                                                className="secondary remove-part"
                                                                type="button"
                                                                disabled={partDisabled}
                                                                onClick={() => remove("footer")}
                                                            >
                                                                Remove footer
                                                            </button>
                                                            {input(
                                                                "Footer text",
                                                                footer.text ?? "",
                                                                EmbedLimits.footerText,
                                                                (text) => patchEmbed({ footer: { ...footer, text } }),
                                                                false,
                                                                partDisabled,
                                                            )}
                                                            {input(
                                                                "Footer icon URL",
                                                                footer.iconUrl ?? "",
                                                                EmbedLimits.url,
                                                                (iconUrl) => {
                                                                    const next = { ...footer }
                                                                    if (iconUrl) next.iconUrl = iconUrl
                                                                    else delete next.iconUrl
                                                                    patchEmbed({ footer: next })
                                                                },
                                                                false,
                                                                partDisabled,
                                                            )}
                                                        </fieldset>
                                                    )
                                                }}
                                            />
                                            {(["thumbnail", "image"] as const).map((key) => {
                                                const title = key === "thumbnail" ? "Thumbnail" : "Image"
                                                return (
                                                    <OptionalDisclosure
                                                        key={key}
                                                        value={shownEmbed[key]}
                                                        render={(media, partClosing) => {
                                                            const partDisabled = embedDisabled || partClosing
                                                            return (
                                                                <fieldset className="builder-part">
                                                                    <legend>{title}</legend>
                                                                    <button
                                                                        className="secondary remove-part"
                                                                        type="button"
                                                                        disabled={partDisabled}
                                                                        onClick={() => remove(key)}
                                                                    >
                                                                        Remove {title.toLowerCase()}
                                                                    </button>
                                                                    {input(
                                                                        `${title} URL`,
                                                                        media.url ?? "",
                                                                        EmbedLimits.url,
                                                                        (url) =>
                                                                            patchEmbed({ [key]: { ...media, url } }),
                                                                        false,
                                                                        partDisabled,
                                                                    )}
                                                                    {input(
                                                                        `${title} description`,
                                                                        media.description ?? "",
                                                                        EmbedLimits.mediaDescription,
                                                                        (description) => {
                                                                            const next = { ...media }
                                                                            if (description)
                                                                                next.description = description
                                                                            else delete next.description
                                                                            patchEmbed({ [key]: next })
                                                                        },
                                                                        false,
                                                                        partDisabled,
                                                                    )}
                                                                </fieldset>
                                                            )
                                                        }}
                                                    />
                                                )
                                            })}
                                            <OptionalDisclosure
                                                value={shownEmbed.fields?.length ? shownEmbed.fields : undefined}
                                                render={(fields, partClosing) => {
                                                    const partDisabled = embedDisabled || partClosing
                                                    return (
                                                        <>
                                                            {fields.map((field, index) => (
                                                                <fieldset className="builder-part" key={index}>
                                                                    <legend>Field {index + 1}</legend>
                                                                    {input(
                                                                        `Field ${index + 1} name`,
                                                                        field.name,
                                                                        EmbedLimits.fieldName,
                                                                        (name) =>
                                                                            patchEmbed({
                                                                                fields: fields.map((row, i) =>
                                                                                    i === index
                                                                                        ? { ...row, name }
                                                                                        : row,
                                                                                ),
                                                                            }),
                                                                        false,
                                                                        partDisabled,
                                                                    )}
                                                                    {input(
                                                                        `Field ${index + 1} value`,
                                                                        field.value,
                                                                        EmbedLimits.fieldValue,
                                                                        (fieldValue) =>
                                                                            patchEmbed({
                                                                                fields: fields.map((row, i) =>
                                                                                    i === index
                                                                                        ? { ...row, value: fieldValue }
                                                                                        : row,
                                                                                ),
                                                                            }),
                                                                        true,
                                                                        partDisabled,
                                                                    )}
                                                                    <label>
                                                                        <input
                                                                            type="checkbox"
                                                                            disabled={partDisabled}
                                                                            checked={field.inline ?? false}
                                                                            onChange={(event) =>
                                                                                patchEmbed({
                                                                                    fields: fields.map((row, i) =>
                                                                                        i === index
                                                                                            ? {
                                                                                                  ...row,
                                                                                                  inline: event.target
                                                                                                      .checked,
                                                                                              }
                                                                                            : row,
                                                                                    ),
                                                                                })
                                                                            }
                                                                        />
                                                                        Inline field {index + 1}
                                                                    </label>
                                                                    <button
                                                                        type="button"
                                                                        className="secondary"
                                                                        disabled={partDisabled}
                                                                        onClick={() =>
                                                                            patchEmbed({
                                                                                fields: fields.filter(
                                                                                    (_, i) => i !== index,
                                                                                ),
                                                                            })
                                                                        }
                                                                    >
                                                                        Remove field {index + 1}
                                                                    </button>
                                                                </fieldset>
                                                            ))}
                                                        </>
                                                    )
                                                }}
                                            />
                                            <div className="actions">
                                                {(["author", "footer", "thumbnail", "image"] as const)
                                                    .filter((key) => !shownEmbed[key])
                                                    .map((key) => (
                                                        <button
                                                            key={key}
                                                            type="button"
                                                            className="secondary"
                                                            disabled={embedDisabled}
                                                            onClick={() => patchEmbed({ [key]: defaults[key] })}
                                                        >
                                                            Add {key}
                                                        </button>
                                                    ))}
                                                <button
                                                    type="button"
                                                    className="secondary"
                                                    disabled={
                                                        embedDisabled ||
                                                        (shownEmbed.fields?.length ?? 0) >= EmbedLimits.fields
                                                    }
                                                    onClick={() =>
                                                        patchEmbed({
                                                            fields: [
                                                                ...(shownEmbed.fields ?? []),
                                                                { name: "", value: "", inline: false },
                                                            ],
                                                        })
                                                    }
                                                >
                                                    Add field
                                                </button>
                                            </div>
                                        </>
                                    )}
                                </fieldset>
                            )
                        }}
                    />
                    <DisclosureCollapse open={jsonOpen}>
                        {() => (
                            <div className="json-editor">
                                <label htmlFor={`${id}-json`}>Message JSON</label>
                                <textarea
                                    id={`${id}-json`}
                                    rows={8}
                                    value={json}
                                    disabled={disabled}
                                    onChange={(event) => setJson(event.target.value)}
                                    placeholder={
                                        profile === "response"
                                            ? '{"content":"Hello"}'
                                            : '{"content":"Hello","embed":{"title":"Welcome"}}'
                                    }
                                />
                                <div className="actions">
                                    <button
                                        type="button"
                                        className="secondary"
                                        disabled={disabled}
                                        onClick={() => {
                                            try {
                                                const next = importMessage(json)
                                                change(
                                                    profile === "response"
                                                        ? validateResponseMessage(next, false)
                                                        : next,
                                                )
                                                setError("")
                                            } catch (error) {
                                                setError(
                                                    error instanceof FormInputError
                                                        ? error.message
                                                        : "Unable to import JSON",
                                                )
                                            }
                                        }}
                                    >
                                        Import JSON
                                    </button>
                                    <button
                                        type="button"
                                        className="secondary"
                                        disabled={disabled}
                                        onClick={() => setJson(JSON.stringify(message, null, 2))}
                                    >
                                        Export JSON
                                    </button>
                                </div>
                            </div>
                        )}
                    </DisclosureCollapse>
                    {error && (
                        <p className="notice error" role="alert">
                            {error}
                        </p>
                    )}
                </div>
                <div className="message-builder-preview">
                    <MessagePreview
                        message={message}
                        profile={profile}
                        channelLabel={channelLabel}
                        authorName={authorName}
                        authorBadge={authorBadge}
                    />
                </div>
            </div>
        </div>
    )
}

export function MessagePreview({
    message,
    profile = "publishing",
    heading = "Live preview",
    channelLabel,
    authorName,
    authorBadge,
    timestampLabel,
    showDisclaimer,
    emptyText,
    warning,
    className,
}: {
    message: PublishingContent
    profile?: "publishing" | "response" | undefined
    heading?: string | undefined
    channelLabel?: string | undefined
    authorName?: string | undefined
    authorBadge?: string | null | undefined
    timestampLabel?: string | undefined
    showDisclaimer?: boolean | undefined
    emptyText?: string | undefined
    warning?: string | undefined
    className?: string | undefined
}): JSX.Element {
    return (
        <FluxerMessagePreview
            message={message}
            profile={profile}
            heading={heading}
            channelLabel={channelLabel}
            authorName={authorName}
            authorBadge={authorBadge}
            timestampLabel={timestampLabel}
            showDisclaimer={showDisclaimer}
            emptyText={emptyText}
            warning={warning}
            className={className}
        />
    )
}
