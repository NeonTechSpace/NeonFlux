import { useId, useRef, useState } from "react"
import type { ReactNode } from "react"
import type { PublishingContent, PublishingEmbed } from "@neonflux/contracts/publishing-base"
import { useAnimatedMount } from "./neonflux-art"
import { FormInputError } from "./settings-form"
import { importMessage, validateMessage, validateResponseMessage } from "./message-content"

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
}: {
    value: string
    onChange: (value: string) => void
    disabled?: boolean
    profile?: "publishing" | "response"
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
            {input("Message text", message.content, 2000, (content) => change({ ...message, content }), true)}
            {profile === "response" && (
                <p className="field-help">
                    Responses use message text or one embed with title, description and color. Leave message text empty
                    when using an embed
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
                                256,
                                (title) => patchEmbed({ title }),
                                false,
                                embedDisabled,
                            )}
                            {input(
                                "Embed description",
                                shownEmbed.description ?? "",
                                profile === "response" ? 4000 : 4096,
                                (description) => patchEmbed({ description }),
                                true,
                                embedDisabled,
                            )}
                            <div className="builder-columns">
                                {profile === "publishing" &&
                                    input(
                                        "Title URL",
                                        shownEmbed.url ?? "",
                                        2048,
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
                                        value={`#${(shownEmbed.color ?? 0).toString(16).padStart(6, "0")}`}
                                        disabled={embedDisabled}
                                        onChange={(event) =>
                                            patchEmbed({ color: parseInt(event.target.value.slice(1), 16) })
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
                                                        256,
                                                        (name) => patchEmbed({ author: { ...author, name } }),
                                                        false,
                                                        partDisabled,
                                                    )}
                                                    {input(
                                                        "Author URL",
                                                        author.url ?? "",
                                                        2048,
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
                                                        2048,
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
                                                        2048,
                                                        (text) => patchEmbed({ footer: { ...footer, text } }),
                                                        false,
                                                        partDisabled,
                                                    )}
                                                    {input(
                                                        "Footer icon URL",
                                                        footer.iconUrl ?? "",
                                                        2048,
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
                                                                2048,
                                                                (url) => patchEmbed({ [key]: { ...media, url } }),
                                                                false,
                                                                partDisabled,
                                                            )}
                                                            {input(
                                                                `${title} description`,
                                                                media.description ?? "",
                                                                4096,
                                                                (description) => {
                                                                    const next = { ...media }
                                                                    if (description) next.description = description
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
                                                                256,
                                                                (name) =>
                                                                    patchEmbed({
                                                                        fields: fields.map((row, i) =>
                                                                            i === index ? { ...row, name } : row,
                                                                        ),
                                                                    }),
                                                                false,
                                                                partDisabled,
                                                            )}
                                                            {input(
                                                                `Field ${index + 1} value`,
                                                                field.value,
                                                                1024,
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
                                                                                          inline: event.target.checked,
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
                                                                        fields: fields.filter((_, i) => i !== index),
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
                                            disabled={embedDisabled || (shownEmbed.fields?.length ?? 0) >= 25}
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
                                        change(profile === "response" ? validateResponseMessage(next, false) : next)
                                        setError("")
                                    } catch (error) {
                                        setError(
                                            error instanceof FormInputError ? error.message : "Unable to import JSON",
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
            <MessagePreview message={message} profile={profile} />
        </div>
    )
}

/** Accepts only clean HTTPS image URLs without embedded credentials for untrusted embed previews */
export function safeHttpsUrl(raw: string | undefined): string | undefined {
    if (!raw) return undefined
    try {
        const parsed = new URL(raw)
        if (parsed.protocol !== "https:" || parsed.username || parsed.password) return undefined
        return parsed.href
    } catch {
        return undefined
    }
}

export function MessagePreview({
    message,
    profile = "publishing",
    heading = "Live preview",
}: {
    message: PublishingContent
    profile?: "publishing" | "response"
    heading?: string
}) {
    const embed = message.embed
    const thumbnailUrl = safeHttpsUrl(embed?.thumbnail?.url)
    const imageUrl = safeHttpsUrl(embed?.image?.url)
    const authorIconUrl = safeHttpsUrl(embed?.author?.iconUrl)
    const footerIconUrl = safeHttpsUrl(embed?.footer?.iconUrl)
    let warning = ""
    try {
        if (profile === "response") validateResponseMessage(message)
        else validateMessage(message, false)
    } catch (error) {
        warning = error instanceof Error ? error.message : "Invalid message"
    }
    return (
        <section className="message-preview" aria-label="Message preview">
            <h3>{heading}</h3>
            <p className="field-help">Approximate preview. Appearance in Fluxer may vary</p>
            {message.content && <div className="preview-text">{message.content}</div>}
            {embed && (
                <div
                    className="preview-embed"
                    style={{ borderLeftColor: `#${(embed.color ?? 0).toString(16).padStart(6, "0")}` }}
                >
                    {thumbnailUrl && (
                        <img
                            className="preview-thumbnail"
                            src={thumbnailUrl}
                            alt={embed.thumbnail?.description ?? "Embed thumbnail"}
                            referrerPolicy="no-referrer"
                        />
                    )}
                    {embed.author && (
                        <p className="preview-author">
                            {authorIconUrl && (
                                <img
                                    className="preview-author-icon"
                                    src={authorIconUrl}
                                    alt=""
                                    referrerPolicy="no-referrer"
                                />
                            )}
                            <span>{embed.author.name}</span>
                        </p>
                    )}
                    {embed.title && <h3>{embed.title}</h3>}
                    {embed.description && <div className="preview-text">{embed.description}</div>}
                    <div className="preview-fields">
                        {embed.fields?.map((field, index) => (
                            <div className={field.inline ? "preview-field inline" : "preview-field"} key={index}>
                                <strong>{field.name || "Field name"}</strong>
                                <div className="preview-text">{field.value}</div>
                            </div>
                        ))}
                    </div>
                    {imageUrl && (
                        <img
                            className="preview-image"
                            src={imageUrl}
                            alt={embed.image?.description ?? "Embed image"}
                            referrerPolicy="no-referrer"
                        />
                    )}
                    {embed.footer && (
                        <p className="preview-footer muted">
                            {footerIconUrl && (
                                <img
                                    className="preview-footer-icon"
                                    src={footerIconUrl}
                                    alt=""
                                    referrerPolicy="no-referrer"
                                />
                            )}
                            <span>{embed.footer.text}</span>
                        </p>
                    )}
                    {embed.timestamp && <small className="muted">{embed.timestamp}</small>}
                </div>
            )}
            {!message.content && !embed && <p className="muted">Add text or an embed to see your message</p>}
            {warning && (
                <p className="error-text" role="status">
                    {warning}
                </p>
            )}
        </section>
    )
}
