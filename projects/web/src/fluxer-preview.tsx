import { createContext, useContext, useState } from "react"
import type { JSX, ReactNode } from "react"
import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import {
    colors,
    parseFluxerMarkdown,
    type FluxerMarkdownNode,
    type FluxerMarkdownTimestampNode,
} from "@neontechspace/fluxerly/core"
import type { MentionNames } from "./mentions"
import { validateMessage, validateResponseMessage } from "./message-content"

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const
const ISO_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/
const BROADCAST_RE = /^@(everyone|here)(?![A-Za-z0-9_])/
const PLACEHOLDER_RE =
    /^\{((?:user|member|server|guild|channel|count|args|owner|level|xp|role|years|date|time|event|author)(?:\.[a-z][a-z0-9_]*)?|args\|[^{}]*)\}/
const MENTION_BOUNDARY_RE = /[A-Za-z0-9_]/

/** What the preview shows for a filled-in name, and what the server calls its channels and roles */
const PreviewNames = createContext<{
    samples?: Readonly<Record<string, string>> | undefined
    names?: MentionNames | undefined
}>({})

/** A name NeonFlux fills in, shown as its sample when the preview has one */
function Placeholder({ token }: { token: string }): JSX.Element {
    const sample = useContext(PreviewNames).samples?.[token.slice(1, -1).split("|", 1)[0]!]
    if (sample === undefined) return <span className="fx-placeholder">{token}</span>
    return (
        <span className={sample.startsWith("@") ? "fx-mention fx-sample" : "fx-sample"} title={token}>
            {sample}
        </span>
    )
}
/** Text Fluxer shows as written, such as an embed's title, with its names filled in */
function Filled({ text }: { text: string }): ReactNode {
    const { samples } = useContext(PreviewNames)
    if (!samples) return text
    return text.split(/(\{[a-z._]+(?:\|[^{}]*)?\})/).map((piece, index) => {
        const token = PLACEHOLDER_RE.exec(piece)?.[0]
        return token && token === piece ? <Placeholder key={index} token={token} /> : piece
    })
}
function Mention({ kind, id }: { kind: "channel" | "role" | "user"; id: string }): JSX.Element {
    const { names } = useContext(PreviewNames)
    const known = (kind === "channel" ? names?.channels : kind === "role" ? names?.roles : undefined)?.find(
        (item) => item.id === id,
    )?.name
    const label = { channel: "Channel", role: "Role", user: "User" }[kind]
    return (
        <span className={`fx-mention fx-mention-${kind}`} data-mention={kind} title={`${label} ${id}`}>
            {kind === "channel"
                ? `#${known ?? id}`
                : kind === "role"
                  ? `@${known?.replace(/^@/, "") ?? `role ${id}`}`
                  : `@${id}`}
        </span>
    )
}

/** Accepts only clean HTTPS URLs without embedded credentials for untrusted embed and markdown previews */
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

/** True when an embed contains at least one visible element to render in the Fluxer preview */
const isWebLink = (url: string | undefined) => /^https?:\/\//i.test(url?.trim() ?? "")
export function hasVisibleEmbed(embed: PublishingContent["embed"]): boolean {
    if (!embed) return false
    return Boolean(
        embed.title ||
        embed.description ||
        embed.author?.name ||
        safeHttpsUrl(embed.author?.iconUrl) ||
        embed.footer?.text ||
        safeHttpsUrl(embed.footer?.iconUrl) ||
        embed.timestamp?.trim() ||
        isWebLink(embed.thumbnail?.url) ||
        isWebLink(embed.image?.url) ||
        (embed.fields && embed.fields.length > 0),
    )
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
    if (month < 1 || month > 12 || day < 1) return false
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    return day <= days[month - 1]!
}

