import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import type { ReactNode } from "react"
import { isSectionId, sectionNames, type SectionId } from "./dashboard-location"
import type { DraftForm } from "./drafts"
import { useAnimatedMount } from "./neonflux-art"

export interface SaveChange {
    label: string
    from: string
    to: string
}
/** One form on the page with unsaved edits. The bar submits it, so a page has a single Save however many forms it holds */
export interface SaveEntry {
    title: string
    changes: readonly SaveChange[]
    /** A flipped switch, which the bar saves by itself without showing up */
    auto: boolean
    /** The revision of the settings the form knows */
    revision: number
    /** The form can be submitted now */
    ready: boolean
    /** A save is running, or the bot has not applied it yet */
    busy: boolean
    /** The last save failed or the settings changed elsewhere, so the form itself needs a look */
    stuck: boolean
    /** Submits the form. Returns false when a field is missing or wrong, and shows which */
    submit: () => boolean
    discard: () => void
    reveal: () => void
}
interface SaveStore {
    set: (key: string, entry: SaveEntry | undefined) => void
    subscribe: (listener: () => void) => () => void
    read: () => ReadonlyMap<string, SaveEntry>
    /** The newest revision a save on this page produced */
    saved: { revision: number; at: number }
}
function createSaveStore(): SaveStore {
    let entries: ReadonlyMap<string, SaveEntry> = new Map()
    const listeners = new Set<() => void>()
    return {
        set: (key, entry) => {
            if (!entry && !entries.has(key)) return
            const next = new Map(entries)
            if (entry) next.set(key, entry)
            else next.delete(key)
            entries = next
            listeners.forEach((listener) => listener())
        },
        subscribe: (listener) => {
            listeners.add(listener)
            return () => {
                listeners.delete(listener)
            }
        },
        read: () => entries,
        saved: { revision: 0, at: 0 },
    }
}
const SaveContext = createContext<SaveStore | undefined>(undefined)
/** Where a form reports its unsaved edits. Without a bar around it, a form shows its own Save button */
export const useSaveStore = () => useContext(SaveContext)
export function SaveBarProvider({ children }: { children: ReactNode }) {
    const [store] = useState(createSaveStore)
    return <SaveContext.Provider value={store}>{children}</SaveContext.Provider>
}
const nothing: ReadonlyMap<string, SaveEntry> = new Map()

