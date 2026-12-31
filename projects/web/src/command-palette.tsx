import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react"
import type { PointerEvent } from "react"
import type { DashboardSession } from "@neonflux/backend/dashboard-contracts"
import { Icon, navigation, sectionIcons, type SectionId } from "./dashboard-sections"
import { searchSections, searchServers, taskTarget } from "./dashboard-location"
import { useAnimatedMount } from "./neonflux-art"
import { ServerIcon } from "./server-picker"

type ManagedServer = DashboardSession["servers"][number]
type MemberServer = NonNullable<DashboardSession["memberServers"]>[number]

interface CommandItem {
    id: string
    kind: "section" | "server"
    name: string
    subtitle: string
    groupKey?: string | undefined
    iconPath?: string
    server?: ManagedServer | MemberServer
    draft?: boolean
    active?: boolean
    run: () => void
}

interface PaletteRowProps {
    item: CommandItem
    index: number
    optionId: string
    selected: boolean
    showMeta: boolean
    registerOption: (index: number, element: HTMLButtonElement | null) => void
    onHoverIndex: (index: number, clientX: number, clientY: number) => void
}

/** The page that opens takes up the light of the row that was picked, see shell.css */
function carryLight() {
    const root = document.documentElement
    root.dataset.arrived = ""
    setTimeout(() => delete root.dataset.arrived, 900)
}

const PaletteRow = memo(function PaletteRow({
    item,
    index,
    optionId,
    selected,
    showMeta,
    registerOption,
    onHoverIndex,
}: PaletteRowProps) {
    const setRef = useCallback(
        (element: HTMLButtonElement | null) => {
            registerOption(index, element)
        },
        [registerOption, index],
    )
    const handlePointerMove = useCallback(
        (event: PointerEvent<HTMLButtonElement>) => {
            onHoverIndex(index, event.clientX, event.clientY)
        },
        [onHoverIndex, index],
    )
    return (
        <button
            ref={setRef}
            id={optionId}
            type="button"
            tabIndex={-1}
            role="option"
            aria-selected={selected}
            data-group={item.groupKey}
            className={`palette-item${selected ? " is-selected" : ""}`}
            onPointerMove={handlePointerMove}
            onClick={item.run}
        >
            {item.iconPath ? (
                <Icon path={item.iconPath} />
            ) : item.server ? (
                <ServerIcon server={item.server} compact className="palette-server-icon" />
            ) : null}
            <span className="palette-item-name">{item.name}</span>
            {item.draft && <span className="palette-badge draft">Draft</span>}
            {item.active && <span className="palette-badge active">Current</span>}
            {showMeta && <span className="palette-item-meta">{item.subtitle}</span>}
        </button>
    )
})

export interface CommandPaletteProps {
    open: boolean
    onClose: () => void
    /** Own pages belong to no section, and the sections are listed there all the same */
    currentSection?: SectionId | "own" | undefined
    currentServerId?: string | undefined
    drafts: ReadonlySet<string>
    multi: boolean
    servers: ManagedServer[]
    memberServers: MemberServer[]
    onSelectSection: (section: SectionId, target?: string) => void
    onSelectServer: (serverId: string) => void
}

const sectionCatalog: ReadonlyArray<{ id: SectionId; name: string; group: string; groupKey?: string }> = [
    { id: "overview", name: "Home", group: "" },
    ...navigation.flatMap(([group, items]) =>
        items.map(([id, name]) => ({ id, name, group, groupKey: group.toLowerCase() })),
    ),
]

