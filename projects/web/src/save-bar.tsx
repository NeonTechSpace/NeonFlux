import type { DashboardConfigurationFamily } from "@neonflux/backend/dashboard-contracts"
import type { ConvexReactClient } from "convex/react"
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import type { ReactNode } from "react"
import { dashboardApi } from "./dashboard-api"
import { isSectionId, sectionNames, type SectionId } from "./dashboard-location"
import type { DraftForm } from "./drafts"
import { useMemberSearch, type MemberSearch } from "./member-search"
import { useAnimatedMount } from "./neonflux-art"
import type { FormValues, SettingsJob } from "./settings-form"

export interface SaveChange {
    label: string
    from: string
    to: string
}
/** One form on the page with unsaved edits. The bar submits it, so a page has a single Save however many forms it holds */
export interface SaveEntry {
    title: string
    changes: readonly SaveChange[]
    /** A flipped switch, which saves by itself without showing up */
    auto: boolean
    /** The form can be submitted now */
    ready: boolean
    /** Everything in the form is on its way */
    busy: boolean
    /** The last save failed or the settings changed elsewhere, so the form itself needs a look */
    stuck: boolean
    problem?: string | undefined
    /** Submits the form. Returns false when a field is missing or wrong, and shows which */
    submit: () => boolean
    discard: () => void
    reveal: () => void
}

/** What a save wrote, by field, and what stood there before */
export interface SentChange {
    sent: FormValues
    before: FormValues
}
export interface PendingSave {
    /** The form it came from, by the storageKey of its draft */
    form: string
    /** Saves of one section go one after the other, because each moves the revision the next one builds on */
    lane: string
    /** The list item it changes, or nothing for the section's own settings and new items */
    group: string
    /** What the form applied to when it was saved, and the revision the page showed then */
    context: string
    seen: number
    values: FormValues
    keys: readonly string[]
    /** A flipped switch, which goes back when it is refused */
    auto: boolean
    state: "next" | "sending" | "queued"
    /** Its form cannot send now, such as one of an item that was removed, so the ones after it go first */
    held?: boolean
    jobId?: string
    change?: SentChange
    /** The revision it was sent with */
    base?: number
}
export type SaveEnd =
    | {
          saved: true
          message: string
          /** The section's revision after it, and how many changes it made to get there */
          revision?: number
          changes?: number
          /** The revision it was built on, when that is newer than the one its form knew */
          base?: number
          /** What went wrong although the settings are saved */
          problem?: string | undefined
      }
    | {
          saved: false
          error?: string
          /** What to do about it */
          advice?: string
          message?: ReactNode
      }
type Ended = (save: PendingSave, end: SaveEnd) => void
/** An end its form could not show, because it was not open or held the next item already */
export interface MissedEnd {
    save: PendingSave
    end: SaveEnd
}

