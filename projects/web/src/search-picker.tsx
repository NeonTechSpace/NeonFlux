import { isId } from "@neonflux/contracts/common"
import { useEffect, useId, useRef, useState } from "react"
import { useCatalogRefresh } from "./catalog"
import { fuzzyOptions, type PickerOption } from "./fuzzy"

export { fuzzyOptions }

/** catalog marks a picker of the server's channels or roles. Inside a catalog refresh provider it offers to reload those lists */
export function SearchPicker({
    label,
    options,
    value,
    onChange,
    multiple = false,
    disabled = false,
    loading = false,
    allowManual = false,
    catalog = false,
}: {
    label: string
    options: PickerOption[]
    value: string[]
    onChange: (ids: string[]) => void
    multiple?: boolean | undefined
    disabled?: boolean | undefined
    loading?: boolean | undefined
    allowManual?: boolean | undefined
    catalog?: boolean | undefined
}) {
    const id = useId(),
        [query, setQuery] = useState(""),
        [opened, setOpen] = useState(false),
        [active, setActive] = useState(0)
    const optionRefs = useRef<Array<HTMLButtonElement | null>>([]),
        keyboardNavRef = useRef(false)
    const refresh = useCatalogRefresh()
    const open = opened && !disabled && !loading
    const results = fuzzyOptions(options, query).filter((option) => !multiple || !value.includes(option.id))
    if (
        allowManual &&
        isId(query.trim()) &&
        !options.some((option) => option.id === query.trim()) &&
        !value.includes(query.trim())
    )
        results.push({ id: query.trim(), name: `Use ID ${query.trim()}` })
    const clampedActive = results.length ? Math.min(active, results.length - 1) : -1
    optionRefs.current.length = results.length
    useEffect(() => {
        if (!open || !keyboardNavRef.current || clampedActive < 0) return
        keyboardNavRef.current = false
        optionRefs.current[clampedActive]?.scrollIntoView?.({ block: "nearest" })
    }, [open, clampedActive])
    const select = (option: PickerOption) => {
        onChange(multiple ? [...value, option.id] : [option.id])
        setQuery("")
        setActive(0)
        setOpen(false)
    }
    return (
        <div className="search-picker">
            <div className="picker-label">
                <label htmlFor={`${id}-input`}>{label}</label>
                {catalog && refresh && (
                    <button
                        type="button"
                        className="picker-refresh secondary"
                        aria-label={`Refresh channels and roles for ${label}`}
                        title="Load the server's current channels and roles"
                        disabled={refresh.busy}
                        onClick={refresh.refresh}
                    >
                        {refresh.refreshing ? "Refreshing…" : "Refresh"}
                    </button>
                )}
            </div>
            {value.length > 0 && (
                <div className="selected-options">
                    {value.map((selected) => (
                        <span className="selected-option" key={selected}>
                            {options.find((option) => option.id === selected)?.name ?? `Unavailable (${selected})`}
                            <button
                                type="button"
                                className="secondary"
                                aria-label={`Remove ${options.find((option) => option.id === selected)?.name ?? selected}`}
                                disabled={disabled}
                                onClick={() => onChange(value.filter((item) => item !== selected))}
                            >
                                ×
                            </button>
                        </span>
                    ))}
                    {/* A long list empties in one click instead of one × at a time */}
                    {multiple && (
                        <button type="button" className="secondary" disabled={disabled} onClick={() => onChange([])}>
                            Remove all {label.replace(/^./, (letter) => letter.toLowerCase())}
                        </button>
                    )}
                </div>
            )}
            <input
                id={`${id}-input`}
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={open}
                aria-controls={`${id}-list`}
                aria-activedescendant={open && clampedActive >= 0 ? `${id}-option-${clampedActive}` : undefined}
                autoComplete="off"
                value={query}
                disabled={disabled || loading}
                placeholder={loading ? "Loading choices…" : "Type to search…"}
                onFocus={() => setOpen(true)}
                onBlur={(event) => {
                    if (!event.currentTarget.parentElement?.contains(event.relatedTarget as Node | null)) setOpen(false)
                }}
                onChange={(event) => {
                    setQuery(event.target.value)
                    setActive(0)
                    setOpen(true)
                }}
                onPaste={(event) => {
                    // Several pasted IDs or mentions, apart or split by commas or lines, are each chosen at once, so a long list
                    // need not be picked one by one. IDs that match no choice stay in the box to show which were not added
                    const ids = [...event.clipboardData.getData("text").matchAll(/\d+/g)]
                        .map((match) => match[0])
                        .filter(isId)
                    if (!multiple || ids.length < 2) return
                    event.preventDefault()
                    const known = (id: string) => allowManual || options.some((option) => option.id === id)
                    onChange([...new Set([...value, ...ids.filter(known)])])
                    setQuery(ids.filter((id) => !known(id)).join(" "))
                    setActive(0)
                }}
                onKeyDown={(event) => {
                    if (event.key === "Escape") {
                        setOpen(false)
                        return
                    }
                    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                        event.preventDefault()
                        setOpen(true)
                        if (results.length) {
                            keyboardNavRef.current = true
                            setActive((current) =>
                                Math.max(
                                    0,
                                    Math.min(results.length - 1, current + (event.key === "ArrowDown" ? 1 : -1)),
                                ),
                            )
                        }
                    }
                    if (open && !query && results.length && (event.key === "Home" || event.key === "End")) {
                        event.preventDefault()
                        keyboardNavRef.current = true
                        setActive(event.key === "Home" ? 0 : results.length - 1)
                    }
                    if (event.key === "Enter" && open) {
                        event.preventDefault()
                        if (clampedActive >= 0 && results[clampedActive]) select(results[clampedActive])
                    }
                }}
            />
            {open && (
                <div className="picker-results" id={`${id}-list`} role="listbox" aria-label={label}>
                    {results.length ? (
                        results.map((option, index) => {
                            // Only an ID worth reading is shown beside the name, never an internal key or a repeat of the name
                            const hint = isId(option.id) && option.name !== option.id ? option.id : undefined
                            return (
                                <button
                                    ref={(element) => {
                                        optionRefs.current[index] = element
                                    }}
                                    id={`${id}-option-${index}`}
                                    role="option"
                                    aria-label={hint ? `${option.name} ${hint}` : option.name}
                                    aria-selected={clampedActive === index}
                                    key={option.id}
                                    type="button"
                                    onMouseDown={(event) => event.preventDefault()}
                                    onClick={() => select(option)}
                                >
                                    {option.name}
                                    {hint && <span className="muted">{hint}</span>}
                                </button>
                            )
                        })
                    ) : (
                        <p className="muted">No matching choices</p>
                    )}
                </div>
            )}
        </div>
    )
}