const SAVED_MS = 1800
/** How long a save waits for the page to hear about the one before it */
const CATCH_UP_MS = 1500
export function SaveBar({
    section,
    drafts,
    blocked = false,
    openDraft,
    discardAll,
}: {
    section: SectionId
    /** Every stored draft of this server, including those of other sections */
    drafts: readonly DraftForm[]
    blocked?: boolean
    openDraft: (draft: DraftForm) => void
    discardAll: () => void
}) {
    const store = useSaveStore()!
    const entries = useSyncExternalStore(store.subscribe, store.read, () => nothing)
    const list = [...entries].filter(([, entry]) => !entry.auto || entry.stuck)
    const [queue, setQueue] = useState<readonly string[]>([])
    const submitted = useRef<string | undefined>(undefined)
    const [review, setReview] = useState(false)
    const [asking, setAsking] = useState<"page" | "all">()
    const [saved, setSaved] = useState(false)
    const bar = useRef<HTMLElement>(null)

    // Flipped switches join the queue on their own. One click on a ready-made set can flip several at once
    useEffect(() => {
        const flipped = [...entries].filter(([, entry]) => entry.auto && !entry.stuck).map(([key]) => key)
        if (flipped.some((key) => !queue.includes(key))) setQueue([...new Set([...queue, ...flipped])])
    }, [queue, entries])
    // Saves one form after the other, because each save moves the settings' revision the next one builds on
    const [, setTick] = useState(0)
    const announced = useRef(false)
    useEffect(() => {
        const key = queue[0]
        if (key === undefined) return
        const entry = entries.get(key)
        if (!entry) {
            submitted.current = undefined
            if (queue.length === 1 && announced.current) setSaved(true)
            setQueue(queue.slice(1))
        } else if (entry.stuck && submitted.current === key) {
            submitted.current = undefined
            setQueue([])
            entry.reveal()
        } else if (submitted.current !== key && entry.ready && !entry.busy) {
            const wait = entry.revision < store.saved.revision ? store.saved.at + CATCH_UP_MS - Date.now() : 0
            if (wait > 0) {
                const timer = setTimeout(() => setTick((tick) => tick + 1), wait)
                return () => clearTimeout(timer)
            }
            announced.current = !entry.auto
            submitted.current = key
            if (!entry.submit()) {
                submitted.current = undefined
                setQueue([])
            }
        }
        return undefined
    })
    useEffect(() => {
        if (!saved) return
        const timer = setTimeout(() => setSaved(false), SAVED_MS)
        return () => clearTimeout(timer)
    }, [saved])
    useEffect(() => {
        if (!asking) return
        const timer = setTimeout(() => setAsking(undefined), 4000)
        return () => clearTimeout(timer)
    }, [asking])
    useEffect(() => {
        setReview(false)
        setQueue([])
        submitted.current = undefined
        store.saved = { revision: 0, at: 0 }
    }, [section, store])

    const saving = list.some(([key, entry]) => entry.busy || queue.includes(key))
    const savable = list.filter(([, entry]) => entry.ready)
    // A started create form on this page has a button of its own and needs no word here
    const elsewhere = drafts.filter((draft) => draft.section !== section)
    const save = () => {
        setAsking(undefined)
        setSaved(false)
        if (saving || !savable.length) return
        setQueue([...new Set([...queue, ...savable.map(([key]) => key)])])
    }
    const saveRef = useRef(save)
    saveRef.current = save
    useEffect(() => {
        if (blocked) return
        const onKeyDown = (event: KeyboardEvent) => {
            if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "s") return
            event.preventDefault()
            saveRef.current()
        }
        window.addEventListener("keydown", onKeyDown)
        return () => window.removeEventListener("keydown", onKeyDown)
    }, [blocked])

    const show = list.length > 0 || elsewhere.length > 0 || saved
    const presence = useAnimatedMount(show, 220)
    // The list names every changed field, so the headline counts them too. A form that only conflicts still counts
    const count = list.reduce((sum, [, entry]) => sum + Math.max(1, entry.changes.length), 0),
        pages = new Set(elsewhere.map((draft) => draft.section)).size
    const temporary = drafts.some((draft) => draft.temporary)
    const stuck = list.some(([, entry]) => entry.stuck)
    const headline = useMemo(() => {
        if (saving) return "Saving…"
        if (count) return count === 1 ? "1 unsaved change" : `${count} unsaved changes`
        if (saved) return "Saved"
        return `Unsaved changes on ${pages} other page${pages === 1 ? "" : "s"}`
    }, [saving, count, saved, pages])
    if (!presence.mounted) return null
    return (
        <aside
            ref={bar}
            className="save-bar"
            aria-label="Unsaved changes"
            data-state={presence.state}
            data-tone={stuck ? "stuck" : !count && saved ? "saved" : undefined}
            aria-hidden={presence.isClosing || undefined}
            inert={presence.isClosing || blocked ? true : undefined}
            onTransitionEnd={presence.onTransitionEnd}
            onKeyDown={(event) => {
                if (event.key !== "Escape" || !review) return
                event.preventDefault()
                event.stopPropagation()
                setReview(false)
                bar.current?.querySelector<HTMLElement>(".save-bar-text")?.focus()
            }}
        >
            {review && (list.length > 0 || elsewhere.length > 0) && (
                <div className="save-review">
                    {list.map(([key, entry]) => (
                        <section key={key}>
                            <button type="button" className="save-review-title" onClick={entry.reveal}>
                                {entry.title}
                            </button>
                            <ul>
                                {entry.changes.map((change) => (
                                    <li key={change.label}>
                                        <span>{change.label}</span>
                                        <del>{change.from}</del>
                                        <ins>{change.to}</ins>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    ))}
                    {elsewhere.length > 0 && (
                        <section>
                            <h3>On other pages</h3>
                            {elsewhere.map((draft, index) => (
                                <button
                                    type="button"
                                    key={draft.section + draft.form}
                                    className="save-review-title"
                                    onClick={() => {
                                        setReview(false)
                                        openDraft(draft)
                                    }}
                                >
                                    {isSectionId(draft.section) ? sectionNames[draft.section] : draft.section}
                                    <small>
                                        {draft.title || `Form ${index + 1}`}
                                        {draft.status ? ` · ${draft.status}` : ""}
                                    </small>
                                </button>
                            ))}
                        </section>
                    )}
                    {elsewhere.length > 0 && (
                        <button
                            type="button"
                            className={asking === "all" ? "danger-button" : "quiet"}
                            onClick={() => {
                                if (asking !== "all") return setAsking("all")
                                setAsking(undefined)
                                setReview(false)
                                discardAll()
                            }}
                        >
                            {asking === "all" ? "Really discard everything?" : "Discard everything"}
                        </button>
                    )}
                </div>
            )}
            <div className="save-bar-row">
                <button
                    type="button"
                    className="save-bar-text"
                    aria-expanded={review}
                    disabled={!count && !elsewhere.length}
                    onClick={() => setReview(!review)}
                >
                    <span className="save-bar-dot" aria-hidden="true" />
                    <span className="save-bar-lines">
                        <strong role="status">{headline}</strong>
                        <small>
                            {temporary
                                ? "Some edits are lost if you leave this page"
                                : stuck
                                  ? "One form needs a look"
                                  : count || elsewhere.length
                                    ? review
                                        ? "Hide what changed"
                                        : "Show what changed"
                                    : ""}
                        </small>
                    </span>
                </button>
                {count > 0 && (
                    <>
                        <button
                            type="button"
                            className={asking === "page" ? "danger-button" : "quiet"}
                            disabled={saving}
                            onClick={() => {
                                if (asking !== "page") return setAsking("page")
                                setAsking(undefined)
                                for (const [, entry] of list) entry.discard()
                            }}
                        >
                            {asking === "page" ? "Really discard?" : "Discard"}
                        </button>
                        <button
                            type="button"
                            className="save-bar-save"
                            data-saving={saving ? "true" : undefined}
                            disabled={saving || !savable.length}
                            onClick={save}
                        >
                            {count > 1 ? `Save ${count}` : "Save"}
                        </button>
                    </>
                )}
            </div>
        </aside>
    )
}
