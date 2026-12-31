import { isId } from "@neonflux/contracts/common"
import { useEffect, useId, useMemo, useRef, useState } from "react"
import { useCatalogRefresh } from "./catalog"
import { fuzzyOptions, pickerQuery, type PickerOption } from "./fuzzy"
import { useAnimatedMount } from "./neonflux-art"

export { fuzzyOptions }

/** One field that holds what was chosen and finds the rest. A single choice reads like a filled field until it is opened again.
 *  catalog marks a picker of the server's channels or roles, whose list can be loaded again from its end */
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
    hideLabel = false,
    placeholder,
    required = false,
    lookup,
}: {
    label: string
    /** The label is only read out, where the place of the field already says it */
    hideLabel?: boolean | undefined
    options: PickerOption[]
    value: string[]
    onChange: (ids: string[]) => void
    multiple?: boolean | undefined
    disabled?: boolean | undefined
    loading?: boolean | undefined
    allowManual?: boolean | undefined
    catalog?: boolean | undefined
    placeholder?: string | undefined
    /** Holds a form back while nothing is chosen. Only for a single choice */
    required?: boolean | undefined
    /** The choices come from a search elsewhere, which gets the text and says what the list shows while it is empty */
    lookup?: { message: string; onQuery: (query: string) => void } | undefined
}) {
    const id = useId(),
        [query, writeQuery] = useState(""),
        [opened, setOpen] = useState(false),
        [active, setActive] = useState(0)
    const rootRef = useRef<HTMLDivElement | null>(null),
        inputRef = useRef<HTMLInputElement>(null),
        optionRefs = useRef<Array<HTMLButtonElement | null>>([]),
        keyboardNavRef = useRef(false)
    const refresh = useCatalogRefresh()
    const setQuery = (next: string) => {
        writeQuery(next)
        lookup?.onQuery(next)
    }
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
    const names = new Map(options.map((option) => [option.id, option.name]))
    const sharedNames = useMemo(() => {
        const seen = new Set<string>(),
            shared = new Set<string>()
        for (const { name } of options) (seen.has(name) ? shared : seen).add(name)
        return shared
    }, [options])
    const selectedIds = new Set(value)
    const selection =
        value.length && value.length <= 5 ? ", " + value.map((item) => names.get(item) ?? item).join(", ") : ""
    const results = (lookup ? options : fuzzyOptions(options, query)).filter(
        (option) => !(multiple || lookup) || !selectedIds.has(option.id),
    )
    const typedId = pickerQuery(query).trim()
    if (allowManual && isId(typedId) && !names.has(typedId) && !value.includes(typedId))
        results.push({ id: typedId, name: `Use ID ${typedId}` })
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
    // The chosen ones stand in one row, which slides to the one that came last
    const strip = useRef<HTMLDivElement>(null)
    const chosenBefore = useRef(value.length)
    useEffect(() => {
        const row = strip.current
        if (row) {
            row.toggleAttribute("data-more", row.scrollWidth > row.clientWidth + 1)
            if (value.length > chosenBefore.current) row.scrollLeft = row.scrollWidth
        }
        chosenBefore.current = value.length
    }, [value.length, open])
    const nameOf = (item: string) => names.get(item) ?? `Unavailable (${item})`
    const chosen = !multiple && value[0] !== undefined ? nameOf(value[0]) : ""
    const remove = (item: string) => (
        <button
            type="button"
            className="picker-remove"
            aria-label={`Remove ${names.get(item) ?? item}`}
            disabled={disabled}
            onClick={() => {
                onChange(value.filter((other) => other !== item))
                inputRef.current?.focus({ preventScroll: true })
            }}
        >
            ×
        </button>
    )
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
                if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
                setOpen(false)
                if (!lookup || !query) return
                // A whole ID counts without being picked from the list. Other text would look like a choice that was never made
                if (allowManual && isId(typedId) && !value.includes(typedId))
                    onChange(multiple ? [...value, typedId] : [typedId])
                setQuery("")
            }}
        >
            <label htmlFor={`${id}-input`} className={hideLabel ? "visually-hidden" : undefined}>
                {label}
            </label>
            <span className="visually-hidden" aria-live="polite" aria-atomic="true">
                {loading ? "Loading choices" : multiple ? label + ": " + value.length + " selected" + selection : ""}
            </span>
            <div
                className="picker-field"
                data-disabled={disabled || loading ? "true" : undefined}
                onPointerDown={(event) => {
                    if (event.target !== event.currentTarget || disabled || loading) return
                    event.preventDefault()
                    inputRef.current?.focus({ preventScroll: true })
                    setOpen(true)
                }}
            >
                {multiple && value.length > 0 && (
                    <div ref={strip} className="picker-selections">
                        {value.map((selected) => (
                            <span className="selected-option" key={selected}>
                                {nameOf(selected)}
                                {remove(selected)}
                            </span>
                        ))}
                    </div>
                )}
                <input
                    ref={inputRef}
                    id={`${id}-input`}
                    role="combobox"
                    aria-autocomplete="list"
                    aria-expanded={open}
                    aria-controls={`${id}-list`}
                    aria-activedescendant={open && clampedActive >= 0 ? `${id}-option-${clampedActive}` : undefined}
                    autoComplete="off"
                    value={open ? query : chosen || query}
                    disabled={disabled || loading}
                    required={required}
                    placeholder={
                        loading ? "Loading choices…" : chosen || (placeholder ?? (multiple ? "Add…" : "Choose…"))
                    }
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
                                              Math.min(
                                                  results.length - 1,
                                                  current + (event.key === "ArrowDown" ? 1 : -1),
                                              ),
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
                {!multiple && value[0] !== undefined && remove(value[0])}
                {/* A long list empties in one click instead of one × at a time */}
                {multiple && value.length > 1 && (
                    <button
                        type="button"
                        className="picker-clear"
                        aria-label={`Clear ${label}`}
                        disabled={disabled}
                        onClick={() => {
                            onChange([])
                            inputRef.current?.focus({ preventScroll: true })
                        }}
                    >
                        Clear {value.length}
                    </button>
                )}
            </div>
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
                                    // An ID helps only to tell two choices of one name apart, or when it was what someone looked for
                                    const hint =
                                        option.detail ||
                                        (isId(option.id) &&
                                        option.name !== option.id &&
                                        !option.name.startsWith("Use ID") &&
                                        (sharedNames.has(option.name) || /^\d{3,}$/.test(query.trim()))
                                            ? option.id
                                            : undefined)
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
                                <p className="muted" role={lookup ? "status" : undefined}>
                                    {lookup
                                        ? lookup.message
                                        : query.trim()
                                          ? "No matching choices"
                                          : !options.length
                                            ? allowManual
                                                ? "No choices available. Enter an ID"
                                                : "No choices available"
                                            : "All choices selected"}
                                </p>
                            )}
                        </div>
                        {catalog && refresh && (
                            <button
                                type="button"
                                className="picker-refresh"
                                aria-label={`Refresh channels and roles for ${label}`}
                                data-refreshing={refresh.refreshing ? "true" : undefined}
                                disabled={refresh.busy}
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={refresh.refresh}
                            >
                                {refresh.refreshing ? "Loading again…" : "Load again"}
                            </button>
                        )}
                    </div>
                </div>
            )}
        </div>
    )
}
