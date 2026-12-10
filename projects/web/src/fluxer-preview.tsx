import { useId, useState } from "react"
import type { JSX, ReactNode } from "react"
import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import {
    colors,
    parseFluxerMarkdown,
    type FluxerMarkdownNode,
    type FluxerMarkdownTimestampNode,
} from "@neontechspace/fluxerly/core"
import { validateMessage, validateResponseMessage } from "./message-content"

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const
const ISO_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/
const BROADCAST_RE = /^@(everyone|here)(?![A-Za-z0-9_])/
const PLACEHOLDER_RE =
    /^\{((?:user|member|server|guild|channel|count|args|owner|level|xp|role|years|date|time|event|author)(?:\.[a-z][a-z0-9_]*)?)\}/
const MENTION_BOUNDARY_RE = /[A-Za-z0-9_]/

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
        safeHttpsUrl(embed.thumbnail?.url) ||
        safeHttpsUrl(embed.image?.url) ||
        (embed.fields && embed.fields.length > 0),
    )
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
    if (month < 1 || month > 12 || day < 1) return false
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    return day <= days[month - 1]!
}

/** Deterministic, SSR-safe UTC formatter for ISO embed timestamps with raw fallback for non-ISO input */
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
    const utcMonth = SHORT_MONTHS[date.getUTCMonth()]!
    const utcDay = date.getUTCDate()
    const utcYear = date.getUTCFullYear()
    const utcHours = String(date.getUTCHours()).padStart(2, "0")
    const utcMinutes = String(date.getUTCMinutes()).padStart(2, "0")
    return {
        label: `${utcMonth} ${utcDay}, ${utcYear}, ${utcHours}:${utcMinutes} UTC`,
        iso: date.toISOString(),
    }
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

type PreviewNode =
    | Exclude<FluxerMarkdownNode, { readonly type: "bold" | "italic" | "underline" | "strikethrough" | "spoiler" }>
    | {
          readonly type: "bold" | "italic" | "underline" | "strikethrough" | "spoiler"
          readonly children: readonly PreviewNode[]
      }
    | { readonly type: "maskedLink"; readonly href: string; readonly children: readonly PreviewNode[] }

function formatUtcTimestamp(
    unixSeconds: number,
    style: FluxerMarkdownTimestampNode["style"],
): { label: string; iso: string } {
    const date = new Date(unixSeconds * 1000)
    const month = SHORT_MONTHS[date.getUTCMonth()]!
    const day = date.getUTCDate()
    const year = date.getUTCFullYear()
    const hours = String(date.getUTCHours()).padStart(2, "0")
    const minutes = String(date.getUTCMinutes()).padStart(2, "0")
    const seconds = String(date.getUTCSeconds()).padStart(2, "0")
    const iso = date.toISOString()
    switch (style) {
        case "t":
            return { label: `${hours}:${minutes} UTC`, iso }
        case "T":
            return { label: `${hours}:${minutes}:${seconds} UTC`, iso }
        case "d":
        case "D":
            return { label: `${month} ${day}, ${year}`, iso }
        case "s":
            return { label: `${month} ${day}, ${year} ${hours}:${minutes} UTC`, iso }
        case "S":
            return { label: `${month} ${day}, ${year} ${hours}:${minutes}:${seconds} UTC`, iso }
        case "f":
        case "F":
        case "R":
            return { label: `${month} ${day}, ${year}, ${hours}:${minutes} UTC`, iso }
    }
}

// Re-pairs `**bold *nested***` where parseFluxerMarkdown closes `**` on the first two stars of `***`
function repairBoldTrailingItalic(nodes: readonly FluxerMarkdownNode[]): FluxerMarkdownNode[] {
    const out: FluxerMarkdownNode[] = []
    for (let i = 0; i < nodes.length; i += 1) {
        const current = nodes[i]!
        const next = nodes[i + 1]
        if (current.type === "bold" && next?.type === "text" && next.value.startsWith("*")) {
            const lastChild = current.children.at(-1)
            if (lastChild?.type === "text" && lastChild.value.includes("*")) {
                const reparsed = parseFluxerMarkdown(`${lastChild.value}*`)
                if (reparsed.some((node) => node.type === "italic")) {
                    out.push({
                        type: "bold",
                        children: [...current.children.slice(0, -1), ...reparsed],
                    })
                    const rest = next.value.slice(1)
                    if (rest) {
                        return [
                            ...out,
                            ...repairBoldTrailingItalic([{ type: "text", value: rest }, ...nodes.slice(i + 2)]),
                        ]
                    }
                    i += 1
                    continue
                }
            }
        }
        out.push(current)
    }
    return out
}