const two = (value: number) => String(value).padStart(2, "0")
/** The day, the time and the full moment in the viewer's own time zone, as every reader sees them in Fluxer */
function localParts(date: Date) {
    const day = `${SHORT_MONTHS[date.getMonth()]!} ${date.getDate()}, ${date.getFullYear()}`,
        time = `${two(date.getHours())}:${two(date.getMinutes())}`
    return { day, time, seconds: `${time}:${two(date.getSeconds())}` }
}
const relativeUnits = [
    ["year", 365 * 86400000],
    ["month", 30 * 86400000],
    ["week", 7 * 86400000],
    ["day", 86400000],
    ["hour", 3600000],
    ["minute", 60000],
    ["second", 1000],
] as const
const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" })
/** How far away a moment is, with whole units only, as Fluxer counts it */
function relativeText(at: number, now: number) {
    const away = Math.abs(at - now),
        [unit, size] = relativeUnits.find(([, length]) => away >= length) ?? relativeUnits.at(-1)!
    return relative.format(Math.floor(away / size) * (at < now ? -1 : 1), unit)
}
/** An embed's date, or its raw text while it is no date */
function formatEmbedTimestamp(raw: string | undefined): { label: string; iso?: string | undefined } | undefined {
    const trimmed = raw?.trim()
    if (!trimmed) return undefined
    const match = ISO_TIMESTAMP_RE.exec(trimmed)
    if (!match) return { label: trimmed }
    const year = Number(match[1])
    const month = Number(match[2])
    const day = Number(match[3])
    const hour = Number(match[4])
    const minute = Number(match[5])
    const second = match[6] !== undefined ? Number(match[6]) : 0
    if (!isValidCalendarDate(year, month, day) || hour > 23 || minute > 59 || second > 59) return { label: trimmed }
    const millis = Date.parse(trimmed)
    if (!Number.isFinite(millis)) return { label: trimmed }
    const date = new Date(millis)
    const local = localParts(date)
    return { label: `${local.day}, ${local.time}`, iso: date.toISOString() }
}

function FluxerSpoiler({ children }: { children: ReactNode }): JSX.Element {
    const [revealed, setRevealed] = useState(false)
    return (
        <span
            role="button"
            tabIndex={0}
            aria-pressed={revealed}
            aria-label={revealed ? "Hide spoiler" : "Reveal spoiler"}
            className={revealed ? "fx-spoiler is-revealed" : "fx-spoiler"}
            onClick={() => setRevealed((open) => !open)}
            onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault()
                    setRevealed((open) => !open)
                }
            }}
        >
            <span className="fx-spoiler-text">{children}</span>
        </span>
    )
}

function formatTimestamp(
    unixSeconds: number,
    style: FluxerMarkdownTimestampNode["style"],
): { label: string; iso: string } {
    const date = new Date(unixSeconds * 1000)
    const { day, time, seconds } = localParts(date)
    const iso = date.toISOString()
    switch (style) {
        case "t":
            return { label: time, iso }
        case "T":
            return { label: seconds, iso }
        case "d":
        case "D":
            return { label: day, iso }
        case "s":
            return { label: `${day} ${time}`, iso }
        case "S":
            return { label: `${day} ${seconds}`, iso }
        case "f":
        case "F":
            return { label: `${day}, ${time}`, iso }
        case "R":
            return { label: relativeText(date.getTime(), Date.now()), iso }
    }
}

function renderPlainDecorations(source: string, keyPrefix: string): ReactNode[] {
    if (!source) return []
    const out: ReactNode[] = []
    let plain = ""
    let tokenIndex = 0
    const flushPlain = () => {
        if (plain) {
            out.push(plain)
            plain = ""
        }
    }
    const nextKey = () => `${keyPrefix}-t${tokenIndex++}`
    let i = 0
    while (i < source.length) {
        const ch = source[i]!
        if (ch === "@" && (i === 0 || !MENTION_BOUNDARY_RE.test(source[i - 1]!))) {
            const match = BROADCAST_RE.exec(source.slice(i))
            if (match) {
                flushPlain()
                out.push(
                    <span key={nextKey()} className="fx-mention fx-mention-everyone" data-mention="broadcast">
                        {match[0]}
                    </span>,
                )
                i += match[0].length
                continue
            }
        }
        if (ch === "{") {
            const match = PLACEHOLDER_RE.exec(source.slice(i))
            if (match) {
                flushPlain()
                out.push(<Placeholder key={nextKey()} token={match[0]} />)
                i += match[0].length
                continue
            }
        }
        plain += ch
        i += 1
    }
    flushPlain()
    return out
}

