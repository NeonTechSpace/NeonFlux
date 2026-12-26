import { createContext, useContext, useEffect, useReducer, useRef, useState } from "react"
import type { ReactNode } from "react"
import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import { createPortal } from "react-dom"
import type {
    DashboardSaveResult,
    FieldChangeSource,
    FieldConflictDetail,
    FieldRevisionMeta,
} from "@neonflux/backend/dashboard-contracts"
import { clearDraft, readDraft, rowForm, useDraftRegistration, useDraftScope, writeDraft } from "./drafts"
import { dashboardHref, isSectionId, sectionNames } from "./dashboard-location"
import { useEditingPresenceReporter } from "./editing-presence"
import { jobWording } from "./job-status"
import { NamesContext, useNamed } from "./mentions"
import { canAnimateUi, useAnimatedMount } from "./neonflux-art"
import { requestError } from "./request-error"
import { useSaveStore } from "./save-bar"

export { NamesContext }
export type { FieldChangeSource, FieldRevisionMeta }
export type FormValues = Record<string, string | boolean>
type Values = FormValues
export class FormInputError extends Error {}
export type FormSaveResult = DashboardSaveResult | { queued: true; jobId: string; revision: number }
export interface FieldConflict {
    key: string
    base: string | boolean | undefined
    local: string | boolean | undefined
    remote: string | boolean | undefined
    aba?: boolean
    meta?: FieldRevisionMeta
}
export interface FormSaveMeta {
    baseRevision: number
    baseValues: Values
    dirtyKeys: ReadonlySet<string>
    baseFieldRevs: Readonly<Record<string, number>>
}
interface SettingsJob {
    id: string
    state: "queued" | "configured" | "applied" | "failed" | "conflict"
    error?: string
    conflictKeys?: readonly string[]
    /** The settings were saved even though the job failed */
    saved?: true
    /** It can go on for a long time and holds up no other change, such as roles being taken back from many members */
    background?: boolean
}
/** A form's view of the server. revision is the section's shared configuration revision. values are the server's values of
 *  the form's own fields, and context is anything else the save is based on, such as the version of the item a removal confirms */
export interface Snapshot {
    revision: number
    values: Values
    context?: unknown
    fieldMeta?: Record<string, FieldRevisionMeta>
}
interface Draft {
    /** True once the form has hydrated against a live (fresh) snapshot */
    hydrated: boolean
    base: Snapshot
    current: Snapshot
    values: Values
    /** Keys explicitly modified by the user relative to base */
    dirtyKeys: Set<string>
    /** Per-key base revision for ABA detection after partial auto-merge rebases */
    baseFieldRevs: Record<string, number>
    /** Unresolved same-field collisions */
    conflicts: Record<string, FieldConflict>
    /** True when snapshot.context changed while the form held local edits */
    contextConflict: boolean
    /** Subtle notice listing untouched keys that auto-merged from remote changes */
    autoMergedKeys: string[]
}
interface StoredDraft {
    base: Snapshot
    values: Values
    dirtyKeys?: string[]
    baseFieldRevs?: Record<string, number>
    queued?: { id: string; values: Values }
}
type Event =
    | { type: "remote"; snapshot: Snapshot }
    | { type: "sync-stale"; snapshot: Snapshot; stored?: StoredDraft | undefined }
    | { type: "hydrate"; snapshot: Snapshot; stored?: StoredDraft | undefined }
    | { type: "edit"; key: string; value: string | boolean }
    | { type: "resolve"; key: string; choice: "local" | "remote" }
    | { type: "dismiss-merged" }
    | { type: "reload" }
    | { type: "review" }
    | { type: "saved"; snapshot: Snapshot }

function equal(a: Values, b: Values): boolean {
    return JSON.stringify(a) === JSON.stringify(b)
}
/** The place in the page header that holds a feature's on and off switch, while a page with a header is open */
export const PowerSlotContext = createContext<HTMLElement | null>(null)

/** Provides live freshness from configuration section queries to nested settings forms when no explicit fresh prop is passed */
export const ConfigurationFreshContext = createContext<boolean>(true)

