import { createContext, useContext, useEffect, useId, useRef, useState } from "react"
import type { JSX, KeyboardEvent, ReactNode } from "react"
import type { PublishingContent, PublishingEmbed } from "@neonflux/contracts/publishing-base"
import { colors, EmbedLimits } from "@neontechspace/fluxerly/core"
import { FluxerMessagePreview, safeHttpsUrl } from "./fluxer-preview"
import type { FluxerMessagePreviewProps } from "./fluxer-preview"
import type { MentionNames } from "./mentions"
import { FormInputError } from "./settings-form"
import { importMessage, responsePlaceholders, validateResponseMessage } from "./message-content"
import type { MessagePlaceholder } from "./message-content"

export { safeHttpsUrl }

const DEFAULT_COLOR = 0x648ccc
const swatches: ReadonlyArray<readonly [string, number]> = [
    ["Blue", DEFAULT_COLOR],
    ["Cyan", 0x4fd6ff],
    ["Green", 0x47e3a5],
    ["Gold", 0xf5b962],
    ["Pink", 0xff6e96],
    ["Violet", 0xbe94ff],
]

interface TextTarget {
    element: HTMLInputElement | HTMLTextAreaElement
    max: number
    /** Whether Fluxer formats the text, as it does in the message and an embed's text but not in its title */
    rich: boolean
    change: (value: string) => void
}
/** Hears which text box was used last, so formatting and names go where the caret is */
const TargetContext = createContext<(target: TextTarget) => void>(() => {})
const wraps: Record<string, string> = { b: "**", i: "*", u: "__" }

function TextBox({
    label,
    value,
    max,
    onChange,
    onWrap,
    placeholder,
    className,
    part,
    disabled,
    rich = false,
    rows,
}: {
    label: string
    value: string
    max: number
    onChange: (value: string) => void
    onWrap?: ((mark: string) => void) | undefined
    placeholder?: string | undefined
    className?: string | undefined
    /** The part of the message it writes, which a click on that part of the preview opens */
    part?: string | undefined
    disabled?: boolean | undefined
    rich?: boolean | undefined
    rows?: number | undefined
}) {
    const report = useContext(TargetContext)
    const latest = useRef(onChange)
    latest.current = onChange
    const props = {
        "aria-label": label,
        "data-edit": part,
        className,
        value,
        disabled,
        placeholder,
        maxLength: max,
        onFocus: (event: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) =>
            report({ element: event.currentTarget, max, rich, change: (next) => latest.current(next) }),
        onChange: (event: { target: { value: string } }) => onChange(event.target.value),
        onKeyDown: (event: KeyboardEvent) => {
            const mark = (event.ctrlKey || event.metaKey) && !event.altKey && wraps[event.key.toLowerCase()]
            if (!mark || !rich || !onWrap) return
            event.preventDefault()
            onWrap(mark)
        },
    }
    const left = max - value.length
    return (
        <>
            {rows ? <textarea rows={rows} {...props} /> : <input {...props} />}
            {left <= max / 10 && (
                <span className={left < 0 ? "field-help error-text" : "field-help"} role="status">
                    {left < 0
                        ? `${-left} characters too many`
                        : left === 0
                          ? `All ${max} characters used`
                          : `${left} characters left`}
                </span>
            )}
        </>
    )
}

/** A chip that adds a part of the embed */
function Add({ part, name, disabled, onAdd }: { part: string; name: string; disabled: boolean; onAdd: () => void }) {
    return (
        <button
            type="button"
            className="part-add"
            data-add={part}
            aria-label={`Add ${name.toLowerCase()}`}
            disabled={disabled}
            onClick={onAdd}
        >
            {name}
        </button>
    )
}
function Remove({ name, disabled, onRemove }: { name: string; disabled: boolean; onRemove: () => void }) {
    return (
        <button
            type="button"
            className="part-remove"
            aria-label={`Remove ${name}`}
            title={`Remove ${name}`}
            disabled={disabled}
            onClick={onRemove}
        >
            ×
        </button>
    )
}

