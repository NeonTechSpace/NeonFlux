import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react"

/** Tab storage is best effort. Only mounted forms can retain an edit that did not fit */
interface DraftScope {
    userId: string
    serverId: string
    section: string
    serverName?: string
    target?: string | undefined
}
const DraftContext = createContext<DraftScope | undefined>(undefined)
export const DraftScopeProvider = DraftContext.Provider
export const useDraftScope = () => useContext(DraftContext)
/** The member view has no save bar and no settings forms. Its pages keep only the texts a member writes */
const MemberDraftContext = createContext<DraftScope | undefined>(undefined)
export const MemberDraftScopeProvider = MemberDraftContext.Provider
/** Where a page that members and managers share keeps its texts */
export function useTextScope() {
    const member = useContext(MemberDraftContext)
    return useDraftScope() ?? member
}

const PREFIX = "neonflux.draft.v1:"
// Bounds for one tab: The newest drafts win, and an oversized draft stays in memory only
export const MAX_DRAFTS = 50
const MAX_DRAFT_LENGTH = 100_000
function storage(): Storage | undefined {
    try {
        return typeof window === "undefined" ? undefined : window.sessionStorage
    } catch {
        return undefined
    }
}
/** What a form is known by across pages, servers and accounts */
export const storageKey = (scope: Pick<DraftScope, "userId" | "serverId" | "section">, form: string) =>
    PREFIX + JSON.stringify([scope.userId, scope.serverId, scope.section, form])
function entries(store: Storage) {
    const found: Array<{ key: string; scope: [string, string, string, string]; at: number }> = []
    try {
        for (let index = 0; index < store.length; index++) {
            const key = store.key(index)
            if (!key?.startsWith(PREFIX)) continue
            try {
                const scope = JSON.parse(key.slice(PREFIX.length)) as [string, string, string, string],
                    at = Number((JSON.parse(store.getItem(key) ?? "{}") as { at?: unknown }).at)
                if (!Array.isArray(scope) || scope.length !== 4 || !scope.every((part) => typeof part === "string"))
                    continue
                found.push({ key, scope, at: Number.isFinite(at) ? at : 0 })
            } catch {
                found.push({ key, scope: ["", "", "", ""], at: 0 })
            }
        }
    } catch {
        return []
    }
    return found
}

// Listeners hear when a draft starts or ends, not about every keystroke, so section badges update without rerendering forms
const listeners = new Set<() => void>()
let version = 0
const changed = () => {
    version++
    listeners.forEach((listener) => listener())
}
const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}

export function readDraft<T>(scope: DraftScope, form: string): T | undefined {
    try {
        const raw = storage()?.getItem(storageKey(scope, form))
        return raw ? (JSON.parse(raw) as { value: T }).value : undefined
    } catch {
        return undefined
    }
}
interface DraftReview {
    title: string
    status?: "Waiting for bot" | "Save failed" | "Conflict" | undefined
    toggles?: string[] | undefined
}
export interface DraftForm extends DraftReview {
    /** Its storageKey */
    id: string
    section: string
    form: string
    temporary: boolean
}

// Keep metadata only while a form is mounted. A quota failure or eviction must never
// make a still-editable form disappear from Review, or silently promise it will survive.
const mounted = new Map<string, DraftForm | undefined>()
export function useDraftRegistration(scope: DraftScope | undefined, form: string) {
    const key = scope && storageKey(scope, form)
    useEffect(() => {
        if (!key) return
        mounted.set(key, undefined)
        return () => {
            const temporary = mounted.get(key)?.temporary
            mounted.delete(key)
            if (temporary) changed()
        }
    }, [key])
}

export function hasTemporaryDraft() {
    return [...mounted.values()].some((entry) => entry?.temporary)
}
/** Whether anything in this tab is unsaved, on any page and server */
export function hasAnyDraft() {
    const store = storage()
    return [...mounted.values()].some(Boolean) || (store !== undefined && entries(store).length > 0)
}