// Whether two snapshots agree on everything this form edits or depends on. The section revision is not compared
function same(a: Snapshot, b: Snapshot): boolean {
    return equal(a.values, b.values) && JSON.stringify(a.context) === JSON.stringify(b.context)
}
function sameSnapshot(a: Snapshot, b: Snapshot): boolean {
    return a.revision === b.revision && same(a, b) && JSON.stringify(a.fieldMeta) === JSON.stringify(b.fieldMeta)
}
function initialBaseFieldRevs(snapshot: Snapshot): Record<string, number> {
    const revs: Record<string, number> = {}
    for (const key of Object.keys(snapshot.values)) {
        revs[key] = snapshot.fieldMeta?.[key]?.rev ?? snapshot.revision
    }
    return revs
}
function cleanDraft(snapshot: Snapshot, hydrated = true): Draft {
    return {
        hydrated,
        base: snapshot,
        current: snapshot,
        values: snapshot.values,
        dirtyKeys: new Set(),
        baseFieldRevs: initialBaseFieldRevs(snapshot),
        conflicts: {},
        contextConflict: false,
        autoMergedKeys: [],
    }
}
const VOLATILE_CONFIRM_KEYS = new Set(["confirm", "confirmText"])
const QUEUED_JOB_SAFETY_TIMEOUT_MS = 135_000
function stripConfirmKeys(values: Values): Values {
    const stripped: Values = {}
    for (const [key, value] of Object.entries(values)) {
        if (!VOLATILE_CONFIRM_KEYS.has(key)) stripped[key] = value
    }
    return stripped
}
function stripConfirmRevs(revs?: Record<string, number>): Record<string, number> | undefined {
    if (!revs) return undefined
    const stripped: Record<string, number> = {}
    for (const [key, value] of Object.entries(revs)) {
        if (!VOLATILE_CONFIRM_KEYS.has(key)) stripped[key] = value
    }
    return stripped
}
function draftFromStored(stored: StoredDraft, live: Snapshot, hydrated = true): Draft {
    const derivedDirty = (
        stored.dirtyKeys ?? Object.keys(stored.values).filter((key) => stored.values[key] !== stored.base.values[key])
    ).filter((key) => !VOLATILE_CONFIRM_KEYS.has(key))
    const baseState: Draft = {
        hydrated,
        base: stored.base,
        current: stored.base,
        values: stored.values,
        dirtyKeys: new Set(derivedDirty),
        baseFieldRevs: { ...initialBaseFieldRevs(stored.base), ...stored.baseFieldRevs },
        conflicts: {},
        contextConflict: false,
        autoMergedKeys: [],
    }
    const merged = reducer(baseState, { type: "remote", snapshot: live })
    return { ...merged, hydrated }
}
function reducer(state: Draft, event: Event): Draft {
    if (event.type === "sync-stale")
        return event.stored ? draftFromStored(event.stored, event.snapshot, false) : cleanDraft(event.snapshot, false)
    if (event.type === "hydrate")
        return event.stored ? draftFromStored(event.stored, event.snapshot, true) : cleanDraft(event.snapshot, true)
    if (event.type === "dismiss-merged") return { ...state, autoMergedKeys: [] }
    if (event.type === "edit") {
        const nextValues = { ...state.values, [event.key]: event.value }
        const nextDirty = new Set(state.dirtyKeys)
        if (event.value === state.base.values[event.key] && !state.conflicts[event.key]) nextDirty.delete(event.key)
        else nextDirty.add(event.key)
        const nextConflicts = { ...state.conflicts }
        const existingConflict = nextConflicts[event.key]
        if (existingConflict) nextConflicts[event.key] = { ...existingConflict, local: event.value }
        return {
            ...state,
            values: nextValues,
            dirtyKeys: nextDirty,
            conflicts: nextConflicts,
        }
    }
    if (event.type === "resolve") {
        const conflict = state.conflicts[event.key]
        if (!conflict) return state
        const nextConflicts = { ...state.conflicts }
        delete nextConflicts[event.key]
        const nextValues = { ...state.values }
        const nextBaseValues = { ...state.base.values }
        const nextDirty = new Set(state.dirtyKeys)
        const nextBaseFieldRevs = { ...state.baseFieldRevs }
        const remoteVal = state.current.values[event.key]
        nextBaseFieldRevs[event.key] = state.current.fieldMeta?.[event.key]?.rev ?? state.current.revision
        if (remoteVal !== undefined) nextBaseValues[event.key] = remoteVal
        if (event.choice === "remote") {
            if (remoteVal !== undefined) nextValues[event.key] = remoteVal
            nextDirty.delete(event.key)
        } else if (nextValues[event.key] === remoteVal && !conflict.aba) {
            nextDirty.delete(event.key)
        } else {
            nextDirty.add(event.key)
        }
        const resolvedAll = Object.keys(nextConflicts).length === 0 && !state.contextConflict
        return {
            ...state,
            base: resolvedAll
                ? { ...state.current, values: nextBaseValues }
                : { ...state.base, values: nextBaseValues },
            values: nextValues,
            dirtyKeys: nextDirty,
            baseFieldRevs: nextBaseFieldRevs,
            conflicts: nextConflicts,
        }
    }
    if (event.type === "reload") return cleanDraft(state.current)
    if (event.type === "review") {
        const nextValues: Values = { ...state.current.values }
        const nextDirty = new Set<string>()
        // Preserve untouched remote fields while keeping only fields the user edited
        for (const key of Object.keys(state.current.values)) {
            if (state.dirtyKeys.has(key) && state.values[key] !== undefined) {
                nextValues[key] = state.values[key]
                if (nextValues[key] !== state.current.values[key]) nextDirty.add(key)
            }
        }
        return {
            hydrated: true,
            base: state.current,
            current: state.current,
            values: nextValues,
            dirtyKeys: nextDirty,
            baseFieldRevs: initialBaseFieldRevs(state.current),
            conflicts: {},
            contextConflict: false,
            autoMergedKeys: [],
        }
    }
    if (event.type === "saved") {
        const latest = state.current.revision > event.snapshot.revision ? state.current : event.snapshot
        return cleanDraft(latest)
    }
    const next = event.snapshot
    if (next.revision < state.current.revision) return state
    if (next.revision === state.current.revision) {
        if (same(next, state.current) && JSON.stringify(next.fieldMeta) === JSON.stringify(state.current.fieldMeta))
            return state
        // A clean form adopts same-revision enrichment, while a dirty form flags context changes so stale confirmations never pass
        if (state.dirtyKeys.size === 0 && Object.keys(state.conflicts).length === 0 && !state.contextConflict)
            return cleanDraft(next)
        if (JSON.stringify(next.context) !== JSON.stringify(state.base.context)) {
            return {
                ...state,
                current: next,
                contextConflict: true,
            }
        }
        return state
    }
    // A clean draft follows the server
    if (state.dirtyKeys.size === 0 && Object.keys(state.conflicts).length === 0 && !state.contextConflict)
        return cleanDraft(next)

    const contextChanged = state.contextConflict || JSON.stringify(next.context) !== JSON.stringify(state.base.context)
    const mergedValues: Values = {}
    const mergedBaseValues: Values = {}
    const nextDirty = new Set<string>()
    const nextBaseFieldRevs: Record<string, number> = { ...state.baseFieldRevs }
    const nextConflicts: Record<string, FieldConflict> = {}
    const autoMerged = [...state.autoMergedKeys]

    for (const key of Object.keys(next.values)) {
        const localVal = state.values[key]
        const baseVal = state.base.values[key]
        const remoteVal = next.values[key]!
        const localChanged = state.dirtyKeys.has(key)
        const remoteValueChanged = remoteVal !== baseVal
        const fieldMeta = next.fieldMeta?.[key]
        const baseRev = state.baseFieldRevs[key] ?? state.base.revision
        const remoteAbaChanged = !remoteValueChanged && fieldMeta !== undefined && fieldMeta.rev > baseRev

        if (!localChanged) {
            mergedValues[key] = remoteVal
            mergedBaseValues[key] = remoteVal
            nextBaseFieldRevs[key] = fieldMeta?.rev ?? next.revision
            if (remoteValueChanged && !autoMerged.includes(key)) autoMerged.push(key)
            continue
        }

        // User modified this field
        if (!remoteValueChanged && !remoteAbaChanged) {
            mergedValues[key] = localVal ?? remoteVal
            mergedBaseValues[key] = baseVal ?? remoteVal
            nextBaseFieldRevs[key] = baseRev
            nextDirty.add(key)
            const priorConflict = state.conflicts[key]
            if (priorConflict && (remoteVal !== localVal || priorConflict.aba)) {
                nextConflicts[key] = priorConflict
            }
            continue
        }

        // Both sides moved to the same value without an ABA toggle
        if (remoteVal === localVal && !remoteAbaChanged) {
            mergedValues[key] = remoteVal
            mergedBaseValues[key] = remoteVal
            nextBaseFieldRevs[key] = fieldMeta?.rev ?? next.revision
            continue
        }

        // Same-field collision or ABA toggle
        mergedValues[key] = localVal ?? remoteVal
        mergedBaseValues[key] = baseVal ?? remoteVal
        nextBaseFieldRevs[key] = baseRev
        nextDirty.add(key)
        nextConflicts[key] = {
            key,
            base: baseVal,
            local: localVal,
            remote: remoteVal,
            aba: !remoteValueChanged && remoteAbaChanged,
            ...(fieldMeta ? { meta: fieldMeta } : {}),
        }
    }

    // Converged cleanly onto the latest server snapshot
    if (nextDirty.size === 0 && !contextChanged && Object.keys(nextConflicts).length === 0) return cleanDraft(next)

    const hasConflicts = Object.keys(nextConflicts).length > 0 || contextChanged
    if (!hasConflicts) {
        return {
            hydrated: true,
            base: { ...next, values: mergedBaseValues },
            current: next,
            values: mergedValues,
            dirtyKeys: nextDirty,
            baseFieldRevs: nextBaseFieldRevs,
            conflicts: {},
            contextConflict: false,
            autoMergedKeys: autoMerged,
        }
    }
    return {
        hydrated: true,
        base: { ...state.base, values: mergedBaseValues },
        current: next,
        values: mergedValues,
        dirtyKeys: nextDirty,
        baseFieldRevs: nextBaseFieldRevs,
        conflicts: nextConflicts,
        contextConflict: contextChanged,
        autoMergedKeys: autoMerged,
    }
}