function renderAstNodes(nodes: readonly FluxerMarkdownNode[], keyPrefix: string, inLink = false): ReactNode[] {
    const out: ReactNode[] = []
    for (let index = 0; index < nodes.length; index += 1) {
        const node = nodes[index]!
        const key = `${keyPrefix}-${index}`
        switch (node.type) {
            case "text":
                out.push(...renderPlainDecorations(node.value, key))
                break
            case "bold":
                out.push(<strong key={key}>{renderAstNodes(node.children, key, inLink)}</strong>)
                break
            case "italic":
                out.push(<em key={key}>{renderAstNodes(node.children, key, inLink)}</em>)
                break
            case "underline":
                out.push(
                    <u key={key} className="fx-underline">
                        {renderAstNodes(node.children, key, inLink)}
                    </u>,
                )
                break
            case "strikethrough":
                out.push(
                    <s key={key} className="fx-strike">
                        {renderAstNodes(node.children, key, inLink)}
                    </s>,
                )
                break
            case "spoiler":
                out.push(<FluxerSpoiler key={key}>{renderAstNodes(node.children, key, inLink)}</FluxerSpoiler>)
                break
            case "inlineCode":
                out.push(
                    <code key={key} className="fx-inline-code">
                        {node.code}
                    </code>,
                )
                break
            case "codeBlock":
                out.push(
                    <div key={key} className="fx-code-wrap" data-lang={node.language || undefined}>
                        {node.language && (
                            <span className="fx-code-lang" aria-hidden="true">
                                {node.language}
                            </span>
                        )}
                        <pre className="fx-code-block">
                            <code>{node.code}</code>
                        </pre>
                    </div>,
                )
                break
            case "link": {
                const labelContent = node.children ? renderAstNodes(node.children, key, true) : node.label
                if (inLink) {
                    if (Array.isArray(labelContent)) out.push(...labelContent)
                    else out.push(labelContent)
                } else {
                    out.push(
                        <a key={key} className="fx-link" href={node.href} target="_blank" rel="noopener noreferrer">
                            {labelContent}
                        </a>,
                    )
                }
                break
            }
            case "mention":
                out.push(
                    <Mention
                        key={key}
                        kind={node.kind === "channel" || node.kind === "role" ? node.kind : "user"}
                        id={node.id}
                    />,
                )
                break
            case "timestamp": {
                const formatted = formatTimestamp(node.unixSeconds, node.style)
                out.push(
                    <time key={key} className="fx-timestamp" dateTime={formatted.iso} title={formatted.iso}>
                        {formatted.label}
                    </time>,
                )
                break
            }
            case "customEmoji":
                out.push(
                    <span
                        key={key}
                        className="fx-custom-emoji"
                        data-emoji-id={node.id}
                        data-animated={node.animated ? "true" : undefined}
                        title={`:${node.name}:`}
                    >
                        :{node.name}:
                    </span>,
                )
                break
        }
    }
    return out
}

function parseInline(source: string, keyPrefix: string): ReactNode[] {
    if (!source) return []
    return renderAstNodes(parseFluxerMarkdown(source), keyPrefix)
}