export function writeDraft(scope: DraftScope, form: string, value: unknown, review?: DraftReview) {
    const store = storage(),
        key = storageKey(scope, form)
    const previous = mounted.get(key)
    let stored = false,
        existed = false,
        evicted = false
    try {
        if (store) {
            existed = store.getItem(key) !== null
            const raw = JSON.stringify({ at: Date.now(), value, review })
            if (raw.length <= MAX_DRAFT_LENGTH) {
                store.setItem(key, raw)
                stored = true
                // Keep this write first even when several forms change in the same millisecond
                const others = entries(store)
                    .filter((entry) => entry.key !== key)
                    .sort((a, b) => a.at - b.at)
                for (const old of others.slice(0, Math.max(0, others.length - MAX_DRAFTS + 1))) {
                    store.removeItem(old.key)
                    const entry = mounted.get(old.key)
                    if (entry) mounted.set(old.key, { ...entry, temporary: true })
                    evicted = true
                }
            } else store.removeItem(key)
        }
    } catch {
        if (!stored) {
            try {
                store?.removeItem(key)
            } catch {}
        }
    }
    const next = { id: key, section: scope.section, form, temporary: !stored, title: form, ...review }
    if (mounted.has(key)) mounted.set(key, next)
    if (existed !== stored || evicted || (mounted.has(key) && JSON.stringify(previous) !== JSON.stringify(next)))
        changed()
}
/** Changes a stored draft whose form is not on the page. It keeps what the draft is called and ends when nothing is left of it */
export function updateDraft<T>(
    scope: DraftScope,
    form: string,
    change: (value: T) => T | undefined,
    status?: DraftReview["status"],
) {
    const value = readDraft<T>(scope, form)
    if (value === undefined) return
    const next = change(value),
        review = storedReview(storage()!, storageKey(scope, form))
    if (next === undefined) clearDraft(scope, form)
    else writeDraft(scope, form, next, { title: form, ...review, status })
}
export function clearDraft(scope: DraftScope, form: string) {
    const store = storage(),
        key = storageKey(scope, form)
    const previous = mounted.get(key)
    if (previous) mounted.set(key, undefined)
    let removed = false
    try {
        if (store && store.getItem(key) !== null) {
            store.removeItem(key)
            removed = true
        }
    } catch {}
    if (previous || removed) changed()
}
/** Signing out removes every draft in this tab */
export function clearAllDrafts() {
    const store = storage()
    mounted.clear()
    if (store) for (const entry of entries(store)) store.removeItem(entry.key)
    changed()
}
/** Discards every stored draft belonging to one user and server in this tab */
export function clearServerDrafts(userId: string, serverId: string) {
    const store = storage()
    const prefix = PREFIX + JSON.stringify([userId, serverId]).slice(0, -1) + ","
    for (const key of mounted.keys()) if (key.startsWith(prefix)) mounted.set(key, undefined)
    if (store) for (const entry of entries(store)) if (entry.key.startsWith(prefix)) store.removeItem(entry.key)
    changed()
}
/** Whether one form of the open section holds a stored draft */
export const hasDraft = (scope: DraftScope | undefined, form: string) =>
    Boolean(scope) && readDraft(scope!, form) !== undefined
/** The stored name of a form that belongs to one row of a list, so the row can tell whether any of its forms holds a draft */
export const rowForm = (row: string, form: string) => `${row}\n${form}`
const rowDrafts = (store: Storage, scope: DraftScope, row: string) =>
    entries(store).filter(
        (entry) =>
            entry.scope[0] === scope.userId &&
            entry.scope[1] === scope.serverId &&
            entry.scope[2] === scope.section &&
            entry.scope[3].startsWith(rowForm(row, "")),
    )