/** How long a save waits for the page to hear about the one before it */
const CATCH_UP_MS = 1500
const noEnds: readonly MissedEnd[] = []
/** The saves on their way. They are kept above the pages, so they go on when their page is left */
function createSaveLine() {
    let saves: readonly PendingSave[] = []
    const listeners = new Set<() => void>(),
        /** The open forms, which hear how their saves end */
        forms = new Map<string, Ended>(),
        /** The revision after the last save of a lane, the one since which nobody else changed anything, and the last one that each
         *  list item or the section's own settings got from here */
        known = new Map<string, { since: number; revision: number; at: number; groups: Map<string, number> }>(),
        missed = new Map<string, readonly MissedEnd[]>()
    let refused = 0
    const set = (next: readonly PendingSave[]) => {
        saves = next
        for (const listener of [...listeners]) listener()
    }
    return {
        read: () => saves,
        listen: (listener: () => void) => {
            listeners.add(listener)
            return () => {
                listeners.delete(listener)
            }
        },
        forms,
        /** Ends the way a save goes on without its form */
        carriers: new Map<string, () => void>(),
        /** No form asks before it is left any more, since the person already agreed to sign out */
        over: false,
        /** How many saves were refused so far */
        refusals: () => refused,
        missed: (form: string) => missed.get(form) ?? noEnds,
        anyMissed: () => missed.size > 0,
        miss: (form: string, ends: readonly MissedEnd[]) => {
            if (ends.length) missed.set(form, ends)
            else if (!missed.delete(form)) return
            set([...saves])
        },
        add: (save: PendingSave) => set([...saves, save]),
        update: (save: PendingSave, change: Partial<PendingSave>) => {
            Object.assign(save, change)
            set([...saves])
        },
        /** The save of a lane whose turn it is */
        first: (lane: string) => saves.find((save) => save.lane === lane && !save.held),
        drop: (which: (save: PendingSave) => boolean) => {
            if (saves.some(which)) set(saves.filter((save) => !which(save)))
        },
        /** Ends a save. Its form hears of it when it is open, and settle takes care of the stored draft when it is not */
        end: (save: PendingSave, end: SaveEnd, settle: Ended) => {
            const from = end.saved ? (end.base ?? save.base) : undefined
            if (!end.saved) refused++
            else if (end.revision !== undefined && from !== undefined) {
                const last = known.get(save.lane),
                    alone = end.revision === from + (end.changes ?? 1)
                known.set(save.lane, {
                    since: !alone ? end.revision : last?.revision === from ? last.since : from,
                    revision: end.revision,
                    at: Date.now(),
                    groups: new Map(last?.groups).set(save.group, end.revision),
                })
            }
            saves = saves.filter((other) => other !== save)
            const hear = forms.get(save.form) ?? settle
            hear(save, end)
            set([...saves])
        },
        /** How long to wait until a page at this revision has heard of the last save */
        behind: (lane: string, revision: number) => {
            const last = known.get(lane)
            return last && revision < last.revision ? Math.max(0, last.at + CATCH_UP_MS - Date.now()) : 0
        },
        /** Whether only saves from here moved the settings from one revision to the other */
        onlyOwn: (lane: string, from: number, to: number) => {
            const last = known.get(lane)
            return from === to || (last !== undefined && last.revision === to && from >= last.since)
        },
        /** Whether a save from here changed this list item, or the section's own settings, after that revision */
        touched: (lane: string, group: string, revision: number) =>
            (known.get(lane)?.groups.get(group) ?? 0) > revision,
    }
}

interface SaveStore {
    set: (key: string, entry: SaveEntry | undefined) => void
    subscribe: (listener: () => void) => () => void
    read: () => ReadonlyMap<string, SaveEntry>
    line: ReturnType<typeof createSaveLine>
}
export function createSaveStore(): SaveStore {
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
        line: createSaveLine(),
    }
}
const SaveContext = createContext<SaveStore | undefined>(undefined)
/** Where a form reports its unsaved edits. Without a bar around it, a form shows its own Save button */
export const useSaveStore = () => useContext(SaveContext)
// Going through the list of servers takes the whole frame away, and saves on their way must still be there afterwards
const stores = new WeakMap<ConvexReactClient, SaveStore>()
function storeOf(client: ConvexReactClient | undefined): SaveStore {
    const store = (client && stores.get(client)) ?? createSaveStore()
    if (client) stores.set(client, store)
    return store
}
/** Waits for the saves of a connection that are on their way, and says how that went */
export async function savesEnd(client: ConvexReactClient | undefined, ms: number) {
    const line = client && stores.get(client)?.line
    if (!line?.read().length) return "done"
    const before = line.refusals()
    return new Promise<"done" | "waiting" | "refused">((resolve) => {
        const finish = () => {
            clearTimeout(late)
            stop()
            const end = line.read().length ? "waiting" : line.refusals() > before ? "refused" : "done"
            // A form whose save just ended lets go of its draft with the next render
            setTimeout(() => resolve(end), 50)
        }
        const late = setTimeout(finish, ms),
            stop = line.listen(() => {
                if (!line.read().length) finish()
            })
    })
}
/** Gives up what is not saved, for someone who was asked and leaves anyway */
export function giveUpSaves(client: ConvexReactClient | undefined) {
    const line = client && stores.get(client)?.line
    if (!line) return
    line.over = true
    line.drop(() => true)
}
export function SaveBarProvider({ children }: { children: ReactNode }) {
    const client = useMemberSearch()?.client,
        store = useMemo(() => storeOf(client), [client])
    // Closing the tab would cut off a save whose page was left
    useEffect(() => {
        const listener = (event: BeforeUnloadEvent) => {
            if (!store.line.read().length) return
            event.preventDefault()
            event.returnValue = ""
        }
        window.addEventListener("beforeunload", listener)
        return () => window.removeEventListener("beforeunload", listener)
    }, [store])
    return <SaveContext.Provider value={store}>{children}</SaveContext.Provider>
}
const nothing: ReadonlyMap<string, SaveEntry> = new Map()
const none: readonly PendingSave[] = []