export interface SettingsFormProps {
    title: string
    description: string
    snapshot: Snapshot
    connected: boolean
    /** False while a cached live query snapshot is waiting for its first fresh subscription update */
    fresh?: boolean | undefined
    /** Optional human-readable field labels for conflict pickers and auto-merge notices */
    fieldLabels?: Record<string, string>
    /** What stored choices and amounts are called on the page, for the list of unsaved changes */
    fieldWords?: FieldWords | undefined
    save: (values: Values, expectedRevision: number, meta: FormSaveMeta) => Promise<FormSaveResult>
    fields: (values: Values, edit: (key: string, value: string | boolean) => void, disabled: boolean) => ReactNode
    jobs?: SettingsJob[]
    resetAfterApplied?: boolean
    submitLabel?: string
    /** Lets a valid form that has not changed be submitted, for an action whose snapshot is already what to send */
    submitUnchanged?: boolean
    /** Names the stored draft within its section. Defaults to the title, so set it when the title can change */
    draftKey?: string
    /** Whether unsaved edits persist in session storage across reloads. Defaults to true */
    persistDraft?: boolean
    /** The list row the form belongs to, which stays in view after its removal while one of its forms holds a draft */
    row?: string
    /** Optional editing-state callback for active presence reporting */
    onActivityChange?: (activity: { dirty: boolean; focused: boolean }) => void
    /** Omits the sheet and visually hides the heading when embedded inside another card */
    embedded?: boolean | undefined
    /** The form holds one yes or no value, which turns the feature on. It shows as a switch in the page header and saves at once */
    power?: boolean | undefined
    /** A yes or no value among others that saves at once when nothing else is changed, as a form of its own would */
    instantField?: string | undefined
    /** Said on the page while the power switch is off, with a button that turns it on */
    powerWaiting?: string | false | undefined
}
/** Opens every folded group around a form, moves focus to it and scrolls it into view */
export function reveal(form: HTMLElement | null) {
    if (!form) return
    for (let fold = form.closest("details"); fold; fold = fold.parentElement?.closest("details") ?? null)
        fold.open = true
    form.focus({ preventScroll: true })
    form.scrollIntoView?.({ block: "start" })
}
const sameKeys = (a: object, b: object) =>
    JSON.stringify(Object.keys(a).sort()) === JSON.stringify(Object.keys(b).sort())
