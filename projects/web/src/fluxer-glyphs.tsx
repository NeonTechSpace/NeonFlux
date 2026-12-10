import type { JSX } from "react"
import { colors } from "@neontechspace/fluxerly/core"

const MIN_ROLE_LUMINANCE = 0.22
const LIGHT_MIX_TARGET = [238, 242, 255] as const

function srgbToLinear(channel: number): number {
    const normalized = channel / 255
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
}

function relativeLuminance(r: number, g: number, b: number): number {
    return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b)
}

function mixChannel(base: number, target: number, ratio: number): number {
    return Math.round(base + (target - base) * ratio)
}

/** Lifts very dark role colors toward light indigo-white so labels, dots and avatars stay readable on dark surfaces */
export function readableRoleColor(hex: string): string {
    const trimmed = hex.trim()
    if (!trimmed.startsWith("#")) return trimmed
    const parsed = colors.tryParse(trimmed)
    if (!parsed.ok) return trimmed
    const [r, g, b] = colors.toRgb(parsed.value)
    if (relativeLuminance(r, g, b) >= MIN_ROLE_LUMINANCE) return colors.toHex(parsed.value)
    let lo = 0
    let hi = 1
    for (let step = 0; step < 12; step += 1) {
        const mid = (lo + hi) / 2
        const mr = mixChannel(r, LIGHT_MIX_TARGET[0], mid)
        const mg = mixChannel(g, LIGHT_MIX_TARGET[1], mid)
        const mb = mixChannel(b, LIGHT_MIX_TARGET[2], mid)
        if (relativeLuminance(mr, mg, mb) >= MIN_ROLE_LUMINANCE) hi = mid
        else lo = mid
    }
    const nr = mixChannel(r, LIGHT_MIX_TARGET[0], hi)
    const ng = mixChannel(g, LIGHT_MIX_TARGET[1], hi)
    const nb = mixChannel(b, LIGHT_MIX_TARGET[2], hi)
    return colors.toHex(colors.parse([nr, ng, nb]))
}

export type FluxerChannelGlyphKind =
    "category" | "text" | "voice" | "stage" | "announcement" | "forum" | "media" | "link" | "thread"

/** Authentic Fluxer sidebar channel and category SVG glyphs */
export function FluxerChannelGlyph({
    kind,
    collapsed,
    size = 16,
    className,
}: {
    kind: FluxerChannelGlyphKind
    collapsed?: boolean | undefined
    size?: number | undefined
    className?: string | undefined
}): JSX.Element {
    const classes = `fx-glyph fx-glyph-${kind}${collapsed ? " is-collapsed" : ""}${className ? ` ${className}` : ""}`

    return (
        <svg
            className={classes}
            data-glyph={kind}
            data-collapsed={kind === "category" && collapsed ? "true" : undefined}
            viewBox="0 0 24 24"
            width={size}
            height={size}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.95"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
        >
            {kind === "category" && <path d="M6 9l6 6 6-6" strokeWidth="2.2" />}
            {kind === "text" && (
                <>
                    <path d="M9.6 4.5 7.4 19.5" />
                    <path d="M16.6 4.5 14.4 19.5" />
                    <path d="M4.5 9.25h15.5" />
                    <path d="M4 14.75h15.5" />
                </>
            )}
            {kind === "voice" && (
                <>
                    <path
                        d="M4.5 9.5H8l4.5-3.8v12.6L8 14.5H4.5a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1Z"
                        fill="currentColor"
                        fillOpacity="0.16"
                    />
                    <path d="M15.8 9.2a4.1 4.1 0 0 1 0 5.6" />
                    <path d="M18.5 6.6a7.7 7.7 0 0 1 0 10.8" />
                </>
            )}
            {kind === "stage" && (
                <>
                    <circle cx="12" cy="10.8" r="1.8" fill="currentColor" stroke="none" />
                    <path d="M12 13.6v6.2" />
                    <path d="M9 19.8h6" />
                    <path d="M8.5 7.5a4.8 4.8 0 0 0 0 6.6" />
                    <path d="M15.5 7.5a4.8 4.8 0 0 1 0 6.6" />
                    <path d="M5.7 4.9a8.5 8.5 0 0 0 0 11.8" />
                    <path d="M18.3 4.9a8.5 8.5 0 0 1 0 11.8" />
                </>
            )}
            {kind === "announcement" && (
                <>
                    <path
                        d="M4 10.5v3a1 1 0 0 0 1 1h2.4l7.6 3.5V6L7.4 9.5H5a1 1 0 0 0-1 1Z"
                        fill="currentColor"
                        fillOpacity="0.14"
                    />
                    <path d="M7.2 14.5 8.5 18.8a1 1 0 0 0 1 .7h1.2" />
                    <path d="M18.4 9a3.6 3.6 0 0 1 0 6" />
                </>
            )}
            {kind === "forum" && (
                <>
                    <path
                        d="M4 6.5A2.5 2.5 0 0 1 6.5 4h7A2.5 2.5 0 0 1 16 6.5v5a2.5 2.5 0 0 1-2.5 2.5H9l-3.2 2.4c-.5.4-1.3 0-1.3-.6V14A2.5 2.5 0 0 1 4 11.5v-5Z"
                        fill="currentColor"
                        fillOpacity="0.12"
                    />
                    <path d="M16 9h1.5A2.5 2.5 0 0 1 20 11.5v4a2.5 2.5 0 0 1-.8 1.8v2.1c0 .6-.8 1-1.3.6L15 18h-3.5A2.5 2.5 0 0 1 9 15.5" />
                </>
            )}
            {kind === "media" && (
                <>
                    <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" fill="currentColor" fillOpacity="0.1" />
                    <circle cx="8.8" cy="9.2" r="1.4" fill="currentColor" stroke="none" />
                    <path d="M4.6 17.5 9 12.9a1 1 0 0 1 1.4 0l2.1 2.2 2.6-2.8a1 1 0 0 1 1.4 0l2.9 3.2" />
                </>
            )}
            {kind === "link" && (
                <>
                    <path d="M10.2 13.8 13.8 10.2" />
                    <path d="M13 7.3 14.9 5.4a3.6 3.6 0 0 1 5.1 5.1l-1.9 1.9a3.6 3.6 0 0 1-5.1 0" />
                    <path d="M11 16.7 9.1 18.6a3.6 3.6 0 0 1-5.1-5.1l1.9-1.9a3.6 3.6 0 0 1 5.1 0" />
                </>
            )}
            {kind === "thread" && (
                <>
                    <path d="M5 4.8v9.7A3.5 3.5 0 0 0 8.5 18H10" />
                    <path d="M13.8 6.5 12.4 17.5" />
                    <path d="M18.4 6.5 17 17.5" />
                    <path d="M11 10h9" />
                    <path d="M10.4 14h9" />
                </>
            )}
        </svg>
    )
}