/** A section as a save sees it: The revision of its settings, the changes the bot still works on and the settings themselves */
export interface LiveSettings {
    configRevision: number
    jobs: readonly SettingsJob[]
    data?: unknown
}
/** Hears a family's live settings without its page, for a save that goes on after the page was left */
export function followFamily<Remote = LiveSettings>(
    { client, sessionToken, serverId }: MemberSearch,
    family: DashboardConfigurationFamily,
    hear: (remote: Remote) => void,
    failed?: () => void,
) {
    return follow(
        client.watchQuery(dashboardApi.configurationSnapshot, { sessionToken, serverId, family }),
        (remote) => hear(remote as Remote),
        failed,
    )
}
function follow<T>(
    watch: { localQueryResult: () => T | undefined; onUpdate: (listener: () => void) => () => void },
    hear: (view: T) => void,
    failed?: () => void,
) {
    const look = () => {
        let view: T | undefined
        try {
            view = watch.localQueryResult()
        } catch {
            return failed?.()
        }
        if (view) hear(view)
    }
    const stop = watch.onUpdate(look)
    look()
    return stop
}
/** The family of a section that has another name */
const families: Partial<Record<string, DashboardConfigurationFamily>> = {
    general: "nickname",
    custom: "responses",
    auto: "responses",
    freegames: "feeds",
    reports: "moderation",
}
export function followSection(
    connection: MemberSearch,
    section: string,
    hear: (live: LiveSettings) => void,
    failed: () => void,
) {
    const { client, sessionToken, serverId } = connection
    if (section === "reaction" || section === "autorole" || section === "verification")
        return follow(
            client.watchQuery(dashboardApi.roles, { sessionToken, serverId }),
            ({ roles }) => hear({ configRevision: roles.revision, jobs: roles.jobs }),
            failed,
        )
    if (section === "logs")
        return follow(
            client.watchQuery(dashboardApi.metadataSnapshot, { sessionToken, serverId }),
            ({ settings, jobs }) => hear({ configRevision: settings.configRevision, jobs }),
            failed,
        )
    return followFamily(connection, families[section] ?? (section as DashboardConfigurationFamily), hear, failed)
}