export function CommandPalette({
    open,
    onClose,
    currentSection,
    currentServerId,
    drafts,
    multi,
    servers,
    memberServers,
    onSelectSection,
    onSelectServer,
}: CommandPaletteProps) {
    const [query, setQuery] = useState("")
    const [activeIndex, setActiveIndex] = useState(0)
    const [prevOpen, setPrevOpen] = useState(open)
    const closingRef = useRef(!open)
    if (open !== prevOpen) {
        setPrevOpen(open)
        if (open) {
            closingRef.current = false
            setQuery("")
            setActiveIndex(0)
        } else {
            closingRef.current = true
        }
    }
    const inputRef = useRef<HTMLInputElement>(null)
    const dialogRef = useRef<HTMLDivElement>(null)
    const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
    const keyboardNavRef = useRef(false)
    const pointerCoordsRef = useRef<{ x: number; y: number } | null>(null)
    const ignorePointerUntilMoveRef = useRef(false)
    const previousFocusRef = useRef<HTMLElement | null>(null)
    const onCloseRef = useRef(onClose)
    onCloseRef.current = onClose
    const listId = useId()
    const presence = useAnimatedMount(open, 180)

    const runItem = useCallback((action: () => void) => {
        if (closingRef.current) return
        closingRef.current = true
        action()
    }, [])

    useEffect(() => {
        if (!open) return
        closingRef.current = false
        previousFocusRef.current =
            typeof document !== "undefined" &&
            typeof HTMLElement !== "undefined" &&
            document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null
        pointerCoordsRef.current = null
        ignorePointerUntilMoveRef.current = false
        inputRef.current?.focus({ preventScroll: true })
        const onWindowKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return
            event.preventDefault()
            event.stopPropagation()
            onCloseRef.current()
        }
        window.addEventListener("keydown", onWindowKeyDown)
        return () => {
            window.removeEventListener("keydown", onWindowKeyDown)
            const previous = previousFocusRef.current
            previousFocusRef.current = null
            if (previous?.isConnected) previous.focus({ preventScroll: true })
        }
    }, [open])

    const items = useMemo<CommandItem[]>(() => {
        const result: CommandItem[] = []
        if (currentServerId && currentSection !== undefined) {
            for (const entry of sectionCatalog) {
                result.push({
                    id: `section:${entry.id}`,
                    kind: "section",
                    name: entry.name,
                    subtitle: entry.group,
                    groupKey: entry.groupKey,
                    iconPath: sectionIcons[entry.id],
                    draft: drafts.has(entry.id),
                    active: currentSection === entry.id,
                    run: () =>
                        runItem(() => {
                            carryLight()
                            onSelectSection(entry.id, taskTarget(entry.id, query))
                            onClose()
                        }),
                })
            }
        }
        if (multi) {
            for (const server of servers) {
                result.push({
                    id: `server:${server.id}`,
                    kind: "server",
                    name: server.name,
                    subtitle: server.id === currentServerId ? "Managed" : "Manage server",
                    server,
                    active: server.id === currentServerId,
                    run: () =>
                        runItem(() => {
                            onSelectServer(server.id)
                            onClose()
                        }),
                })
            }
            for (const server of memberServers) {
                result.push({
                    id: `member:${server.id}`,
                    kind: "server",
                    name: server.name,
                    subtitle: server.id === currentServerId ? "Member" : "Member features",
                    server,
                    active: server.id === currentServerId,
                    run: () =>
                        runItem(() => {
                            onSelectServer(server.id)
                            onClose()
                        }),
                })
            }
        }
        return result
    }, [
        query,
        currentSection,
        currentServerId,
        drafts,
        multi,
        servers,
        memberServers,
        onSelectSection,
        onSelectServer,
        onClose,
        runItem,
    ])

    const trimmedQuery = query.trim()

    const matches = useMemo(() => {
        if (!trimmedQuery) return items
        const byId = new Map(items.map((item) => [item.id, item]))
        const sections = searchSections(trimmedQuery)
            .map((id) => byId.get("section:" + id))
            .filter((item) => item !== undefined)
        const servers = items.flatMap((item) => (item.server ? [{ id: item.server.id, name: item.name, item }] : []))
        return [...sections, ...searchServers(servers, trimmedQuery).map((row) => row.item)]
    }, [items, trimmedQuery])

    const sectionMatches = useMemo(() => matches.filter((item) => item.kind === "section"), [matches])
    const serverMatches = useMemo(() => matches.filter((item) => item.kind === "server"), [matches])
    const ordered = useMemo(() => [...sectionMatches, ...serverMatches], [sectionMatches, serverMatches])
    const groupedSections = useMemo(() => {
        if (trimmedQuery || !sectionMatches.length) return null
        const groups: Array<{
            heading: string
            groupKey?: string | undefined
            items: CommandItem[]
            offset: number
        }> = []
        let offset = 0
        const overviewItem = sectionMatches.find((item) => item.id === "section:overview")
        if (overviewItem) {
            groups.push({ heading: "", items: [overviewItem], offset })
            offset += 1
        }
        for (const [group] of navigation) {
            const groupKey = group.toLowerCase()
            const groupItems = sectionMatches.filter((item) => item.groupKey === groupKey)
            if (!groupItems.length) continue
            groups.push({ heading: group, groupKey, items: groupItems, offset })
            offset += groupItems.length
        }
        return groups
    }, [trimmedQuery, sectionMatches])

    const registerOption = useCallback((index: number, element: HTMLButtonElement | null) => {
        optionRefs.current[index] = element
    }, [])

    const handleHoverIndex = useCallback((index: number, clientX: number, clientY: number) => {
        const prev = pointerCoordsRef.current
        const moved = !prev || prev.x !== clientX || prev.y !== clientY
        pointerCoordsRef.current = { x: clientX, y: clientY }
        if (!moved) return
        if (ignorePointerUntilMoveRef.current) {
            ignorePointerUntilMoveRef.current = false
            if (!prev) return
        }
        setActiveIndex((current) => (current === index ? current : index))
    }, [])

    const clampedIndex = ordered.length ? Math.min(activeIndex, ordered.length - 1) : -1

    useEffect(() => {
        if (!open || !keyboardNavRef.current || clampedIndex < 0) return
        keyboardNavRef.current = false
        optionRefs.current[clampedIndex]?.scrollIntoView?.({ block: "nearest" })
    }, [open, clampedIndex])

    if (!presence.mounted) return null

    const hasSections = Boolean(currentServerId && currentSection !== undefined)
    const hasServers = multi && (servers.length > 0 || memberServers.length > 0)
    const searchLabel =
        hasSections && hasServers
            ? "Jump to a section or server"
            : hasSections
              ? "Jump to a section"
              : "Jump to a server"
    const resultsLabel =
        hasSections && hasServers
            ? "Matching sections and servers"
            : hasSections
              ? "Matching sections"
              : "Matching servers"
    const emptyLabel =
        hasSections && hasServers
            ? "No matching sections or servers"
            : hasSections
              ? "No matching sections"
              : "No matching servers"

    optionRefs.current.length = ordered.length
    const activeOptionId = clampedIndex >= 0 && ordered[clampedIndex] ? `${listId}-opt-${clampedIndex}` : undefined

    const moveSelection = (nextIndex: number) => {
        keyboardNavRef.current = true
        ignorePointerUntilMoveRef.current = true
        setActiveIndex(nextIndex)
    }

    const renderGroup = (
        heading: string,
        groupItems: CommandItem[],
        offset: number,
        groupKey?: string,
        showMeta = true,
    ) => {
        if (!groupItems.length) return null
        return (
            <div className="palette-group" data-group={groupKey} key={`${groupKey ?? "group"}:${heading}`}>
                {heading && <p className="palette-group-label">{heading}</p>}
                {groupItems.map((item, localIndex) => {
                    const index = offset + localIndex
                    return (
                        <PaletteRow
                            key={item.id}
                            item={item}
                            index={index}
                            optionId={`${listId}-opt-${index}`}
                            selected={index === clampedIndex}
                            showMeta={showMeta}
                            registerOption={registerOption}
                            onHoverIndex={handleHoverIndex}
                        />
                    )
                })}
            </div>
        )
    }

    return (
        <div
            className="palette-backdrop"
            data-state={presence.state}
            aria-hidden={presence.isClosing || undefined}
            inert={presence.isClosing ? true : undefined}
            onTransitionEnd={presence.onTransitionEnd}
            onClick={(event) => {
                if (!presence.isClosing && event.target === event.currentTarget) onClose()
            }}
        >
            <div
                ref={dialogRef}
                className="palette-dialog"
                data-state={presence.state}
                role="dialog"
                aria-modal="true"
                aria-label="Command palette"
                onKeyDown={(event) => {
                    if (event.key === "Escape") {
                        event.preventDefault()
                        event.stopPropagation()
                        event.nativeEvent.stopPropagation()
                        onClose()
                    } else if (event.key === "Tab" && dialogRef.current) {
                        const focusable = Array.from(
                            dialogRef.current.querySelectorAll<HTMLElement>(
                                'button:not(:disabled):not([tabindex="-1"]), input:not(:disabled):not([tabindex="-1"]), [href]:not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])',
                            ),
                        )
                        if (focusable.length) {
                            const first = focusable[0]!,
                                last = focusable.at(-1)!
                            if (event.shiftKey && document.activeElement === first) {
                                event.preventDefault()
                                last.focus()
                            } else if (!event.shiftKey && document.activeElement === last) {
                                event.preventDefault()
                                first.focus()
                            }
                        }
                    } else if (event.key === "ArrowDown" && ordered.length) {
                        event.preventDefault()
                        moveSelection((clampedIndex + 1) % ordered.length)
                    } else if (event.key === "ArrowUp" && ordered.length) {
                        event.preventDefault()
                        moveSelection((clampedIndex - 1 + ordered.length) % ordered.length)
                    } else if (event.key === "Home" && !query && ordered.length) {
                        event.preventDefault()
                        moveSelection(0)
                    } else if (event.key === "End" && !query && ordered.length) {
                        event.preventDefault()
                        moveSelection(ordered.length - 1)
                    } else if (
                        event.key === "Enter" &&
                        ((event.target as { tagName?: string } | null)?.tagName ?? "").toUpperCase() !== "BUTTON" &&
                        clampedIndex >= 0 &&
                        ordered[clampedIndex]
                    ) {
                        event.preventDefault()
                        ordered[clampedIndex]!.run()
                    }
                }}
            >
                <div className="palette-search">
                    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                        <circle cx="11" cy="11" r="7" />
                        <path d="M20 20l-3.5-3.5" />
                    </svg>
                    <input
                        ref={inputRef}
                        type="search"
                        role="combobox"
                        aria-autocomplete="list"
                        aria-expanded={ordered.length > 0}
                        aria-label={searchLabel}
                        aria-controls={listId}
                        aria-activedescendant={activeOptionId}
                        autoComplete="off"
                        value={query}
                        // The whole sentence is its label. Beside the Close button on a phone only a short one fits
                        placeholder={hasSections && hasServers ? "Settings or servers…" : `${searchLabel}…`}
                        onChange={(event) => {
                            setQuery(event.target.value)
                            setActiveIndex(0)
                        }}
                    />
                    <button type="button" className="secondary palette-close" aria-label="Close" onClick={onClose}>
                        <span className="palette-close-key">Esc</span>
                        <span className="palette-close-word">Close</span>
                    </button>
                </div>
                <div id={listId} className="palette-results" role="listbox" aria-label={resultsLabel}>
                    {ordered.length ? (
                        <>
                            {groupedSections
                                ? groupedSections.map((group) =>
                                      renderGroup(
                                          group.heading,
                                          group.items,
                                          group.offset,
                                          group.groupKey,
                                          group.groupKey === undefined,
                                      ),
                                  )
                                : renderGroup("Sections", sectionMatches, 0)}
                            {renderGroup("Servers", serverMatches, sectionMatches.length)}
                        </>
                    ) : (
                        <p className="palette-empty muted">{emptyLabel}</p>
                    )}
                </div>
            </div>
        </div>
    )
}