function findFenceClose(lines: string[], from: number): number {
    for (let i = from; i < lines.length; i += 1) {
        if (/^```\s*$/.test(lines[i]!)) return i
    }
    return -1
}

function renderMarkdownBlocks(text: string): ReactNode {
    const normalized = text.replace(/\r\n?/g, "\n")
    const lines = normalized.split("\n")
    const blocks: ReactNode[] = []
    let plainLines: string[] = []
    let blockIndex = 0

    const flushPlain = (beforeBlock: boolean) => {
        if (plainLines.length === 0) return
        let start = 0
        let end = plainLines.length
        if (blocks.length > 0) {
            while (start < end && plainLines[start]!.trim() === "") start += 1
        }
        if (beforeBlock) {
            while (end > start && plainLines[end - 1]!.trim() === "") end -= 1
        }
        const content = plainLines.slice(start, end).join("\n")
        plainLines = []
        if (!content) return
        const key = `b${blockIndex++}`
        blocks.push(
            <div key={key} className="fx-md-para">
                {parseInline(content, key)}
            </div>,
        )
    }

    let i = 0
    while (i < lines.length) {
        const line = lines[i]!

        const inlineFence = /^```([^`\n]+)```$/.exec(line)
        if (inlineFence) {
            flushPlain(true)
            const key = `b${blockIndex++}`
            blocks.push(
                <div key={key} className="fx-code-wrap">
                    <pre className="fx-code-block">
                        <code>{inlineFence[1]}</code>
                    </pre>
                </div>,
            )
            i += 1
            continue
        }

        const fenceOpen = /^```([a-zA-Z0-9_+-]*)\s*$/.exec(line)
        if (fenceOpen) {
            const closeIdx = findFenceClose(lines, i + 1)
            if (closeIdx !== -1) {
                flushPlain(true)
                const lang = fenceOpen[1] ?? ""
                const code = lines.slice(i + 1, closeIdx).join("\n")
                const key = `b${blockIndex++}`
                blocks.push(
                    <div key={key} className="fx-code-wrap" data-lang={lang || undefined}>
                        {lang && (
                            <span className="fx-code-lang" aria-hidden="true">
                                {lang}
                            </span>
                        )}
                        <pre className="fx-code-block">
                            <code>{code}</code>
                        </pre>
                    </div>,
                )
                i = closeIdx + 1
                continue
            }
        }

        if (line.startsWith(">>> ")) {
            flushPlain(true)
            const quoted: string[] = [line.slice(4)]
            i += 1
            while (i < lines.length) {
                const next = lines[i]!
                if (/^```[a-zA-Z0-9_+-]*\s*$/.test(next) && findFenceClose(lines, i + 1) !== -1) break
                quoted.push(next)
                i += 1
            }
            const key = `b${blockIndex++}`
            blocks.push(
                <blockquote key={key} className="fx-quote">
                    {parseInline(quoted.join("\n"), key)}
                </blockquote>,
            )
            continue
        }

        if (/^>(?:\s|$)/.test(line)) {
            flushPlain(true)
            const quoted: string[] = []
            while (i < lines.length && /^>(?:\s|$)/.test(lines[i]!)) {
                quoted.push(lines[i]!.replace(/^>\s?/, ""))
                i += 1
            }
            const key = `b${blockIndex++}`
            blocks.push(
                <blockquote key={key} className="fx-quote">
                    {parseInline(quoted.join("\n"), key)}
                </blockquote>,
            )
            continue
        }

        const headingMatch = /^(#{1,3}) (.+)$/.exec(line)
        if (headingMatch) {
            flushPlain(true)
            const level = headingMatch[1]!.length
            const key = `b${blockIndex++}`
            blocks.push(
                <div key={key} className={`fx-md-heading fx-md-h${level}`}>
                    {parseInline(headingMatch[2]!, key)}
                </div>,
            )
            i += 1
            continue
        }

        const subtextMatch = /^-# (.+)$/.exec(line)
        if (subtextMatch) {
            flushPlain(true)
            const key = `b${blockIndex++}`
            blocks.push(
                <div key={key} className="fx-md-subtext">
                    {parseInline(subtextMatch[1]!, key)}
                </div>,
            )
            i += 1
            continue
        }

        plainLines.push(line)
        i += 1
    }

    if (blocks.length === 0) return parseInline(plainLines.join("\n"), "p")
    flushPlain(false)
    return blocks
}

export function FluxerMarkdown({ text, className }: { text: string; className?: string | undefined }): JSX.Element {
    return <div className={className ? `fx-md ${className}` : "fx-md"}>{renderMarkdownBlocks(text)}</div>
}

function ChannelHashIcon(): JSX.Element {
    return (
        <svg
            className="fx-channel-hash"
            viewBox="0 0 18 18"
            width="16"
            height="16"
            aria-hidden="true"
            focusable="false"
        >
            <path
                d="M7.2 3.2 5.6 14.8M12.4 3.2l-1.6 11.6M3.4 6.6h11.6M2.8 11.4h11.6"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
            />
        </svg>
    )
}

/** Why a picture is not in the preview, in its place */
const PictureNote = ({ children }: { children: string }) => (
    <span className="fx-picture-note" role="status">
        {children}
    </span>
)
/** What stands in place of a picture whose link is no https link. Nothing does while no link is there */
function unshown(url: string | undefined) {
    if (!url?.trim()) return undefined
    return /^http:/i.test(url.trim()) ? "Pictures with http links are not shown here" : "This is no link to a picture"
}
function PreviewImage({
    src,
    alt,
    className,
    width,
    height,
    missing,
}: {
    src: string
    alt: string
    className: string
    width?: number | undefined
    height?: number | undefined
    /** Said in its place when it cannot be loaded */
    missing?: string | undefined
}): JSX.Element | null {
    const [failedSrc, setFailedSrc] = useState<string | null>(null)
    if (failedSrc === src) return missing ? <PictureNote>{missing}</PictureNote> : null
    return (
        <img
            className={className}
            src={src}
            alt={alt}
            width={width}
            height={height}
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setFailedSrc(src)}
        />
    )
}