// A stored draft is used only when it still has the form's fields, so a changed form never receives an old draft's shape
function storedDraft(value: unknown, snapshot: Snapshot): StoredDraft | undefined {
    const draft = value as StoredDraft | undefined
    if (
        !draft ||
        typeof draft !== "object" ||
        !draft.base ||
        typeof draft.base.revision !== "number" ||
        !draft.values ||
        typeof draft.values !== "object" ||
        !draft.base.values
    )
        return
    const expectedShape = stripConfirmKeys(snapshot.values)
    const draftValues = stripConfirmKeys(draft.values)
    const baseValues = stripConfirmKeys(draft.base.values)
    if (!sameKeys(draftValues, expectedShape) || !sameKeys(baseValues, expectedShape)) return
    // Re-populate volatile confirmation fields from the live snapshot so destructive forms never restore pre-armed
    const mergedValues: Values = { ...snapshot.values, ...draftValues }
    const mergedBaseValues: Values = { ...snapshot.values, ...baseValues }
    const dirtyKeys = (
        draft.dirtyKeys ?? Object.keys(mergedValues).filter((key) => mergedValues[key] !== mergedBaseValues[key])
    ).filter((key) => !VOLATILE_CONFIRM_KEYS.has(key))
    if (!dirtyKeys.length && equal(mergedValues, mergedBaseValues) && !draft.queued) return
    const baseFieldRevs = stripConfirmRevs(draft.baseFieldRevs)
    return {
        base: { ...draft.base, values: mergedBaseValues },
        values: mergedValues,
        dirtyKeys,
        ...(baseFieldRevs ? { baseFieldRevs } : {}),
        ...(draft.queued ? { queued: draft.queued } : {}),
    }
}
const usualLabels: Record<string, string> = {
    content: "Message",
    source: "Message",
    template: "Message",
    channelId: "Channel",
    channelIds: "Channels",
    roleId: "Role",
    roleIds: "Roles",
    ownerId: "Responsible admin",
}
const usualWords: FieldWords = {
    channelId: { "": "No channel" },
    roleId: { "": "No role" },
    ownerId: { "": "Nobody chosen" },
}
function fieldLabel(key: string, labels?: Record<string, string>): string {
    const label = labels?.[key] ?? usualLabels[key]
    if (label) return label
    const words = key
        .replace(/:/g, " ")
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .toLowerCase()
        .replace(/\b(xp|id|ids|dm|url)\b/g, (word) => (word === "ids" ? "IDs" : word.toUpperCase()))
    return words.replace(/^\w/, (letter) => letter.toUpperCase())
}
/** What a form's stored choices and amounts are called on its page, by field: The words themselves, or how to make them */
export type FieldWords = Readonly<
    Record<
        string,
        Readonly<Record<string, string>> | ((value: string, name: (id: string) => string) => string | undefined)
    >
>
/** All text of a message, or the name of the saved message an object stands for */
function objectText(value: object): string | undefined {
    const { content, embed, name, revision } = value as {
        content?: unknown
        embed?: PublishingContent["embed"]
        name?: unknown
        revision?: unknown
    }
    if (typeof content !== "string") return typeof name === "string" && revision !== undefined ? name : undefined
    const parts = [
        content,
        embed?.author?.name,
        embed?.title,
        embed?.description,
        ...(embed?.fields ?? []).flatMap((field) => [field.name, field.value]),
        embed?.footer?.text,
    ].filter(Boolean)
    return parts.length ? parts.join(" ") : embed ? "A message without text" : "(empty)"
}
function formatFieldValue(
    value: string | boolean | undefined,
    names?: ReadonlyMap<string, string>,
    words?: FieldWords[string],
): string {
    const said =
        value === undefined
            ? undefined
            : typeof words === "function"
              ? words(String(value), (id) => names?.get(id) ?? id)
              : words?.[String(value)]
    if (said !== undefined) return said
    if (typeof value === "boolean") return value ? "On" : "Off"
    if (value === undefined || value === "") return "(empty)"
    if ((value.startsWith("[") && value.endsWith("]")) || (value.startsWith("{") && value.endsWith("}"))) {
        try {
            const parsed: unknown = JSON.parse(value)
            if (Array.isArray(parsed)) {
                if (!parsed.length) return "(none)"
                if (parsed.some((item) => typeof item === "object"))
                    return parsed.length === 1 ? "1 entry" : `${parsed.length} entries`
                return parsed.map((item) => names?.get(String(item)) ?? String(item)).join(", ")
            }
            if (parsed && typeof parsed === "object") return objectText(parsed) ?? "Own settings"
        } catch {
            // Leave raw text when not JSON
        }
    }
    return value.replace(/\d{17,19}/g, (id) => names?.get(id) ?? id)
}
const EXCERPT = 160
/** The two sides of a change, cut to the part that differs when they are long */
function sides(from: string, to: string) {
    if (from === to) return { from, to: `${to} (details changed)` }
    if (Math.max(from.length, to.length) <= EXCERPT) return { from, to }
    let same = 0
    while (same < from.length && from[same] === to[same]) same++
    const start = same > 40 ? Math.max(0, from.lastIndexOf(" ", same - 30) + 1) : 0
    const cut = (text: string) =>
        (start ? "…" : "") + text.slice(start, start + EXCERPT) + (text.length > start + EXCERPT ? "…" : "")
    return { from: cut(from), to: cut(to) }
}
const SOURCE_LABELS: Record<FieldChangeSource, string> = {
    dashboard: "dashboard",
    chat: "chat",
    mcp: "AI access",
    preset: "preset",
    backup: "backup",
    system: "system",
}
function formatAttribution(conflict: FieldConflict): string | undefined {
    if (!conflict.meta) return conflict.aba ? "Changed and reverted elsewhere since you started" : undefined
    const who = conflict.meta.actorName ? `@${conflict.meta.actorName}` : `user ${conflict.meta.actorId}`
    const via = SOURCE_LABELS[conflict.meta.source]
    return conflict.aba ? `Changed and reverted by ${who} via ${via}` : `Changed by ${who} via ${via}`
}
function formatServerConflicts(conflicts: readonly FieldConflictDetail[], labels?: Record<string, string>): string {
    if (!conflicts.length)
        return "Settings changed before your save. Wait for the current settings, then review your draft"
    const names = conflicts.map((item) => fieldLabel(item.key, labels)).join(", ")
    return `Settings changed before your save (${names}). Wait for the current settings, then review your draft`
}

