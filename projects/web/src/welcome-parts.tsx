import { isName } from "@neonflux/contracts/common"
import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import { colors } from "@neontechspace/fluxerly/core"
import { useId } from "react"
import type { CSSProperties } from "react"
import { readableRoleColor } from "./fluxer-glyphs"

/** The short name a person's own wording makes, such as pick-colors from Pick Colors!. It is empty when nothing usable is left */
export function nameFrom(value: string | boolean | undefined) {
    const name = String(value ?? "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 32)
    return isName(name) ? name : ""
}

/** A role's color as a readable CSS color, or undefined when it has none */
export function roleColor(role: { color?: number | string | null | undefined } | undefined) {
    const raw = role?.color
    if (typeof raw === "number")
        return raw > 0 && colors.tryParse(raw).ok ? readableRoleColor(colors.toHex(raw)) : undefined
    const text = raw?.trim()
    return text?.startsWith("#") && colors.tryParse(text).ok ? readableRoleColor(text) : undefined
}
/** A role the way Fluxer shows it on a member: A dot in its color and its name */
export function RoleTag({ role }: { role: { name: string; color?: number | string | null | undefined } }) {
    const color = roleColor(role)
    return (
        <span className="role-tag" style={color ? ({ "--role": color } as CSSProperties) : undefined}>
            {role.name}
        </span>
    )
}

const relative = new Intl.RelativeTimeFormat("en")
const units = [
    ["year", 365 * 86400_000],
    ["month", 30 * 86400_000],
    ["week", 7 * 86400_000],
    ["day", 86400_000],
    ["hour", 3600_000],
    ["minute", 60_000],
] as const
/** How far away a moment is, in one unit, such as in 3 days or 2 hours ago */
export function untilText(at: number, now: number) {
    // Rounded first, so a week that began a moment ago is still a week
    const [unit, size] =
        units.find(([, length]) => Math.round(Math.abs(at - now) / 60_000) * 60_000 >= length) ?? units.at(-1)!
    return relative.format(Math.round((at - now) / size), unit)
}

const LENGTHS = [
    ["1h", "1 hour"],
    ["1d", "1 day"],
    ["1w", "1 week"],
    ["30d", "30 days"],
] as const
/** A length of time: Common ones to click, and a field that takes any other */
export function LengthField({
    label,
    value,
    onChange,
    disabled,
    required,
}: {
    label: string
    value: string
    onChange: (value: string) => void
    disabled?: boolean | undefined
    required?: boolean | undefined
}) {
    const id = useId()
    return (
        <div className="length-field">
            <label htmlFor={id}>{label}</label>
            <div>
                {LENGTHS.map(([length, name]) => (
                    <button
                        key={length}
                        type="button"
                        className="chip-button"
                        aria-pressed={value === length}
                        disabled={disabled}
                        onClick={() => onChange(value === length && !required ? "" : length)}
                    >
                        {name}
                    </button>
                ))}
                <input
                    id={id}
                    required={required}
                    maxLength={16}
                    placeholder="Or 12h, 3d, 2w"
                    value={value}
                    disabled={disabled}
                    onChange={(event) => onChange(event.target.value)}
                />
            </div>
        </div>
    )
}

/** A role or channel chosen from a plain list, for places where a search field would take too much room */
export function NamedSelect({
    label,
    hideLabel = false,
    placeholder,
    options,
    value,
    onChange,
    disabled,
    allowManual,
    required,
}: {
    label: string
    hideLabel?: boolean | undefined
    placeholder: string
    options: ReadonlyArray<{ id: string; name: string }>
    value: string
    onChange: (id: string) => void
    disabled?: boolean | undefined
    /** The list could not load, so an exact ID is taken instead */
    allowManual?: boolean | undefined
    required?: boolean | undefined
}) {
    const field = {
        "aria-label": hideLabel ? label : undefined,
        value,
        disabled,
        required,
    }
    const control =
        allowManual && !options.length ? (
            <input
                {...field}
                inputMode="numeric"
                placeholder="Enter an ID"
                onChange={(event) => onChange(event.target.value.trim())}
            />
        ) : (
            <select
                {...field}
                data-empty={value ? undefined : "true"}
                onChange={(event) => onChange(event.target.value)}
            >
                <option value="">{placeholder}</option>
                {value && !options.some((option) => option.id === value) && (
                    <option value={value}>Unavailable ({value})</option>
                )}
                {options.map((option) => (
                    <option key={option.id} value={option.id}>
                        {option.name}
                    </option>
                ))}
            </select>
        )
    if (hideLabel) return control
    return (
        <label>
            {label}
            {control}
        </label>
    )
}

/** Applies a change to every text of a message, such as filling in its placeholders */
export function mapMessage(message: PublishingContent, change: (text: string) => string): PublishingContent {
    const { embed } = message
    return {
        content: change(message.content),
        ...(embed
            ? {
                  embed: {
                      ...embed,
                      ...(embed.title ? { title: change(embed.title) } : {}),
                      ...(embed.description ? { description: change(embed.description) } : {}),
                      ...(embed.author ? { author: { ...embed.author, name: change(embed.author.name) } } : {}),
                      ...(embed.footer ? { footer: { ...embed.footer, text: change(embed.footer.text) } } : {}),
                      ...(embed.image?.description
                          ? { image: { ...embed.image, description: change(embed.image.description) } }
                          : {}),
                      ...(embed.thumbnail?.description
                          ? { thumbnail: { ...embed.thumbnail, description: change(embed.thumbnail.description) } }
                          : {}),
                      ...(embed.fields
                          ? {
                                fields: embed.fields.map((field) => ({
                                    ...field,
                                    name: change(field.name),
                                    value: change(field.value),
                                })),
                            }
                          : {}),
                  },
              }
            : {}),
    }
}