const tools: ReadonlyArray<{ name: string; before: string; after: string; icon: ReactNode }> = [
    { name: "Bold", before: "**", after: "**", icon: <b>B</b> },
    { name: "Italic", before: "*", after: "*", icon: <i>I</i> },
    { name: "Underline", before: "__", after: "__", icon: <u>U</u> },
    { name: "Strikethrough", before: "~~", after: "~~", icon: <s>S</s> },
    {
        name: "Link",
        before: "[",
        after: "](https://)",
        icon: (
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3A4.5 4.5 0 0 0 13 4.6l-1.2 1.2M14 10a4.5 4.5 0 0 0-6.4 0l-3 3A4.5 4.5 0 0 0 11 19.4l1.2-1.2" />
            </svg>
        ),
    },
    {
        name: "Code",
        before: "`",
        after: "`",
        icon: (
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="m8.5 7-5 5 5 5M15.5 7l5 5-5 5" />
            </svg>
        ),
    },
    {
        name: "Hidden until clicked",
        before: "||",
        after: "||",
        icon: (
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 4l16 16M9.9 5.2A9.8 9.8 0 0 1 12 5c5.5 0 9 7 9 7a16 16 0 0 1-2.7 3.5M6.3 7.3A16 16 0 0 0 3 12s3.5 7 9 7a9 9 0 0 0 4-.9" />
            </svg>
        ),
    },
]

const pad = (value: number) => String(value).padStart(2, "0")
/** A stored moment as the date and time field shows it, in the viewer's own time zone */
function localMinute(iso: string | undefined) {
    const at = new Date(iso ?? "")
    return Number.isNaN(at.getTime())
        ? ""
        : `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`
}

/**
 * Writes a message the way it is written in Fluxer: The text and an embed on the left, the finished message on the right. An embed starts
 * with a title and a text and grows by the parts that are clicked. value and onChange carry the message as JSON
 */