/** Compact padlock icon for channels missing Manage channels permission */
export function FluxerLockIcon({
    size = 13,
    className,
}: {
    size?: number | undefined
    className?: string | undefined
}): JSX.Element {
    return (
        <svg
            className={`fx-lock-icon${className ? ` ${className}` : ""}`}
            viewBox="0 0 24 24"
            width={size}
            height={size}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
        >
            <path d="M7.5 10.5V8a4.5 4.5 0 0 1 9 0v2.5" />
            <rect x="5" y="10.5" width="14" height="10" rx="2.5" fill="currentColor" fillOpacity="0.14" />
            <circle cx="12" cy="15.5" r="1.2" fill="currentColor" stroke="none" />
        </svg>
    )
}

/** Six-dot vertical drag grip shown on hover or focus for draggable rows */
export function FluxerDragGrip({
    size = 14,
    className,
}: {
    size?: number | undefined
    className?: string | undefined
}): JSX.Element {
    return (
        <svg
            className={`fx-drag-grip${className ? ` ${className}` : ""}`}
            viewBox="0 0 16 16"
            width={size}
            height={size}
            fill="currentColor"
            aria-hidden="true"
            focusable="false"
        >
            <circle cx="5.5" cy="3.5" r="1.25" />
            <circle cx="10.5" cy="3.5" r="1.25" />
            <circle cx="5.5" cy="8" r="1.25" />
            <circle cx="10.5" cy="8" r="1.25" />
            <circle cx="5.5" cy="12.5" r="1.25" />
            <circle cx="10.5" cy="12.5" r="1.25" />
        </svg>
    )
}

/** Fluxer-native verified bot badge pill */
export function FluxerBotBadge({
    label = "BOT",
    className,
}: {
    label?: string | undefined
    className?: string | undefined
}): JSX.Element {
    return (
        <span className={`fx-bot-badge${className ? ` ${className}` : ""}`}>
            <svg
                className="fx-bot-badge-check"
                viewBox="0 0 12 12"
                width="10"
                height="10"
                fill="none"
                aria-hidden="true"
                focusable="false"
            >
                <path
                    d="M2.4 6.3 4.8 8.7 9.6 3.5"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                />
            </svg>
            <span>{label}</span>
        </span>
    )
}
