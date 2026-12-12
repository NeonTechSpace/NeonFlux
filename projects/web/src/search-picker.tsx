import { isId } from "@neonflux/contracts/common"
import { useEffect, useId, useRef, useState } from "react"
import { useCatalogRefresh } from "./catalog"
import { fuzzyOptions, type PickerOption } from "./fuzzy"
import { useAnimatedMount, useFlipOrder } from "./neonflux-art"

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
    const rootRef = useRef<HTMLDivElement | null>(null),
        inputRef = useRef<HTMLInputElement>(null),
        optionRefs = useRef<Array<HTMLButtonElement | null>>([]),
        keyboardNavRef = useRef(false),
        chipsRef = useRef<HTMLDivElement | null>(null),
        lastSelectedRef = useRef<string[]>(value)
    if (value.length > 0) lastSelectedRef.current = value
    const refresh = useCatalogRefresh()
    useEffect(() => {
        if (disabled || loading) setOpen(false)
    }, [disabled, loading])
    const open = opened && !disabled && !loading
    useEffect(() => {
        if (!open || typeof document === "undefined") return
        const onPointerDown = (event: PointerEvent) => {
            const target = event.target as Node | null
            if (target && !rootRef.current?.contains(target)) setOpen(false)
        }
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") setOpen(false)
        }
        document.addEventListener("pointerdown", onPointerDown)
        document.addEventListener("keydown", onKeyDown)
        return () => {
            document.removeEventListener("pointerdown", onPointerDown)
            document.removeEventListener("keydown", onKeyDown)
        }
    }, [open])
    const listPresence = useAnimatedMount(open, 180)
    const chipsPresence = useAnimatedMount(value.length > 0, 180)
    const displayedSelected = value.length > 0 ? value : lastSelectedRef.current
    useFlipOrder(chipsRef, value.join(","))
    const names = new Map(options.map((option) => [option.id, option.name]))
    const selectedIds = new Set(value)
    const selection =
        value.length && value.length <= 5 ? ", " + value.map((item) => names.get(item) ?? item).join(", ") : ""
    const results = fuzzyOptions(options, query).filter((option) => !multiple || !selectedIds.has(option.id))
    if (allowManual && isId(query.trim()) && !names.has(query.trim()) && !value.includes(query.trim()))
        results.push({ id: query.trim(), name: `Use ID ${query.trim()}` })
    const clampedActive = results.length ? Math.min(active, results.length - 1) : -1
    const lastResultsRef = useRef(results)
    const lastActiveRef = useRef(clampedActive)
    if (open) {
        lastResultsRef.current = results
        lastActiveRef.current = clampedActive
    }
    const displayedResults = open ? results : lastResultsRef.current
    const displayedActive = open ? clampedActive : lastActiveRef.current
    optionRefs.current.length = results.length
    useEffect(() => {
        if (!open || !keyboardNavRef.current || clampedActive < 0) return
        keyboardNavRef.current = false
        optionRefs.current[clampedActive]?.scrollIntoView?.({ block: "nearest" })
    }, [open, clampedActive])
    const select = (option: PickerOption) => {
        if (multiple) {
            if (!value.includes(option.id)) onChange([...value, option.id])
        } else {
            onChange([option.id])
        }
        setQuery("")
        setActive(0)
        if (multiple) inputRef.current?.focus({ preventScroll: true })
        setOpen(multiple)
    }
    return (
        <div
            ref={rootRef}
            className="search-picker"
            onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false)
            }}
        >
            <div className="picker-label">
                <label htmlFor={`${id}-input`}>{label}</label>
                {catalog && refresh && (
                    <button
                        type="button"
                        className="picker-refresh secondary"
                        aria-label={`Refresh channels and roles for ${label}`}
                        title="Load the server's current channels and roles"
                        data-refreshing={refresh.refreshing ? "true" : undefined}
                        disabled={refresh.busy}
                        onClick={refresh.refresh}
                    >
                        <svg
                            className="picker-refresh-icon"
                            viewBox="0 0 16 16"
                            width={13}
                            height={13}
                            fill="none"
                            stroke="currentColor"
                            strokeWidth={1.7}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                        >
                            <path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.62M13.5 3v2.75H10.75" />
                        </svg>
                        {refresh.refreshing ? "Refreshing…" : "Refresh"}
                    </button>
                )}
            </div>
            {chipsPresence.mounted && (
                <div
                    className="selected-options-collapse"
                    data-state={chipsPresence.state}
                    aria-hidden={chipsPresence.isClosing || undefined}
                    inert={chipsPresence.isClosing ? true : undefined}
                    onTransitionEnd={chipsPresence.onTransitionEnd}
                >
                    <div className="selected-options-inner">
                        <div ref={chipsRef} className="selected-options">
                            {displayedSelected.map((selected) => (
                                <span className="selected-option" key={selected} data-flip-id={selected}>
                                    {names.get(selected) ?? `Unavailable (${selected})`}
                                    <button
                                        type="button"
                                        className="secondary"
                                        aria-label={`Remove ${names.get(selected) ?? selected}`}
                                        disabled={disabled}
                                        onClick={() => {
                                            onChange(value.filter((item) => item !== selected))
                                            inputRef.current?.focus({ preventScroll: true })
                                        }}
                                    >
                                        ×
                                    </button>
                                </span>
                            ))}
                            {/* A long list empties in one click instead of one × at a time */}
                            {multiple && (
                                <button
                                    type="button"
                                    className="secondary picker-clear"
                                    disabled={disabled}
                                    onClick={() => {
                                        onChange([])
                                        inputRef.current?.focus({ preventScroll: true })
                                    }}
                                >
                                    Remove all {label.replace(/^./, (letter) => letter.toLowerCase())}
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            )}
            <span className="visually-hidden" aria-live="polite" aria-atomic="true">
                {loading ? "Loading choices" : multiple ? label + ": " + value.length + " selected" + selection : ""}
            </span>
            <input
                ref={inputRef}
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
                onClick={() => setOpen(true)}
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
                    if (event.nativeEvent.isComposing) return
                    if (event.key === "Escape") {
                        if (open) {
                            event.preventDefault()
                            event.stopPropagation()
                        }
                        setOpen(false)
                        return
                    }
                    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                        event.preventDefault()
                        setOpen(true)
                        if (results.length) {
                            keyboardNavRef.current = true
                            setActive((current) =>
                                !open
                                    ? event.key === "ArrowDown"
                                        ? 0
                                        : results.length - 1
                                    : Math.max(
                                          0,
                                          Math.min(results.length - 1, current + (event.key === "ArrowDown" ? 1 : -1)),
                                      ),
                            )
                        }
                    }
                    if (multiple && !query && event.key === "Backspace" && !event.repeat && value.length) {
                        event.preventDefault()
                        onChange(value.slice(0, -1))
                        setActive(0)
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
            {listPresence.mounted && (
                <div
                    className="picker-results-collapse"
                    data-state={listPresence.state}
                    aria-hidden={listPresence.isClosing || undefined}
                    inert={listPresence.isClosing ? true : undefined}
                    onTransitionEnd={listPresence.onTransitionEnd}
                >
                    <div className="picker-results-inner">
                        <div className="picker-results" id={`${id}-list`} role="listbox" aria-label={label}>
                            {displayedResults.length ? (
                                displayedResults.map((option, index) => {
                                    // Only an ID worth reading is shown beside the name, never an internal key or a repeat of the name
                                    const hint = isId(option.id) && option.name !== option.id ? option.id : undefined
                                    return (
                                        <button
                                            ref={(element) => {
                                                optionRefs.current[index] = element
                                            }}
                                            id={`${id}-option-${index}`}
                                            role="option"
                                            tabIndex={-1}
                                            aria-label={hint ? `${option.name} ${hint}` : option.name}
                                            aria-selected={displayedActive === index}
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
                                <p className="muted">
                                    {query.trim()
                                        ? "No matching choices"
                                        : !options.length
                                          ? allowManual
                                              ? "No choices available. Enter an ID"
                                              : "No choices available"
                                          : "All choices selected"}
                                </p>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}