export function MessageBuilder({
    value,
    onChange,
    disabled = false,
    profile = "publishing",
    channelLabel,
    authorName,
    authorBadge,
    placeholders = profile === "response" ? responsePlaceholders : undefined,
    names,
    preview,
    label = "Message text",
    maxLength = 2000,
    lead,
}: {
    value: string
    onChange: (value: string) => void
    disabled?: boolean
    /** A response is either text or an embed with a title, a text and a color. Plain text has no embed at all */
    profile?: "publishing" | "response" | "text"
    channelLabel?: string | undefined
    authorName?: string | undefined
    authorBadge?: string | null | undefined
    /** Names NeonFlux fills in when it sends the message. Each is a chip that writes it at the caret, and the preview shows its sample */
    placeholders?: readonly MessagePlaceholder[] | undefined
    /** The server's channels and roles, so the preview names the ones the message mentions */
    names?: MentionNames | undefined
    /** More of the conversation around the message, such as what a member wrote before it */
    preview?:
        | Partial<
              Pick<
                  FluxerMessagePreviewProps,
                  "channelPrefix" | "composer" | "emptyText" | "prompt" | "reactions" | "timestampLabel"
              >
          >
        | undefined
    /** Names the text, for a page that writes several */
    label?: string | undefined
    maxLength?: number | undefined
    /** A line NeonFlux puts above the text when it posts it */
    lead?: string | undefined
}) {
    const id = useId(),
        // What someone wrote into the JSON box. Until then it follows the message
        [json, setJson] = useState<string>(),
        [copied, setCopied] = useState(false),
        [jsonOpen, setJsonOpen] = useState(false),
        [error, setError] = useState(""),
        [colorsOpen, setColorsOpen] = useState(false),
        // Parts opened but still empty. The message holds a part only once something is written in it
        [opened, setOpened] = useState<ReadonlySet<string>>(new Set()),
        [rich, setRich] = useState(true),
        // Names that only some messages use wait behind a button until the text holds one
        [namesOpen, setNamesOpen] = useState(() => /\{[a-z.]+\}/.test(value))
    const root = useRef<HTMLDivElement>(null),
        target = useRef<TextTarget | undefined>(undefined),
        caret = useRef<{ element: TextTarget["element"]; start: number; end: number } | undefined>(undefined),
        focusNext = useRef<string | undefined>(undefined),
        lastEmbed = useRef<PublishingEmbed | undefined>(undefined)
    const message = JSON.parse(value) as PublishingContent,
        embed = message.embed,
        response = profile === "response",
        plain = profile === "text"
    useEffect(() => {
        if (caret.current) {
            const { element, start, end } = caret.current
            caret.current = undefined
            element.focus({ preventScroll: true })
            element.setSelectionRange(start, end)
        }
        if (focusNext.current) {
            root.current?.querySelector<HTMLElement>(focusNext.current)?.focus({ preventScroll: true })
            focusNext.current = undefined
        }
    })
    const jsonText = json ?? JSON.stringify(message, null, 2)
    useEffect(() => {
        if (!copied) return
        const timer = setTimeout(() => setCopied(false), 2000)
        return () => clearTimeout(timer)
    }, [copied])
    const change = (next: PublishingContent) => {
        onChange(JSON.stringify(next))
        setError("")
    }
    const patchEmbed = (patch: Partial<Record<keyof PublishingEmbed, unknown>>) => {
        const next: Record<string, unknown> = { ...embed, ...patch }
        for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key]
        change({ ...message, embed: next as PublishingEmbed })
    }
    // A part with nothing written in it is left out, so an opened but unused part never stops the message from being saved
    const patchPart = (key: "author" | "footer" | "image" | "thumbnail", patch: Record<string, string>) => {
        const next = Object.fromEntries(Object.entries({ ...embed?.[key], ...patch }).filter(([, text]) => text))
        const named = key === "author" ? { name: "" } : key === "footer" ? { text: "" } : { url: "" }
        patchEmbed({ [key]: Object.keys(next).length ? { ...named, ...next } : undefined })
    }
    const isOpen = (part: string, held: unknown) => opened.has(part) || held !== undefined
    const open = (part: string) => {
        setOpened(new Set([...opened, part]))
        focusNext.current = `[data-edit="${part}"]`
    }
    const close = (part: string, patch: () => void) => {
        setOpened(new Set([...opened].filter((name) => name !== part && !name.startsWith(`${part}.`))))
        focusNext.current = `[data-add="${part}"]`
        patch()
    }
    /** Puts marks around the selection, or takes them away when they are already there, and writes a name at the caret */
    const write = (before: string, after = "") => {
        const first = root.current?.querySelector<HTMLTextAreaElement>("textarea[data-main]")
        const at = target.current?.element.isConnected ? target.current : undefined
        const element = at?.element ?? first
        if (!element || disabled) return
        const text = element.value,
            start = at ? (element.selectionStart ?? text.length) : text.length,
            end = at ? (element.selectionEnd ?? start) : text.length
        // One star is italic, two are bold and three are both, so the stars around the selection tell which of them is there
        const stars = Math.min(/\**$/.exec(text.slice(0, start))![0].length, /^\**/.exec(text.slice(end))![0].length)
        const wrapped =
            before === "*"
                ? stars % 2 === 1
                : after && text.slice(0, start).endsWith(before) && text.slice(end).startsWith(after)
        const next = wrapped
            ? text.slice(0, start - before.length) + text.slice(start, end) + text.slice(end + after.length)
            : text.slice(0, start) + before + text.slice(start, end) + after + text.slice(end)
        if (next.length > (at?.max ?? element.maxLength)) return
        const shift = wrapped ? -before.length : before.length
        caret.current = { element, start: start + shift, end: end + shift }
        if (at) at.change(next)
        else if (element.dataset.edit === "content") change({ ...message, content: next })
        else patchEmbed({ description: next })
    }
    const wrap = (mark: string) => write(mark, mark)
    const box = { disabled, onWrap: wrap }
    const addEmbed = () => {
        setOpened(new Set())
        focusNext.current = '[data-edit="title"]'
        change({ ...message, embed: { color: DEFAULT_COLOR } })
    }
    const removeEmbed = () => {
        setOpened(new Set())
        setColorsOpen(false)
        focusNext.current = '[data-add="embed"]'
        const { embed: _embed, ...rest } = message
        change(rest)
    }
    // A response is text or an embed, so switching carries what was written along
    const asEmbed = () => {
        if (embed) return
        focusNext.current = '[data-edit="description"]'
        change({
            content: "",
            embed: {
                color: DEFAULT_COLOR,
                ...lastEmbed.current,
                ...(message.content ? { description: message.content } : {}),
            },
        })
    }
    const asText = () => {
        if (!embed) return
        lastEmbed.current = embed
        focusNext.current = '[data-edit="content"]'
        change({ content: message.content || (embed.description ?? "") })
    }
    const url = (part: string, label: string, held: string | undefined, save: (next: string) => void) =>
        isOpen(part, held || undefined) && (
            <input
                type="url"
                inputMode="url"
                className="embed-link"
                aria-label={label}
                data-edit={part}
                placeholder={`${label}, https://…`}
                maxLength={EmbedLimits.url}
                value={held ?? ""}
                disabled={disabled}
                onChange={(event) => save(event.target.value)}
            />
        )
    const more = (part: string, name: string, held: string | undefined) =>
        !isOpen(part, held || undefined) && <Add part={part} name={name} disabled={disabled} onAdd={() => open(part)} />
    const accent = embed?.color !== undefined && colors.tryParse(embed.color).ok ? colors.toHex(embed.color) : undefined
    const fields = embed?.fields ?? [],
        changeField = (index: number, patch: Partial<(typeof fields)[number]>) =>
            patchEmbed({ fields: fields.map((row, at) => (at === index ? { ...row, ...patch } : row)) })
    const groups = [...new Set(placeholders?.map((item) => item.group ?? ""))],
        grouped = groups.some(Boolean)
    // A response stored with both keeps its text in reach, since it cannot be saved until one of them goes
    const showText = !response || !embed || Boolean(message.content)
    return (
        <TargetContext.Provider
            value={(next) => {
                target.current = next
                setRich(next.rich)
            }}
        >
            <div className="message-builder" ref={root}>
                <div className="message-builder-layout">
                    <div className="message-builder-editor">
                        {response && (
                            <div className="writer-kinds" role="group" aria-label="Kind of answer">
                                <button type="button" aria-pressed={!embed} disabled={disabled} onClick={asText}>
                                    Text
                                </button>
                                <button
                                    type="button"
                                    aria-pressed={Boolean(embed)}
                                    disabled={disabled}
                                    onClick={asEmbed}
                                >
                                    Embed
                                </button>
                            </div>
                        )}
                        <div className="writer">
                            <div className="writer-tools">
                                <div className="writer-format" role="group" aria-label="Formatting">
                                    {tools.map((tool) => (
                                        <button
                                            key={tool.name}
                                            type="button"
                                            className="writer-tool"
                                            aria-label={tool.name}
                                            title={tool.name}
                                            disabled={disabled || !rich}
                                            onMouseDown={(event) => event.preventDefault()}
                                            onClick={() => write(tool.before, tool.after)}
                                        >
                                            {tool.icon}
                                        </button>
                                    ))}
                                </div>
                                {grouped && (
                                    <button
                                        type="button"
                                        className="writer-name"
                                        aria-expanded={namesOpen}
                                        disabled={disabled}
                                        onClick={() => setNamesOpen(!namesOpen)}
                                    >
                                        Insert a name
                                    </button>
                                )}
                                {(namesOpen || !grouped ? groups : []).map((group) => (
                                    <div
                                        key={group}
                                        className="writer-names"
                                        role="group"
                                        aria-label={group || "Insert a name"}
                                    >
                                        {group && <span>{group}</span>}
                                        {placeholders!
                                            .filter((item) => (item.group ?? "") === group)
                                            .map((item) => (
                                                <button
                                                    key={item.token}
                                                    type="button"
                                                    className="writer-name"
                                                    title={`{${item.token}}`}
                                                    disabled={disabled}
                                                    onMouseDown={(event) => event.preventDefault()}
                                                    onClick={() => write(`{${item.token}}`)}
                                                >
                                                    {item.label}
                                                </button>
                                            ))}
                                    </div>
                                ))}
                            </div>
                            {showText && (
                                <TextBox
                                    {...box}
                                    label={label}
                                    part="content"
                                    value={message.content}
                                    max={maxLength}
                                    onChange={(content) => change({ ...message, content })}
                                    placeholder="Write a message"
                                    className="writer-text"
                                    rich
                                    rows={embed ? 2 : plain ? 3 : 5}
                                />
                            )}
                            {embed ? (
                                <fieldset
                                    className="embed-editor"
                                    style={accent ? { borderLeftColor: accent } : undefined}
                                >
                                    <legend className="visually-hidden">Embed</legend>
                                    <div className="embed-head">
                                        <button
                                            type="button"
                                            className="embed-color"
                                            aria-expanded={colorsOpen}
                                            disabled={disabled}
                                            onClick={() => setColorsOpen(!colorsOpen)}
                                        >
                                            <span style={{ background: accent ?? "#677096" }} aria-hidden="true" />
                                            Color
                                        </button>
                                        {!response && (
                                            <Remove name="embed" disabled={disabled} onRemove={removeEmbed} />
                                        )}
                                    </div>
                                    {colorsOpen && (
                                        <div className="embed-swatches" role="group" aria-label="Embed color">
                                            {swatches.map(([name, color]) => (
                                                <button
                                                    key={name}
                                                    type="button"
                                                    aria-label={name}
                                                    title={name}
                                                    aria-pressed={embed.color === color}
                                                    disabled={disabled}
                                                    style={{ background: colors.toHex(color) }}
                                                    onClick={() => patchEmbed({ color })}
                                                />
                                            ))}
                                            <label title="Any color">
                                                <span className="visually-hidden">Accent color</span>
                                                <input
                                                    type="color"
                                                    value={accent ?? "#000000"}
                                                    disabled={disabled}
                                                    onChange={(event) =>
                                                        patchEmbed({ color: colors.parse(event.target.value) })
                                                    }
                                                />
                                            </label>
                                        </div>
                                    )}
                                    {!response && isOpen("author", embed.author) && (
                                        <div className="embed-part">
                                            <TextBox
                                                {...box}
                                                label="Author name"
                                                part="author"
                                                value={embed.author?.name ?? ""}
                                                max={EmbedLimits.authorName}
                                                onChange={(name) => patchPart("author", { name })}
                                                placeholder="Author"
                                                className="embed-small"
                                            />
                                            <Remove
                                                name="author"
                                                disabled={disabled}
                                                onRemove={() =>
                                                    close("author", () => patchEmbed({ author: undefined }))
                                                }
                                            />
                                            <div className="embed-extra">
                                                {more("author.url", "Author link", embed.author?.url)}
                                                {more("author.iconUrl", "Author icon", embed.author?.iconUrl)}
                                                {url("author.url", "Author link", embed.author?.url, (next) =>
                                                    patchPart("author", { url: next }),
                                                )}
                                                {url("author.iconUrl", "Author icon", embed.author?.iconUrl, (next) =>
                                                    patchPart("author", { iconUrl: next }),
                                                )}
                                            </div>
                                        </div>
                                    )}
                                    <TextBox
                                        {...box}
                                        label="Embed title"
                                        part="title"
                                        value={embed.title ?? ""}
                                        max={EmbedLimits.title}
                                        onChange={(title) => patchEmbed({ title: title || undefined })}
                                        placeholder="Title"
                                        className="embed-title"
                                    />
                                    {!response &&
                                        url("url", "Title link", embed.url, (next) =>
                                            patchEmbed({ url: next || undefined }),
                                        )}
                                    <TextBox
                                        {...box}
                                        label="Embed description"
                                        part="description"
                                        value={embed.description ?? ""}
                                        max={response ? 4000 : EmbedLimits.description}
                                        onChange={(description) =>
                                            patchEmbed({ description: description || undefined })
                                        }
                                        placeholder="Text"
                                        className="embed-text"
                                        rich
                                        rows={2}
                                    />
                                    {!response && (
                                        <>
                                            {fields.length > 0 && (
                                                <div className="embed-fields">
                                                    {fields.map((field, index) => (
                                                        <div
                                                            className="embed-field"
                                                            key={index}
                                                            role="group"
                                                            aria-label={`Field ${index + 1}`}
                                                            data-inline={field.inline ? "true" : undefined}
                                                        >
                                                            <TextBox
                                                                {...box}
                                                                label={`Field ${index + 1} name`}
                                                                part={`field-${index}`}
                                                                value={field.name}
                                                                max={EmbedLimits.fieldName}
                                                                onChange={(name) => changeField(index, { name })}
                                                                placeholder="Field name"
                                                                className="embed-small"
                                                            />
                                                            <Remove
                                                                name={`field ${index + 1}`}
                                                                disabled={disabled}
                                                                onRemove={() => {
                                                                    const rest = fields.filter((_, at) => at !== index)
                                                                    focusNext.current = '[data-add="field"]'
                                                                    patchEmbed({
                                                                        fields: rest.length ? rest : undefined,
                                                                    })
                                                                }}
                                                            />
                                                            <TextBox
                                                                {...box}
                                                                label={`Field ${index + 1} value`}
                                                                value={field.value}
                                                                max={EmbedLimits.fieldValue}
                                                                onChange={(next) => changeField(index, { value: next })}
                                                                placeholder="Text"
                                                                className="embed-text"
                                                                rich
                                                                rows={1}
                                                            />
                                                            <button
                                                                type="button"
                                                                className="embed-beside"
                                                                aria-label={`Field ${index + 1} side by side`}
                                                                aria-pressed={field.inline ?? false}
                                                                disabled={disabled}
                                                                onClick={() =>
                                                                    changeField(index, { inline: !field.inline })
                                                                }
                                                            >
                                                                Side by side
                                                            </button>
                                                        </div>
                                                    ))}
                                                </div>
                                            )}
                                            {(["image", "thumbnail"] as const).map((key) => {
                                                const name = key === "image" ? "Picture" : "Small picture",
                                                    media = embed[key]
                                                return (
                                                    isOpen(key, media) && (
                                                        <div className="embed-part" key={key}>
                                                            <input
                                                                type="url"
                                                                inputMode="url"
                                                                className="embed-link"
                                                                aria-label={`${name} link`}
                                                                data-edit={key}
                                                                placeholder={`${name} link, https://…`}
                                                                maxLength={EmbedLimits.url}
                                                                value={media?.url ?? ""}
                                                                disabled={disabled}
                                                                onChange={(event) =>
                                                                    patchPart(key, { url: event.target.value })
                                                                }
                                                            />
                                                            <Remove
                                                                name={name.toLowerCase()}
                                                                disabled={disabled}
                                                                onRemove={() =>
                                                                    close(key, () => patchEmbed({ [key]: undefined }))
                                                                }
                                                            />
                                                            <div className="embed-extra">
                                                                {more(
                                                                    `${key}.description`,
                                                                    "What it shows",
                                                                    media?.description,
                                                                )}
                                                                {isOpen(
                                                                    `${key}.description`,
                                                                    media?.description || undefined,
                                                                ) && (
                                                                    <TextBox
                                                                        {...box}
                                                                        label={`What the ${name.toLowerCase()} shows`}
                                                                        part={`${key}.description`}
                                                                        value={media?.description ?? ""}
                                                                        max={EmbedLimits.mediaDescription}
                                                                        onChange={(description) =>
                                                                            patchPart(key, { description })
                                                                        }
                                                                        placeholder="A cat asleep on a keyboard"
                                                                        className="embed-small"
                                                                    />
                                                                )}
                                                            </div>
                                                        </div>
                                                    )
                                                )
                                            })}
                                            {isOpen("footer", embed.footer) && (
                                                <div className="embed-part">
                                                    <TextBox
                                                        {...box}
                                                        label="Footer text"
                                                        part="footer"
                                                        value={embed.footer?.text ?? ""}
                                                        max={EmbedLimits.footerText}
                                                        onChange={(text) => patchPart("footer", { text })}
                                                        placeholder="Footer"
                                                        className="embed-small"
                                                    />
                                                    <Remove
                                                        name="footer"
                                                        disabled={disabled}
                                                        onRemove={() =>
                                                            close("footer", () => patchEmbed({ footer: undefined }))
                                                        }
                                                    />
                                                    <div className="embed-extra">
                                                        {more("footer.iconUrl", "Footer icon", embed.footer?.iconUrl)}
                                                        {url(
                                                            "footer.iconUrl",
                                                            "Footer icon",
                                                            embed.footer?.iconUrl,
                                                            (next) => patchPart("footer", { iconUrl: next }),
                                                        )}
                                                    </div>
                                                </div>
                                            )}
                                            {isOpen("timestamp", embed.timestamp) && (
                                                <div className="embed-part">
                                                    <input
                                                        type="datetime-local"
                                                        className="embed-small"
                                                        aria-label="Date in the footer"
                                                        data-edit="timestamp"
                                                        value={localMinute(embed.timestamp)}
                                                        disabled={disabled}
                                                        onChange={(event) => {
                                                            const at = new Date(event.target.value)
                                                            setOpened(new Set([...opened, "timestamp"]))
                                                            patchEmbed({
                                                                timestamp: Number.isNaN(at.getTime())
                                                                    ? undefined
                                                                    : at.toISOString(),
                                                            })
                                                        }}
                                                    />
                                                    <Remove
                                                        name="date"
                                                        disabled={disabled}
                                                        onRemove={() =>
                                                            close("timestamp", () =>
                                                                patchEmbed({ timestamp: undefined }),
                                                            )
                                                        }
                                                    />
                                                </div>
                                            )}
                                            <div className="embed-add" role="group" aria-label="Add to the embed">
                                                {!isOpen("author", embed.author) && (
                                                    <Add
                                                        part="author"
                                                        name="Author"
                                                        disabled={disabled}
                                                        onAdd={() => open("author")}
                                                    />
                                                )}
                                                {more("url", "Title link", embed.url)}
                                                {fields.length < EmbedLimits.fields && (
                                                    <Add
                                                        part="field"
                                                        name="Field"
                                                        disabled={disabled}
                                                        onAdd={() => {
                                                            focusNext.current = `[data-edit="field-${fields.length}"]`
                                                            patchEmbed({
                                                                fields: [
                                                                    ...fields,
                                                                    { name: "", value: "", inline: false },
                                                                ],
                                                            })
                                                        }}
                                                    />
                                                )}
                                                {(
                                                    [
                                                        ["image", "Picture"],
                                                        ["thumbnail", "Small picture"],
                                                        ["footer", "Footer"],
                                                        ["timestamp", "Date"],
                                                    ] as const
                                                ).map(
                                                    ([key, name]) =>
                                                        !isOpen(key, embed[key]) && (
                                                            <Add
                                                                key={key}
                                                                part={key}
                                                                name={name}
                                                                disabled={disabled}
                                                                onAdd={() => open(key)}
                                                            />
                                                        ),
                                                )}
                                            </div>
                                        </>
                                    )}
                                </fieldset>
                            ) : (
                                !response &&
                                !plain && (
                                    <button
                                        type="button"
                                        className="embed-start"
                                        data-add="embed"
                                        disabled={disabled}
                                        onClick={addEmbed}
                                    >
                                        Add embed
                                    </button>
                                )
                            )}
                        </div>
                        {!plain && (
                            <button
                                type="button"
                                className="quiet json-toggle"
                                disabled={disabled}
                                aria-expanded={jsonOpen}
                                onClick={() => {
                                    setJson(undefined)
                                    setJsonOpen(!jsonOpen)
                                }}
                            >
                                Import / export JSON
                            </button>
                        )}
                        {jsonOpen && (
                            <div className="json-editor">
                                <label htmlFor={`${id}-json`}>Message JSON</label>
                                <textarea
                                    id={`${id}-json`}
                                    rows={8}
                                    spellCheck={false}
                                    value={jsonText}
                                    disabled={disabled}
                                    onChange={(event) => setJson(event.target.value)}
                                />
                                <div className="actions">
                                    <button
                                        type="button"
                                        className="secondary"
                                        disabled={disabled || json === undefined}
                                        onClick={() => {
                                            try {
                                                const next = importMessage(jsonText)
                                                if (response) validateResponseMessage(next, false)
                                                setOpened(new Set())
                                                setJson(undefined)
                                                change(next)
                                            } catch (cause) {
                                                setError(
                                                    cause instanceof FormInputError
                                                        ? cause.message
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
                                        onClick={() => {
                                            const text = JSON.stringify(message, null, 2)
                                            navigator.clipboard.writeText(text).then(
                                                () => setCopied(true),
                                                () => {
                                                    setJson(undefined)
                                                    setError("Copying did not work. Select the text above to copy it")
                                                },
                                            )
                                        }}
                                    >
                                        {copied ? "Copied" : "Copy JSON"}
                                    </button>
                                </div>
                            </div>
                        )}
                        {error && (
                            <p className="notice error" role="alert">
                                {error}
                            </p>
                        )}
                    </div>
                    {/* A click on a part of the finished message goes to where it is written. The editor beside it offers the same by keyboard */}
                    <div
                        className="message-builder-preview"
                        onClick={(event) => {
                            const clicked = event.target as HTMLElement
                            if (clicked.closest("a, [role='button']")) return
                            const part = clicked.closest<HTMLElement>("[data-part]")?.dataset.part
                            if (part) root.current?.querySelector<HTMLElement>(`[data-edit="${part}"]`)?.focus()
                        }}
                    >
                        <MessagePreview
                            message={lead ? { ...message, content: `${lead}\n${message.content}` } : message}
                            profile={response ? "response" : "publishing"}
                            channelLabel={channelLabel}
                            authorName={authorName}
                            authorBadge={authorBadge}
                            names={names}
                            samples={
                                placeholders &&
                                Object.fromEntries(placeholders.map((item) => [item.token, item.sample]))
                            }
                            {...preview}
                        />
                    </div>
                </div>
            </div>
        </TargetContext.Provider>
    )
}

export function MessagePreview({ heading = "Live preview", ...props }: FluxerMessagePreviewProps): JSX.Element {
    return <FluxerMessagePreview heading={heading} {...props} />
}