const SAVED_MS = 1800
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
    const entries = useSyncExternalStore(store.subscribe, store.read, () => nothing),
        line = useSyncExternalStore(store.line.listen, store.line.read, () => none)
    const list = [...entries].filter(([, entry]) => !entry.auto || entry.stuck)
    const [review, setReview] = useState(false)
    const [asking, setAsking] = useState<"page" | "all">()
    const [saved, setSaved] = useState(false)
    const bar = useRef<HTMLElement>(null)

    // Says when everything that was on its way is saved, and leads to a form whose save was refused
    const sent = useRef<readonly string[]>([])
    useEffect(() => {
        const before = sent.current
        // The page can show the result a moment before the save ends
        if (before.length && !list.length && line.length) return
        sent.current = list.filter(([, entry]) => entry.busy).map(([key]) => key)
        const refused = before.find((key) => entries.get(key)?.stuck)
        if (refused) entries.get(refused)!.reveal()
        else if (before.length && !list.length && !store.line.anyMissed()) setSaved(true)
    }, [entries, line])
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
        sent.current = []
    }, [section, store])

    const open = list.filter(([, entry]) => !entry.busy)
    const savable = open.filter(([, entry]) => entry.ready)
    // A started create form on this page has a button of its own and needs no word here
    const away = drafts.filter((draft) => draft.section !== section),
        elsewhere = away.filter((draft) => !line.some((save) => save.form === draft.id))
    const saving = open.length < list.length || elsewhere.length < away.length
    const save = () => {
        setAsking(undefined)
        setSaved(false)
        // The first form with a missing or wrong field shows it, and keeps the ones after it from being sent
        savable.every(([, entry]) => entry.submit())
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

    const show = list.length > 0 || away.length > 0 || saved
    const presence = useAnimatedMount(show, 220)
    // At large text sizes the fixed bar can cover the focused field or the end of its picker
    useEffect(() => {
        const element = bar.current
        const shell = element?.closest<HTMLElement>(".shell")
        if (!element || !shell || typeof ResizeObserver === "undefined") return
        const keepInView = () => {
            shell.style.setProperty("--save-height", element.offsetHeight + "px")
            const field = document.activeElement
            if (!field?.matches("main input, main textarea, main select") || !shell.contains(field)) return
            const top = shell.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0
            const menu = field.closest(".search-picker")?.querySelector(".picker-results-inner")
            const bottom = (menu ?? field).getBoundingClientRect().bottom
            const room = field.getBoundingClientRect().top - top - 8
            const covered = bottom - element.offsetTop + 12
            if (room > 0 && covered > 0) window.scrollBy(0, Math.min(room, covered))
        }
        const observer = new ResizeObserver(keepInView)
        observer.observe(element)
        shell.addEventListener("focusin", keepInView)
        return () => {
            observer.disconnect()
            shell.removeEventListener("focusin", keepInView)
            shell.style.removeProperty("--save-height")
        }
    }, [presence.mounted])
    // The list names every changed field, so the headline counts them too. A form that only conflicts still counts
    const count = open.reduce((sum, [, entry]) => sum + Math.max(1, entry.changes.length), 0),
        pages = new Set(elsewhere.map((draft) => draft.section)).size
    const temporary = drafts.some((draft) => draft.temporary)
    const stuck = list.some(([, entry]) => entry.stuck)
    const headline = useMemo(() => {
        if (count) return count === 1 ? "1 unsaved change" : `${count} unsaved changes`
        if (saving) return "Saving…"
        if (saved) return "Saved"
        return `Unsaved changes on ${pages} other page${pages === 1 ? "" : "s"}`
    }, [saving, count, saved, pages])
    // The words stay as they were while the bar goes away
    const said = useRef(headline)
    if (show) said.current = headline
    const listed = list.length > 0 || elsewhere.length > 0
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
            {review && listed && (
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
                                store.line.drop((save) => save.state === "next")
                                discardAll()
                            }}
                        >
                            {asking === "all" ? "Really discard everything?" : "Discard everything"}
                        </button>
                    )}
                </div>
            )}
            {list.some(([, entry]) => entry.problem) && (
                <div className="save-problems" role="alert">
                    {list.map(
                        ([key, entry]) =>
                            entry.problem && (
                                <p key={key} className="notice error">
                                    {entry.problem}
                                </p>
                            ),
                    )}
                </div>
            )}
            {/* With changes on other pages only, there is nothing here to save or discard */}
            <div className="save-bar-row" data-elsewhere={(!list.length && !stuck && !saved) || undefined}>
                <button
                    type="button"
                    className="save-bar-text"
                    aria-expanded={review}
                    disabled={!listed}
                    onClick={() => setReview(!review)}
                >
                    <span className="save-bar-dot" aria-hidden="true" />
                    <span className="save-bar-lines">
                        <strong role="status">{said.current}</strong>
                        <small>
                            {temporary
                                ? "Some edits are lost if you leave this page"
                                : stuck
                                  ? "One form needs a look"
                                  : listed
                                    ? review
                                        ? "Hide what changed"
                                        : "Show what changed"
                                    : ""}
                        </small>
                    </span>
                </button>
                <button
                    type="button"
                    aria-hidden={!list.length || undefined}
                    className={asking === "page" ? "danger-button" : "quiet"}
                    disabled={!count}
                    onClick={() => {
                        if (asking !== "page") return setAsking("page")
                        setAsking(undefined)
                        for (const [, entry] of open) entry.discard()
                    }}
                >
                    <span className="action-size" aria-hidden="true">
                        Really discard?
                    </span>
                    <span className="action-label">{asking === "page" ? "Really discard?" : "Discard"}</span>
                </button>
                <button
                    type="button"
                    aria-hidden={!list.length || undefined}
                    className="save-bar-save"
                    data-saving={saving ? "true" : undefined}
                    disabled={!savable.length}
                    onClick={save}
                >
                    <span className="action-size" aria-hidden="true">
                        Save 99
                    </span>
                    <span className="action-label">{count > 1 ? `Save ${count}` : "Save"}</span>
                </button>
            </div>
        </aside>
    )
}