function findMaskedLinkOpen(
    out: readonly PreviewNode[],
    lastTextBeforeClose: string,
): { nodeIndex: number; charIndex: number } | undefined {
    let bracketDepth = 0
    for (let j = out.length - 1; j >= 0; j -= 1) {
        const candidate = out[j]!
        if (candidate.type === "codeBlock") return undefined
        if (candidate.type !== "text") continue
        const slice = j === out.length - 1 ? lastTextBeforeClose : candidate.value
        for (let pos = slice.length - 1; pos >= 0; pos -= 1) {
            const ch = slice[pos]!
            if (ch === "\n") return undefined
            if (ch === "]") {
                bracketDepth += 1
                continue
            }
            if (ch === "[") {
                if (bracketDepth === 0) return { nodeIndex: j, charIndex: pos }
                bracketDepth -= 1
            }
        }
    }
    return undefined
}

function normalizeAstNodes(rawNodes: readonly FluxerMarkdownNode[]): PreviewNode[] {
    const work: PreviewNode[] = repairBoldTrailingItalic(rawNodes).map((node) => {
        switch (node.type) {
            case "bold":
            case "italic":
            case "underline":
            case "strikethrough":
            case "spoiler":
                return { type: node.type, children: normalizeAstNodes(node.children) }
            default:
                return node
        }
    })
    const out: PreviewNode[] = []
    for (let i = 0; i < work.length; i += 1) {
        const current = work[i]!
        const next = work[i + 1]
        const prev = out.at(-1)
        if (
            current.type === "link" &&
            prev?.type === "text" &&
            prev.value.endsWith("](") &&
            next?.type === "text" &&
            next.value.startsWith(")")
        ) {
            const lastBeforeClose = prev.value.slice(0, -2)
            const open = findMaskedLinkOpen(out, lastBeforeClose)
            if (open) {
                const openNode = out[open.nodeIndex]! as { readonly type: "text"; readonly value: string }
                const isSameNode = open.nodeIndex === out.length - 1
                const hasLabel = !isSameNode || open.charIndex + 1 < lastBeforeClose.length
                if (hasLabel) {
                    const labelNodes: PreviewNode[] = []
                    if (isSameNode) {
                        labelNodes.push({ type: "text", value: lastBeforeClose.slice(open.charIndex + 1) })
                    } else {
                        const afterOpen = openNode.value.slice(open.charIndex + 1)
                        if (afterOpen) labelNodes.push({ type: "text", value: afterOpen })
                        labelNodes.push(...out.slice(open.nodeIndex + 1, out.length - 1))
                        if (lastBeforeClose) labelNodes.push({ type: "text", value: lastBeforeClose })
                    }
                    const beforeOpen = openNode.value.slice(0, open.charIndex)
                    out.length = open.nodeIndex
                    if (beforeOpen) out.push({ type: "text", value: beforeOpen })
                    out.push({ type: "maskedLink", href: current.href, children: labelNodes })
                    const rest = next.value.slice(1)
                    if (rest) work[i + 1] = { type: "text", value: rest }
                    else i += 1
                    continue
                }
            }
        }
        out.push(current)
    }
    return out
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
                out.push(
                    <span key={nextKey()} className="fx-placeholder">
                        {match[0]}
                    </span>,
                )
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

function renderAstNodes(nodes: readonly PreviewNode[], keyPrefix: string, inLink = false): ReactNode[] {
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
            case "link":
                if (inLink) {
                    out.push(node.label)
                } else {
                    out.push(
                        <a key={key} className="fx-link" href={node.href} target="_blank" rel="noopener noreferrer">
                            {node.label}
                        </a>,
                    )
                }
                break
            case "maskedLink":
                if (inLink) {
                    out.push(...renderAstNodes(node.children, key, true))
                } else {
                    out.push(
                        <a key={key} className="fx-link" href={node.href} target="_blank" rel="noopener noreferrer">
                            {renderAstNodes(node.children, key, true)}
                        </a>,
                    )
                }
                break
            case "mention":
                if (node.kind === "channel") {
                    out.push(
                        <span
                            key={key}
                            className="fx-mention fx-mention-channel"
                            data-mention="channel"
                            title={`Channel ${node.id}`}
                        >
                            #{node.id}
                        </span>,
                    )
                } else if (node.kind === "role") {
                    out.push(
                        <span
                            key={key}
                            className="fx-mention fx-mention-role"
                            data-mention="role"
                            title={`Role ${node.id}`}
                        >
                            @role {node.id}
                        </span>,
                    )
                } else {
                    out.push(
                        <span
                            key={key}
                            className="fx-mention fx-mention-user"
                            data-mention="user"
                            title={`User ${node.id}`}
                        >
                            @{node.id}
                        </span>,
                    )
                }
                break
            case "timestamp": {
                const formatted = formatUtcTimestamp(node.unixSeconds, node.style)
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
    return renderAstNodes(normalizeAstNodes(parseFluxerMarkdown(source)), keyPrefix)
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

function BotAvatar(): JSX.Element {
    const id = useId()
    const orbId = `${id}-orb`
    const waveId = `${id}-wave`
    return (
        <span className="fx-msg-avatar" aria-hidden="true">
            <svg viewBox="0 0 40 40" width="40" height="40" focusable="false">
                <defs>
                    <linearGradient id={orbId} x1="0" y1="0" x2="1" y2="1">
                        <stop offset="0%" stopColor="#1e2454" />
                        <stop offset="52%" stopColor="#3b31a8" />
                        <stop offset="100%" stopColor="#6546cf" />
                    </linearGradient>
                    <linearGradient id={waveId} x1="0" y1="0" x2="1" y2="1">
                        <stop offset="0%" stopColor="#72b0ff" />
                        <stop offset="55%" stopColor="#b88aff" />
                        <stop offset="100%" stopColor="#ff86c8" />
                    </linearGradient>
                </defs>
                <rect width="40" height="40" rx="20" fill={`url(#${orbId})`} />
                <circle cx="20" cy="20" r="19" fill="none" stroke="rgba(216, 228, 255, 0.22)" strokeWidth="1" />
                <path
                    d="M8.5 22.8c2.6-5.2 5.4-7.8 8.3-7.8 3.2 0 4.6 5.4 7.4 5.4 2.3 0 4.6-2.4 7.3-6.4"
                    fill="none"
                    stroke={`url(#${waveId})`}
                    strokeWidth="3.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                />
                <path
                    d="M10.5 27.2c2.4-3.3 4.8-4.9 7.3-4.9 2.7 0 4.2 3.3 6.8 3.3 1.9 0 3.7-1.4 5.6-3.9"
                    fill="none"
                    stroke="rgba(232, 240, 255, 0.56)"
                    strokeWidth="2.1"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                />
            </svg>
        </span>
    )
}

function ChannelHashIcon({ muted }: { muted: boolean }): JSX.Element {
    return (
        <svg
            className={muted ? "fx-channel-hash is-muted" : "fx-channel-hash"}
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
    emptyText = "Add text or an embed to see how it looks in Fluxer",
    warning,
    className,
}: {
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
}): JSX.Element {
    const embed = message.embed
    const thumbnailUrl = safeHttpsUrl(embed?.thumbnail?.url)
    const imageUrl = safeHttpsUrl(embed?.image?.url)
    const authorIconUrl = safeHttpsUrl(embed?.author?.iconUrl)
    const authorUrl = safeHttpsUrl(embed?.author?.url)
    const titleUrl = safeHttpsUrl(embed?.url)
    const footerIconUrl = safeHttpsUrl(embed?.footer?.iconUrl)
    const formattedTimestamp = formatEmbedTimestamp(embed?.timestamp)

    let computedWarning = warning ?? ""
    if (warning === undefined) {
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
    const badgeLabel =
        displayChannel && heading && heading !== "Fluxer preview" && heading !== "Live preview"
            ? heading
            : "Fluxer preview"
    const showEmbed = hasVisibleEmbed(embed)
    const hasContent = Boolean(message.content) || showEmbed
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

    return (
        <section className={shellClassName} aria-label="Message preview">
            {!hideChrome && (
                <div className="fx-preview-chrome">
                    <div className="fx-preview-channel">
                        {resolvedPrefix === "#" ? (
                            <ChannelHashIcon muted={!displayChannel} />
                        ) : resolvedPrefix ? (
                            <span className="fx-channel-prefix" aria-hidden="true">
                                {resolvedPrefix}
                            </span>
                        ) : null}
                        <h3 className="fx-preview-title">{headerTitle}</h3>
                    </div>
                    {showDisclaimer && (
                        <span className="fx-preview-badge" title="Approximate preview. Appearance in Fluxer may vary">
                            {badgeLabel}
                        </span>
                    )}
                </div>
            )}
            <div className="fx-chat-stage">
                {hasContent ? (
                    <div className="fx-msg">
                        <BotAvatar />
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
                                <FluxerMarkdown text={message.content} className="fx-msg-content preview-text" />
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
                                                    <div className="preview-author">
                                                        {authorIconUrl && (
                                                            <img
                                                                className="preview-author-icon"
                                                                src={authorIconUrl}
                                                                alt=""
                                                                referrerPolicy="no-referrer"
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
                                                                    {embed.author.name}
                                                                </a>
                                                            ) : (
                                                                <span className="fx-embed-author-name">
                                                                    {embed.author.name}
                                                                </span>
                                                            ))}
                                                    </div>
                                                )}
                                                {embed.title && (
                                                    <div className="fx-embed-title">
                                                        {titleUrl ? (
                                                            <a
                                                                className="fx-embed-title-link"
                                                                href={titleUrl}
                                                                target="_blank"
                                                                rel="noopener noreferrer"
                                                            >
                                                                {embed.title}
                                                            </a>
                                                        ) : (
                                                            embed.title
                                                        )}
                                                    </div>
                                                )}
                                                {embed.description && (
                                                    <FluxerMarkdown
                                                        text={embed.description}
                                                        className="fx-embed-desc preview-text"
                                                    />
                                                )}
                                            </div>
                                        )}
                                        {thumbnailUrl && (
                                            <img
                                                className="preview-thumbnail fx-embed-thumb"
                                                src={thumbnailUrl}
                                                alt={embed.thumbnail?.description ?? "Embed thumbnail"}
                                                referrerPolicy="no-referrer"
                                            />
                                        )}
                                        {hasFields && embed.fields && (
                                            <div className="preview-fields">
                                                {embed.fields.map((field, index) => (
                                                    <div
                                                        className={
                                                            field.inline ? "preview-field inline" : "preview-field"
                                                        }
                                                        key={index}
                                                    >
                                                        <div className="fx-field-name">
                                                            {field.name || "Field name"}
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
                                            <div className="fx-embed-media">
                                                <img
                                                    className="preview-image fx-embed-image"
                                                    src={imageUrl}
                                                    alt={embed.image?.description ?? "Embed image"}
                                                    referrerPolicy="no-referrer"
                                                />
                                            </div>
                                        )}
                                        {hasFooterRow && (
                                            <div className="preview-footer fx-embed-footer">
                                                {footerIconUrl && (
                                                    <img
                                                        className="preview-footer-icon"
                                                        src={footerIconUrl}
                                                        alt=""
                                                        referrerPolicy="no-referrer"
                                                    />
                                                )}
                                                {embed.footer?.text && (
                                                    <span className="fx-footer-text">{embed.footer.text}</span>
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
                        </div>
                    </div>
                ) : (
                    <div className="fx-empty">
                        <span className="fx-empty-hash" aria-hidden="true">
                            {resolvedPrefix || (
                                <svg viewBox="0 0 18 18" width="16" height="16" fill="none" focusable="false">
                                    <path
                                        d="M3.2 4.6A2.2 2.2 0 0 1 5.4 2.4h7.2a2.2 2.2 0 0 1 2.2 2.2v5.4a2.2 2.2 0 0 1-2.2 2.2H7.4l-2.9 2.2c-.5.4-1.3 0-1.3-.6v-1.6"
                                        stroke="currentColor"
                                        strokeWidth="1.6"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                    />
                                </svg>
                            )}
                        </span>
                        <p className="fx-empty-text">{emptyText}</p>
                    </div>
                )}
            </div>
            {computedWarning && (
                <p className="error-text fx-preview-warning" role="status">
                    {computedWarning}
                </p>
            )}
        </section>
    )
}