export interface FluxerMessagePreviewProps {
    message: PublishingContent
    profile?: "publishing" | "response" | undefined
    heading?: string | undefined
    authorName?: string | undefined
    authorBadge?: string | null | undefined
    channelLabel?: string | undefined
    channelPrefix?: string | undefined
    hideChrome?: boolean | undefined
    timestampLabel?: string | undefined
    showDisclaimer?: boolean | undefined
    emptyText?: string | undefined
    warning?: string | undefined
    className?: string | undefined
    /** What NeonFlux fills in for each name, by the name without its braces */
    samples?: Readonly<Record<string, string>> | undefined
    /** The server's channels and roles, so mentions show their names */
    names?: MentionNames | undefined
    /** What a member wrote right before, for a message that answers */
    prompt?: { name: string; text: string } | undefined
    /** The emojis NeonFlux reacts with */
    reactions?: readonly string[] | undefined
    /** Shows the box members write in, for a message that stays right above it */
    composer?: boolean | undefined
    /** Holds the place of a picture that is only known once something happens, and says what it will be */
    picture?: string | undefined
}
export function FluxerMessagePreview({
    message,
    profile = "publishing",
    heading = "Fluxer preview",
    authorName = "NeonFlux",
    authorBadge = "BOT",
    channelLabel,
    channelPrefix,
    hideChrome = false,
    timestampLabel = "Today at 12:00",
    showDisclaimer = true,
    emptyText,
    warning,
    className,
    samples,
    names,
    prompt,
    reactions,
    composer = false,
    picture,
}: FluxerMessagePreviewProps): JSX.Element {
    const embed = message.embed
    const thumbnailUrl = safeHttpsUrl(embed?.thumbnail?.url)
    const imageUrl = safeHttpsUrl(embed?.image?.url)
    const thumbnailNote = thumbnailUrl ? undefined : unshown(embed?.thumbnail?.url),
        imageNote = imageUrl ? undefined : unshown(embed?.image?.url)
    const authorIconUrl = safeHttpsUrl(embed?.author?.iconUrl)
    const authorUrl = safeHttpsUrl(embed?.author?.url)
    const titleUrl = safeHttpsUrl(embed?.url)
    const footerIconUrl = safeHttpsUrl(embed?.footer?.iconUrl)
    const formattedTimestamp = formatEmbedTimestamp(embed?.timestamp)

    const showEmbed = hasVisibleEmbed(embed)
    const hasContent = Boolean(message.content) || showEmbed
    let computedWarning = warning ?? ""
    // Nothing is wrong with a message nobody has started
    if (warning === undefined && hasContent) {
        try {
            if (profile === "response") validateResponseMessage(message)
            else validateMessage(message, false)
        } catch (error) {
            computedWarning = error instanceof Error ? error.message : "Invalid message"
        }
    }

    const displayChannel = channelLabel?.trim() ? channelLabel.trim().replace(/^#\s*/, "") : undefined
    const headerTitle = displayChannel ?? heading
    const resolvedPrefix = channelPrefix !== undefined ? channelPrefix : "#"
    // Beside a channel's name the heading says what the message is, unless it says no more than that this is a preview
    const named = Boolean(heading) && heading !== "Fluxer preview" && heading !== "Live preview",
        titled = Boolean(displayChannel) || named,
        badgeLabel = displayChannel && named ? heading : undefined
    const hasAuthor = Boolean(embed?.author && (embed.author.name || authorIconUrl))
    const hasMainContent = hasAuthor || Boolean(embed?.title) || Boolean(embed?.description)
    const hasFields = Boolean(embed?.fields && embed.fields.length > 0)
    const hasFooter = Boolean(embed?.footer && (embed.footer.text || footerIconUrl))
    const hasFooterRow = hasFooter || Boolean(formattedTimestamp)
    const accentColor =
        embed?.color !== undefined && colors.tryParse(embed.color).ok ? colors.toHex(embed.color) : undefined
    const shellClassName = ["message-preview", "fx-preview-shell", hideChrome ? "is-embedded" : "", className ?? ""]
        .filter(Boolean)
        .join(" ")

    const shell = (
        <section className={shellClassName} aria-label="Message preview">
            {!hideChrome && !titled && <h3 className="visually-hidden">{headerTitle}</h3>}
            {!hideChrome && titled && (
                <div className="fx-preview-chrome">
                    <div className="fx-preview-channel">
                        {!displayChannel ? null : resolvedPrefix === "#" ? (
                            <ChannelHashIcon />
                        ) : resolvedPrefix ? (
                            <span className="fx-channel-prefix" aria-hidden="true">
                                {resolvedPrefix}
                            </span>
                        ) : null}
                        <h3 className="fx-preview-title">{headerTitle}</h3>
                    </div>
                    {showDisclaimer && badgeLabel && (
                        <span className="fx-preview-badge" title="Approximate preview. Appearance in Fluxer may vary">
                            {badgeLabel}
                        </span>
                    )}
                </div>
            )}
            <div className="fx-chat-stage">
                {prompt && (
                    <div className="fx-msg fx-msg-member">
                        <span className="fx-msg-avatar" aria-hidden="true">
                            {prompt.name.slice(0, 1).toUpperCase()}
                        </span>
                        <div className="fx-msg-body">
                            <div className="fx-msg-head">
                                <span className="fx-msg-author">{prompt.name}</span>
                                <span className="fx-msg-time">{timestampLabel}</span>
                            </div>
                            <div className="fx-md fx-msg-content">{prompt.text}</div>
                        </div>
                    </div>
                )}
                {hasContent ? (
                    <div className="fx-msg">
                        <span className="fx-msg-avatar" aria-hidden="true" />
                        <div className="fx-msg-body">
                            <div className="fx-msg-head">
                                <span className="fx-msg-author">{authorName}</span>
                                {authorBadge && (
                                    <span className="fx-bot-badge">
                                        <svg
                                            className="fx-bot-badge-check"
                                            viewBox="0 0 12 12"
                                            width="10"
                                            height="10"
                                            aria-hidden="true"
                                            focusable="false"
                                        >
                                            <path
                                                d="M2.3 6.2 4.8 8.7 9.7 3.5"
                                                fill="none"
                                                stroke="currentColor"
                                                strokeWidth="1.9"
                                                strokeLinecap="round"
                                                strokeLinejoin="round"
                                            />
                                        </svg>
                                        <span>{authorBadge}</span>
                                    </span>
                                )}
                                <span className="fx-msg-time">{timestampLabel}</span>
                            </div>
                            {message.content && (
                                <div data-part="content">
                                    <FluxerMarkdown text={message.content} className="fx-msg-content preview-text" />
                                </div>
                            )}
                            {showEmbed && embed && (
                                <div
                                    className="fx-embed preview-embed"
                                    style={accentColor ? { borderLeftColor: accentColor } : undefined}
                                >
                                    <div className={thumbnailUrl ? "fx-embed-grid has-thumbnail" : "fx-embed-grid"}>
                                        {hasMainContent && (
                                            <div className="fx-embed-main">
                                                {hasAuthor && embed.author && (
                                                    <div className="preview-author" data-part="author">
                                                        {authorIconUrl && (
                                                            <PreviewImage
                                                                className="preview-author-icon"
                                                                src={authorIconUrl}
                                                                alt=""
                                                                width={20}
                                                                height={20}
                                                            />
                                                        )}
                                                        {embed.author.name &&
                                                            (authorUrl ? (
                                                                <a
                                                                    className="fx-embed-author-link"
                                                                    href={authorUrl}
                                                                    target="_blank"
                                                                    rel="noopener noreferrer"
                                                                >
                                                                    <Filled text={embed.author.name} />
                                                                </a>
                                                            ) : (
                                                                <span className="fx-embed-author-name">
                                                                    <Filled text={embed.author.name} />
                                                                </span>
                                                            ))}
                                                    </div>
                                                )}
                                                {embed.title && (
                                                    <div className="fx-embed-title" data-part="title">
                                                        {titleUrl ? (
                                                            <a
                                                                className="fx-embed-title-link"
                                                                href={titleUrl}
                                                                target="_blank"
                                                                rel="noopener noreferrer"
                                                            >
                                                                <Filled text={embed.title} />
                                                            </a>
                                                        ) : (
                                                            <Filled text={embed.title} />
                                                        )}
                                                    </div>
                                                )}
                                                {embed.description && (
                                                    <div data-part="description">
                                                        <FluxerMarkdown
                                                            text={embed.description}
                                                            className="fx-embed-desc preview-text"
                                                        />
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                        {thumbnailUrl && (
                                            <PreviewImage
                                                className="preview-thumbnail fx-embed-thumb"
                                                src={thumbnailUrl}
                                                alt={embed.thumbnail?.description ?? "Embed thumbnail"}
                                                width={80}
                                                height={80}
                                                missing="This picture does not load"
                                            />
                                        )}
                                        {!thumbnailUrl && thumbnailNote && <PictureNote>{thumbnailNote}</PictureNote>}
                                        {hasFields && embed.fields && (
                                            <div className="preview-fields">
                                                {embed.fields.map((field, index) => (
                                                    <div
                                                        className={
                                                            field.inline ? "preview-field inline" : "preview-field"
                                                        }
                                                        key={index}
                                                        data-part={`field-${index}`}
                                                    >
                                                        <div className="fx-field-name">
                                                            {field.name ? <Filled text={field.name} /> : "Field name"}
                                                        </div>
                                                        <FluxerMarkdown
                                                            text={field.value}
                                                            className="fx-field-value preview-text"
                                                        />
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                        {imageUrl && (
                                            <div className="fx-embed-media" data-part="image">
                                                <PreviewImage
                                                    className="preview-image fx-embed-image"
                                                    src={imageUrl}
                                                    alt={embed.image?.description ?? "Embed image"}
                                                    missing="This picture does not load"
                                                />
                                            </div>
                                        )}
                                        {!imageUrl && imageNote && (
                                            <div className="fx-embed-media" data-part="image">
                                                <PictureNote>{imageNote}</PictureNote>
                                            </div>
                                        )}
                                        {picture && !imageUrl && !imageNote && (
                                            <div className="fx-embed-media fx-picture">{picture}</div>
                                        )}
                                        {hasFooterRow && (
                                            <div className="preview-footer fx-embed-footer" data-part="footer">
                                                {footerIconUrl && (
                                                    <PreviewImage
                                                        className="preview-footer-icon"
                                                        src={footerIconUrl}
                                                        alt=""
                                                        width={20}
                                                        height={20}
                                                    />
                                                )}
                                                {embed.footer?.text && (
                                                    <span className="fx-footer-text">
                                                        <Filled text={embed.footer.text} />
                                                    </span>
                                                )}
                                                {embed.footer?.text && formattedTimestamp && (
                                                    <span className="fx-footer-sep" aria-hidden="true">
                                                        •
                                                    </span>
                                                )}
                                                {formattedTimestamp && (
                                                    <time
                                                        className="fx-embed-timestamp"
                                                        dateTime={formattedTimestamp.iso}
                                                        title={embed.timestamp}
                                                    >
                                                        {formattedTimestamp.label}
                                                    </time>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                </div>
                            )}
                            {reactions && (
                                <div className="fx-reactions">
                                    {reactions.map((emoji) => (
                                        <span key={emoji}>
                                            {emoji} <b>1</b>
                                        </span>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                ) : (
                    <div className="fx-msg">
                        <span className="fx-msg-avatar" aria-hidden="true" />
                        <div className="fx-msg-body">
                            <span className="fx-msg-author">{authorName}</span>
                            {emptyText ? (
                                <p className="fx-empty-text">{emptyText}</p>
                            ) : (
                                <span className="fx-blank">
                                    <span className="visually-hidden">Nothing written yet</span>
                                </span>
                            )}
                        </div>
                    </div>
                )}
            </div>
            {composer && (
                <div className="fx-composer" aria-hidden="true">
                    Message {displayChannel ? `#${displayChannel}` : "this channel"}
                </div>
            )}
            {computedWarning && (
                <p className="error-text fx-preview-warning" role="status">
                    {computedWarning}
                </p>
            )}
        </section>
    )
    return samples || names ? <PreviewNames.Provider value={{ samples, names }}>{shell}</PreviewNames.Provider> : shell
}