export function SettingsForm({
    title,
    description,
    snapshot,
    connected,
    fresh,
    fieldLabels,
    fieldWords,
    save,
    fields,
    jobs,
    resetAfterApplied,
    submitLabel = "Save changes",
    submitUnchanged = false,
    draftKey = title,
    persistDraft = true,
    row,
    onActivityChange,
    embedded = false,
    power = false,
    powerWaiting,
    instantField,
}: SettingsFormProps) {
    const contextFresh = useContext(ConfigurationFreshContext),
        effectiveFresh = fresh ?? contextFresh
    const scope = useDraftScope(),
        reportPresence = useEditingPresenceReporter(),
        key = row ? rowForm(row, draftKey) : draftKey,
        fieldKeys = Object.keys(snapshot.values),
        // A form that only asks to confirm an action keeps no draft, so a ticked box is never restored
        confirmOnly = fieldKeys.length > 0 && fieldKeys.every((fieldKey) => VOLATILE_CONFIRM_KEYS.has(fieldKey)),
        keepsDraft = persistDraft && !confirmOnly,
        hasConfirmField =
            ("confirm" in snapshot.values && snapshot.values.confirm === false) ||
            ("confirmText" in snapshot.values && snapshot.values.confirmText === ""),
        isDestructiveLabel = /^(remove|delete|forget|clear|reset|start lockdown|revoke|suspend)\b/i.test(submitLabel),
        destructiveAction = (confirmOnly && !/^apply\b/i.test(submitLabel)) || isDestructiveLabel,
        isCreateAction = /^(add|create|follow|grant|start|run)\b/i.test(submitLabel) && !isDestructiveLabel
    const names = useContext(NamesContext),
        named = useNamed(),
        wordsFor = (field: string) => fieldWords?.[field] ?? usualWords[field]
    const bar = useSaveStore(),
        powerSlot = useContext(PowerSlotContext),
        // Creating, confirming and sending keep a button of their own. A plain change to settings is saved from the page's bar
        inBar = Boolean(bar) && !destructiveAction && !hasConfirmField && !isCreateAction && !submitUnchanged,
        // A single yes or no value needs no second click
        instant = inBar && fieldKeys.length === 1 && typeof snapshot.values[fieldKeys[0]!] === "boolean",
        sectionRef = useRef<HTMLElement>(null),
        formRef = useRef<HTMLFormElement>(null),
        [flipped, setFlipped] = useState(false)
    useDraftRegistration(scope, key)
    const [stored] = useState(() => (scope && keepsDraft ? storedDraft(readDraft(scope, key), snapshot) : undefined))
    const [restored, setRestored] = useState(Boolean(stored))
    const [draft, dispatch] = useReducer(reducer, undefined, () =>
        stored ? draftFromStored(stored, snapshot, effectiveFresh) : cleanDraft(snapshot, effectiveFresh),
    )
    const [saving, setSaving] = useState(false),
        [focused, setFocused] = useState(false),
        [message, setMessage] = useState<ReactNode>(""),
        [error, setError] = useState(""),
        [feedback, setFeedback] = useState<"idle" | "saved" | "error" | "discarded">("idle"),
        [errorTick, setErrorTick] = useState(0)
    const savingRef = useRef(false)
    const mountedRef = useRef(true)
    const seenQueuedJobRef = useRef<string | undefined>(undefined)
    const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const triggerFeedback = (next: "saved" | "error" | "discarded") => {
        if (!mountedRef.current || !canAnimateUi()) return
        if (next === "error") setErrorTick((tick) => tick + 1)
        if (feedbackTimerRef.current !== null) clearTimeout(feedbackTimerRef.current)
        setFeedback(next)
        feedbackTimerRef.current = setTimeout(() => {
            feedbackTimerRef.current = null
            if (mountedRef.current) setFeedback("idle")
        }, 850)
    }
    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
            if (feedbackTimerRef.current !== null) clearTimeout(feedbackTimerRef.current)
        }
    }, [])
    // A change sent before the form was left keeps waiting for its result while the bot still lists it
    const [queued, setQueued] = useState<{ id: string; values: Values } | undefined>(() =>
        effectiveFresh && stored?.queued && jobs?.some((job) => job.id === stored.queued!.id)
            ? stored.queued
            : undefined,
    )
    const snapshotKey = JSON.stringify(snapshot)
    const conflictList = Object.values(draft.conflicts)
    const persistableDirtyKeys = [...draft.dirtyKeys].filter((fieldKey) => !VOLATILE_CONFIRM_KEYS.has(fieldKey))
    const dirty = !equal(draft.values, draft.base.values) || draft.dirtyKeys.size > 0,
        submittable = dirty || submitUnchanged
    useEffect(() => {
        if (!effectiveFresh) {
            if (draft.hydrated || sameSnapshot(draft.current, snapshot)) return
            const restoredDraft = scope && keepsDraft ? storedDraft(readDraft(scope, key), snapshot) : undefined
            setRestored(Boolean(restoredDraft))
            dispatch({ type: "sync-stale", snapshot, stored: restoredDraft })
            return
        }
        if (!draft.hydrated) {
            const restoredDraft = scope && keepsDraft ? storedDraft(readDraft(scope, key), snapshot) : undefined
            setRestored(Boolean(restoredDraft))
            if (restoredDraft?.queued && jobs?.some((job) => job.id === restoredDraft.queued!.id)) {
                setQueued(restoredDraft.queued)
            }
            dispatch({ type: "hydrate", snapshot, stored: restoredDraft })
            return
        }
        dispatch({ type: "remote", snapshot })
    }, [snapshotKey, effectiveFresh, draft.hydrated])
    useEffect(() => {
        if (!scope || !effectiveFresh || !draft.hydrated) return
        const persistableValues = stripConfirmKeys(draft.values)
        const persistableBaseValues = stripConfirmKeys(draft.base.values)
        const hasPersistableEdits = persistableDirtyKeys.length > 0 || !equal(persistableValues, persistableBaseValues)
        if (hasPersistableEdits && keepsDraft) {
            const persistableFieldRevs = stripConfirmRevs(draft.baseFieldRevs)
            writeDraft(
                scope,
                key,
                {
                    base: { ...draft.base, values: persistableBaseValues },
                    values: persistableValues,
                    dirtyKeys: persistableDirtyKeys,
                    ...(persistableFieldRevs ? { baseFieldRevs: persistableFieldRevs } : {}),
                    ...(queued ? { queued } : {}),
                } satisfies StoredDraft,
                {
                    title: row || title.includes(":") ? "" : title,
                    status: queued
                        ? "Waiting for bot"
                        : error
                          ? "Save failed"
                          : conflictList.length || draft.contextConflict
                            ? "Conflict"
                            : undefined,
                    toggles: row
                        ? []
                        : persistableDirtyKeys.flatMap((field) =>
                              typeof draft.values[field] === "boolean" &&
                              typeof draft.base.values[field] === "boolean" &&
                              draft.values[field] !== draft.base.values[field]
                                  ? [
                                        fieldLabel(field, fieldLabels) +
                                            " · " +
                                            formatFieldValue(draft.base.values[field], names, wordsFor(field)) +
                                            " → " +
                                            formatFieldValue(draft.values[field], names, wordsFor(field)),
                                    ]
                                  : [],
                          ),
                },
            )
        } else {
            clearDraft(scope, key)
            setRestored(false)
        }
    }, [scope, key, keepsDraft, draft, dirty, queued, effectiveFresh, error, title])
    useEffect(() => {
        const activeDirty = effectiveFresh && dirty
        const activeFocused = effectiveFresh && focused
        onActivityChange?.({ dirty: activeDirty, focused: activeFocused })
        if (reportPresence) {
            reportPresence(
                key,
                activeDirty || activeFocused ? { dirty: activeDirty, focused: activeFocused, scopeKey: title } : null,
            )
        }
    }, [onActivityChange, reportPresence, key, title, effectiveFresh, dirty, focused])
    useEffect(() => () => reportPresence?.(key, null), [reportPresence, key])
    const job = jobs?.find((value) => value.id === queued?.id)
    useEffect(() => {
        if (!queued) {
            seenQueuedJobRef.current = undefined
            return
        }
        if (job) {
            seenQueuedJobRef.current = queued.id
            if (job.state === "queued" || job.state === "configured") return
            setMessage("")
            if (job.state === "applied") {
                if (resetAfterApplied || equal(snapshot.values, queued.values)) {
                    dispatch({ type: "saved", snapshot })
                    setMessage(inBar ? "" : "Change applied")
                } else setMessage("Change applied. Review the current settings and your draft")
                triggerFeedback("saved")
            } else if (job.saved) {
                dispatch({ type: "saved", snapshot })
                setError(`Saved, but not finished: ${job.error ?? "the bot could not finish the change"}`)
                triggerFeedback("error")
            } else if (job.state === "conflict") {
                const fieldsText = job.conflictKeys?.length
                    ? ` (${job.conflictKeys.map((item) => fieldLabel(item, fieldLabels)).join(", ")})`
                    : ""
                setError(
                    `Not applied: The settings changed elsewhere before the bot applied this change${fieldsText}. Your draft has been kept. Review the current settings, then save again`,
                )
                triggerFeedback("error")
            } else {
                setError(
                    `Not applied: ${job.error ?? "The bot could not apply this change"}. Your draft has been kept. Fix the cause, then save again`,
                )
                triggerFeedback("error")
            }
            seenQueuedJobRef.current = undefined
            setQueued(undefined)
            return
        }
        // If the job was previously listed in jobs and got evicted before a terminal state, unlock the form cleanly
        if (jobs !== undefined && seenQueuedJobRef.current === queued.id) {
            seenQueuedJobRef.current = undefined
            if (equal(snapshot.values, queued.values)) {
                dispatch({ type: "saved", snapshot })
                setMessage("Change applied")
            } else {
                setMessage("The queued change is no longer listed. Check the current settings before saving again")
            }
            setQueued(undefined)
        }
    }, [job, jobs, queued, snapshotKey, resetAfterApplied])
    // A listed request always ends by itself, however long the bot works on it. This is for one that never shows up
    const listed = Boolean(job)
    useEffect(() => {
        if (!queued || listed) return
        const timer = setTimeout(() => {
            if (!mountedRef.current) return
            seenQueuedJobRef.current = undefined
            setQueued(undefined)
            setMessage(
                <>
                    It is not known whether this was applied. Look under{" "}
                    <a href={dashboardHref({ server: scope?.serverId, section: "audit" })}>{sectionNames.audit}</a>{" "}
                    before saving again
                </>,
            )
        }, QUEUED_JOB_SAFETY_TIMEOUT_MS)
        return () => clearTimeout(timer)
    }, [queued?.id, listed])
    useEffect(() => {
        const listener = (event: BeforeUnloadEvent) => {
            if (effectiveFresh && dirty) {
                event.preventDefault()
                event.returnValue = ""
            }
        }
        window.addEventListener("beforeunload", listener)
        return () => window.removeEventListener("beforeunload", listener)
    }, [effectiveFresh, dirty])
    const changed = effectiveFresh && (conflictList.length > 0 || draft.contextConflict) && !queued
    const awaitingBot =
        Boolean(queued) ||
        Boolean(jobs?.some((value) => !value.background && (value.state === "queued" || value.state === "configured")))
    const edit = (fieldKey: string, value: string | boolean) => {
        if (!effectiveFresh) return
        dispatch({ type: "edit", key: fieldKey, value })
        setError("")
        setMessage("")
        if (
            instant ||
            (inBar && fieldKey === instantField && [...draft.dirtyKeys].every((dirty) => dirty === fieldKey))
        )
            setFlipped(true)
    }
    const ready = submittable && !changed && !saving && !awaitingBot && connected && effectiveFresh
    // A flipped switch saves by itself. The bar sends it, so several flipped at once go one after the other
    useEffect(() => {
        if (flipped && (!dirty || error)) setFlipped(false)
    }, [flipped, dirty, error])
    const busy = saving || Boolean(queued),
        auto = flipped && connected && !changed,
        inBarNow = inBar && dirty
    const changes = inBarNow
        ? persistableDirtyKeys.map((field) => ({
              label: fieldLabel(field, fieldLabels),
              ...sides(
                  formatFieldValue(draft.current.values[field], names, wordsFor(field)),
                  formatFieldValue(draft.values[field], names, wordsFor(field)),
              ),
          }))
        : []
    const barEntryKey = JSON.stringify([
        inBarNow,
        title,
        changes,
        ready,
        busy,
        Boolean(error),
        changed,
        auto,
        draft.current.revision,
    ])
    useEffect(() => {
        if (!bar || !inBarNow) return
        bar.set(key, {
            title,
            changes,
            auto,
            revision: draft.current.revision,
            ready,
            busy,
            stuck: Boolean(error) || changed,
            submit: () => {
                const form = formRef.current
                if (!form) return false
                if (!form.checkValidity()) {
                    reveal(sectionRef.current)
                    form.reportValidity()
                    return false
                }
                form.requestSubmit()
                return true
            },
            discard: () => {
                dispatch({ type: "reload" })
                setRestored(false)
                setError("")
                triggerFeedback("discarded")
            },
            reveal: () => reveal(sectionRef.current),
        })
        return () => bar.set(key, undefined)
    }, [bar, key, barEntryKey])
    const autoMergedLabels = draft.autoMergedKeys.map((fieldKey) => fieldLabel(fieldKey, fieldLabels).toLowerCase())
    const showDraftNote = restored && dirty
    const showAutoMerge = effectiveFresh && !changed && autoMergedLabels.length > 0
    const lastAutoMergedRef = useRef<string[]>(autoMergedLabels)
    if (showAutoMerge) lastAutoMergedRef.current = autoMergedLabels
    const lastConflictsRef = useRef<FieldConflict[]>(conflictList)
    if (changed) lastConflictsRef.current = conflictList
    const draftNotePresence = useAnimatedMount(showDraftNote, 220)
    const autoMergePresence = useAnimatedMount(showAutoMerge, 220)
    const conflictPresence = useAnimatedMount(changed, 220)
    const displayedAutoMerged = showAutoMerge ? autoMergedLabels : lastAutoMergedRef.current
    const displayedConflicts = changed ? conflictList : lastConflictsRef.current
    const heading = !(embedded || (isSectionId(scope?.section) && sectionNames[scope.section] === title))
    const powerKey = power && fieldKeys.length === 1 ? fieldKeys[0]! : undefined
    const on = powerKey ? Boolean(draft.values[powerKey]) : false
    const powerSwitch = powerKey && (
        <label className="power" data-on={on ? "true" : undefined} data-busy={busy || flipped ? "true" : undefined}>
            <span aria-hidden="true">
                {busy || flipped ? (on ? "Turning on…" : "Turning off…") : on ? "On" : "Off"}
            </span>
            <input
                type="checkbox"
                aria-label={title}
                checked={on}
                disabled={saving || Boolean(queued) || !effectiveFresh || !connected}
                onChange={(event) => edit(powerKey, event.target.checked)}
            />
        </label>
    )
    return (
        <section
            ref={sectionRef}
            className={
                powerKey
                    ? "power-form"
                    : embedded
                      ? "panel panel-embedded"
                      : heading || description
                        ? "panel"
                        : "panel panel-plain"
            }
            aria-label={title}
            data-draft-key={key}
            tabIndex={-1}
            id={!row && /^[a-zA-Z0-9 -]+$/.test(title) ? "form-" + title.toLowerCase().replace(/ +/g, "-") : undefined}
            data-dirty={dirty ? "true" : undefined}
            data-feedback={feedback !== "idle" ? feedback : undefined}
            onFocusCapture={() => setFocused(true)}
            onBlurCapture={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false)
            }}
        >
            {powerSwitch ? (
                powerSlot ? (
                    createPortal(powerSwitch, powerSlot)
                ) : (
                    powerSwitch
                )
            ) : (
                <div className="panel-head">
                    <h2 className={heading ? undefined : "visually-hidden"}>{title}</h2>
                    {Boolean(description) && <p className="muted">{description}</p>}
                </div>
            )}
            <div className="panel-body">
                {powerKey && powerWaiting && !on && (
                    <p className="notice">
                        <span>{powerWaiting}</span>
                        <button
                            type="button"
                            className="secondary"
                            disabled={saving || Boolean(queued) || !effectiveFresh || !connected}
                            onClick={() => edit(powerKey, true)}
                        >
                            Turn on
                        </button>
                    </p>
                )}
                {draftNotePresence.mounted && (
                    <div
                        className="notice-collapse"
                        data-state={draftNotePresence.state}
                        aria-hidden={draftNotePresence.isClosing || undefined}
                        inert={draftNotePresence.isClosing ? true : undefined}
                        onTransitionEnd={draftNotePresence.onTransitionEnd}
                    >
                        <div className="notice-collapse-inner">
                            <p className="notice draft-note" role="status">
                                <span>
                                    <strong>Unsaved draft.</strong> Your earlier changes to this form were restored.
                                    Save them, or discard them to load the current settings
                                </span>
                                <button
                                    type="button"
                                    className="secondary"
                                    disabled={saving || Boolean(queued) || !effectiveFresh}
                                    onClick={() => {
                                        dispatch({ type: "reload" })
                                        setRestored(false)
                                        setError("")
                                        setMessage("Draft discarded. Current settings loaded")
                                        triggerFeedback("discarded")
                                    }}
                                >
                                    Discard draft
                                </button>
                            </p>
                        </div>
                    </div>
                )}
                {autoMergePresence.mounted && (
                    <div
                        className="notice-collapse"
                        data-state={autoMergePresence.state}
                        aria-hidden={autoMergePresence.isClosing || undefined}
                        inert={autoMergePresence.isClosing ? true : undefined}
                        onTransitionEnd={autoMergePresence.onTransitionEnd}
                    >
                        <div className="notice-collapse-inner">
                            <p className="notice auto-merge-note" role="status">
                                <span>
                                    Updated {displayedAutoMerged.join(", ")} from another change while keeping your
                                    draft
                                </span>
                                <button
                                    type="button"
                                    className="secondary"
                                    onClick={() => dispatch({ type: "dismiss-merged" })}
                                >
                                    Dismiss
                                </button>
                            </p>
                        </div>
                    </div>
                )}
                {conflictPresence.mounted && (
                    <div
                        className="notice-collapse"
                        data-state={conflictPresence.state}
                        aria-hidden={conflictPresence.isClosing || undefined}
                        inert={conflictPresence.isClosing ? true : undefined}
                        onTransitionEnd={conflictPresence.onTransitionEnd}
                    >
                        <div className="notice-collapse-inner">
                            <div className="notice" role="alert">
                                <h3>Changed elsewhere</h3>
                                {displayedConflicts.length === 0 ? (
                                    <p>
                                        The item this form applies to changed after you started. Your draft has been
                                        kept. Review the current settings before you continue
                                    </p>
                                ) : (
                                    <>
                                        <p>
                                            Your draft has been kept. Resolve the conflicting{" "}
                                            {displayedConflicts.length === 1 ? "field" : "fields"} below before saving
                                        </p>
                                        <div className="field-conflicts">
                                            {displayedConflicts.map((conflict) => {
                                                const label = fieldLabel(conflict.key, fieldLabels)
                                                const attribution = formatAttribution(conflict)
                                                return (
                                                    <div className="field-conflict-row" key={conflict.key}>
                                                        <div className="field-conflict-header">
                                                            <strong>{label}</strong>
                                                            {attribution && (
                                                                <span className="conflict-meta">{attribution}</span>
                                                            )}
                                                        </div>
                                                        <div className="field-conflict-values">
                                                            <div>
                                                                <span className="muted">Your draft: </span>
                                                                <code>
                                                                    {formatFieldValue(
                                                                        conflict.local,
                                                                        names,
                                                                        wordsFor(conflict.key),
                                                                    )}
                                                                </code>
                                                            </div>
                                                            <div>
                                                                <span className="muted">Current: </span>
                                                                <code>
                                                                    {formatFieldValue(
                                                                        conflict.remote,
                                                                        names,
                                                                        wordsFor(conflict.key),
                                                                    )}
                                                                </code>
                                                            </div>
                                                        </div>
                                                        <div className="field-conflict-actions">
                                                            <button
                                                                type="button"
                                                                className="secondary"
                                                                aria-label={`Keep mine for ${label}`}
                                                                onClick={() => {
                                                                    dispatch({
                                                                        type: "resolve",
                                                                        key: conflict.key,
                                                                        choice: "local",
                                                                    })
                                                                    setError("")
                                                                }}
                                                            >
                                                                Keep mine
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="secondary"
                                                                aria-label={`Use current for ${label}`}
                                                                onClick={() => {
                                                                    dispatch({
                                                                        type: "resolve",
                                                                        key: conflict.key,
                                                                        choice: "remote",
                                                                    })
                                                                    setError("")
                                                                }}
                                                            >
                                                                Use current
                                                            </button>
                                                        </div>
                                                    </div>
                                                )
                                            })}
                                        </div>
                                    </>
                                )}
                                <div className="actions">
                                    <button
                                        className="secondary"
                                        type="button"
                                        onClick={() => {
                                            dispatch({ type: "reload" })
                                            setError("")
                                            setMessage("Current settings loaded")
                                            triggerFeedback("discarded")
                                        }}
                                    >
                                        Reload current settings
                                    </button>
                                    <button
                                        className="secondary"
                                        type="button"
                                        onClick={() => {
                                            dispatch({ type: "review" })
                                            setError("")
                                            setMessage("Current settings reviewed. Your draft is ready to save")
                                        }}
                                    >
                                        Keep my draft after review
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                )}
                <form
                    ref={formRef}
                    data-syncing={!effectiveFresh ? "true" : undefined}
                    onSubmit={async (event) => {
                        event.preventDefault()
                        if (
                            savingRef.current ||
                            !submittable ||
                            changed ||
                            saving ||
                            awaitingBot ||
                            !connected ||
                            !effectiveFresh
                        )
                            return
                        savingRef.current = true
                        setSaving(true)
                        setError("")
                        setMessage("")
                        try {
                            const result = await save(draft.values, draft.base.revision, {
                                baseRevision: draft.base.revision,
                                baseValues: draft.base.values,
                                dirtyKeys: draft.dirtyKeys,
                                baseFieldRevs: draft.baseFieldRevs,
                            })
                            if (!mountedRef.current) return
                            if ("queued" in result) {
                                seenQueuedJobRef.current = undefined
                                setQueued({ id: result.jobId, values: draft.values })
                                setMessage("Waiting for the bot to apply this change")
                            } else if (result.saved) {
                                dispatch({
                                    type: "saved",
                                    snapshot: {
                                        revision: result.revision,
                                        values: draft.values,
                                        context: draft.base.context,
                                    },
                                })
                                if (bar) bar.saved = { revision: result.revision, at: Date.now() }
                                setMessage(inBar ? "" : "Settings saved")
                                triggerFeedback("saved")
                            } else {
                                setError(formatServerConflicts(result.conflicts ?? [], fieldLabels))
                                triggerFeedback("error")
                            }
                        } catch (saveError) {
                            if (!mountedRef.current) return
                            setError(
                                saveError instanceof FormInputError
                                    ? saveError.message
                                    : requestError(
                                          saveError,
                                          "Save failed. Your draft has been kept. Check your connection and permission, then try again",
                                      ),
                            )
                            triggerFeedback("error")
                        } finally {
                            savingRef.current = false
                            if (mountedRef.current) setSaving(false)
                        }
                    }}
                >
                    {!powerKey && fields(draft.values, edit, saving || Boolean(queued) || !effectiveFresh)}
                    <div className={inBar ? "actions in-bar" : "actions"}>
                        <button
                            type="submit"
                            className={destructiveAction ? "danger-button" : undefined}
                            data-saving={saving || awaitingBot ? "true" : undefined}
                            disabled={!submittable || changed || saving || awaitingBot || !connected || !effectiveFresh}
                        >
                            {saving ? "Saving…" : awaitingBot ? "Waiting for bot…" : submitLabel}
                        </button>
                        {/* Says why the button waits. Any other state shows in the form itself */}
                        {!effectiveFresh && <span className="muted">Syncing latest settings…</span>}
                    </div>
                </form>
                {error && (
                    <p key={errorTick} className="notice error" role="alert" data-error-tick={errorTick || undefined}>
                        {named(error)}
                    </p>
                )}
                {message && (
                    <p className={queued ? "muted" : "success"} role="status">
                        {message}
                    </p>
                )}
                {queued && (
                    <p className="field-help">{jobWording("queued").next}. Your draft stays until it is applied</p>
                )}
            </div>
        </section>
    )
}