export function hasRowDraft(scope: DraftScope | undefined, row: string): boolean {
    const store = storage()
    if (!scope) return false
    for (const [key, entry] of mounted)
        if (entry?.form.startsWith(rowForm(row, "")) && key === storageKey(scope, entry.form)) return true
    return Boolean(store && rowDrafts(store, scope, row).length)
}
/** Removes the drafts of every form of one row */
export function clearRowDrafts(scope: DraftScope, row: string) {
    const store = storage(),
        found = store ? rowDrafts(store, scope, row) : []
    let cleared = false
    for (const [key, entry] of mounted)
        if (entry?.form.startsWith(rowForm(row, "")) && key === storageKey(scope, entry.form)) {
            mounted.set(key, undefined)
            cleared = true
        }
    if (!found.length && !cleared) return
    for (const entry of found) store!.removeItem(entry.key)
    changed()
}
/** Changes whenever a draft starts or ends, so a component can look at the stored drafts again */
export const useDraftVersion = () =>
    useSyncExternalStore(
        subscribe,
        () => version,
        () => 0,
    )
function storedReview(store: Storage, key: string): DraftReview | undefined {
    try {
        const { review } = JSON.parse(store.getItem(key) ?? "{}") as { review?: DraftReview }
        if (typeof review?.title !== "string") return
        return {
            title: review.title,
            status: typeof review.status === "string" ? review.status : undefined,
            toggles: Array.isArray(review.toggles)
                ? review.toggles.filter((value) => typeof value === "string")
                : undefined,
        }
    } catch {
        return
    }
}

export function useDraftForms(userId: string, serverId: string) {
    const revision = useSyncExternalStore(
        subscribe,
        () => version,
        () => -1,
    )
    return useMemo(() => {
        const forms = new Map<string, DraftForm>()
        if (revision < 0 || !userId || !serverId) return []
        const store = storage()
        if (store)
            for (const {
                key,
                scope: [user, server, section, form],
            } of entries(store)) {
                if (user !== userId || server !== serverId) continue
                const review = storedReview(store, key)
                forms.set(key, { id: key, section, form, temporary: false, title: "", ...review })
            }
        for (const [key, entry] of mounted) {
            if (entry && key === storageKey({ userId, serverId, section: entry.section }, entry.form))
                forms.set(key, entry)
        }
        // The structure editor saves the baseline and the edits separately for one change
        const base = storageKey({ userId, serverId, section: "structure" }, "base")
        const layout = forms.get(storageKey({ userId, serverId, section: "structure" }, "draft"))
        if (layout && forms.get(base)?.temporary)
            forms.set(storageKey({ userId, serverId, section: "structure" }, "draft"), { ...layout, temporary: true })
        forms.delete(base)
        return [...forms.values()].sort(
            (a, b) =>
                a.section.localeCompare(b.section) || a.title.localeCompare(b.title) || a.form.localeCompare(b.form),
        )
    }, [revision, userId, serverId])
}

/** A stored draft for state outside SettingsForm. restored reports a draft found when the component mounted */
export function useStoredDraft<T>(
    form: string,
    initial: T,
    title = "Server structure",
): { value: T; set: (value: T) => void; clear: () => void; forget: () => void; restored: boolean } {
    const scope = useTextScope()
    useDraftRegistration(scope, form)
    const [state, setState] = useState(() => {
        const stored = scope ? readDraft<T>(scope, form) : undefined
        return { value: stored ?? initial, restored: stored !== undefined }
    })
    const set = useCallback(
        (value: T) => {
            setState((current) => ({ ...current, value }))
            if (scope) writeDraft(scope, form, value, { title })
        },
        [scope, form, title],
    )
    const clear = useCallback(() => {
        setState({ value: initial, restored: false })
        if (scope) clearDraft(scope, form)
    }, [scope, form])
    // Keeps the shown value but stops storing it, for a draft that was just sent
    const forget = useCallback(() => {
        setState((current) => ({ ...current, restored: false }))
        if (scope) clearDraft(scope, form)
    }, [scope, form])
    return { ...state, set, clear, forget }
}
