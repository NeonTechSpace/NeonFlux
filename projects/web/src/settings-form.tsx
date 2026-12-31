import { createContext, useContext, useEffect, useId, useReducer, useRef, useState } from "react"
import type { ReactNode } from "react"
import type { PublishingContent } from "@neonflux/contracts/publishing-base"
import { createPortal } from "react-dom"
import type { DashboardSaveResult, FieldChangeSource, FieldRevisionMeta } from "@neonflux/backend/dashboard-contracts"
import {
    clearDraft,
    hasDraft,
    readDraft,
    rowForm,
    storageKey,
    updateDraft,
    useDraftRegistration,
    useDraftScope,
    writeDraft,
} from "./drafts"
import { dashboardHref, isSectionId, sectionNames } from "./dashboard-location"
import { useEditingPresenceReporter } from "./editing-presence"
import { jobWording } from "./job-status"
import { useMemberSearch } from "./member-search"
import { NamesContext, useNamed } from "./mentions"
import { canAnimateUi, useAnimatedMount } from "./neonflux-art"
import { requestError } from "./request-error"
import { createSaveStore, followSection, useSaveStore } from "./save-bar"
import type { LiveSettings, MissedEnd, PendingSave, SaveEnd, SentChange } from "./save-bar"

export { NamesContext }
export type { FieldChangeSource, FieldRevisionMeta }
export type FormValues = Record<string, string | boolean>
type Values = FormValues
export class FormInputError extends Error {}
export type FormSaveResult =
    | DashboardSaveResult
    /** Several changes that were made one after the other */
    | { saved: true; revision: number; changes: number; base: number }
    | { queued: true; jobId: string; revision: number }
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
    /** The section's settings when the save goes out after its page was left. Nobody else changed them since */
    now?: unknown
}
export interface SettingsJob {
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
    /** The save on its way, whose own result is no change made elsewhere. revision is set once it is known to be applied */
    own?: (SentChange & { revision?: number }) | undefined
}
interface StoredDraft {
    base: Snapshot
    values: Values
    dirtyKeys?: string[]
    baseFieldRevs?: Record<string, number>
    queued?: { id: string; values: Values }
    /** Items of an adding form that were refused, with the reason */
    refused?: Array<{ values: Values; keys: string[]; error?: string }>
}
type Event =
    | { type: "remote"; snapshot: Snapshot }
    | { type: "sync-stale"; snapshot: Snapshot; stored?: StoredDraft | undefined; own?: SentChange | undefined }
    | { type: "hydrate"; snapshot: Snapshot; stored?: StoredDraft | undefined; own?: SentChange | undefined }
    | { type: "edit"; key: string; value: string | boolean }
    | { type: "resolve"; key: string; choice: "local" | "remote" }
    | { type: "dismiss-merged" }
    | { type: "reload" }
    | { type: "review" }
    | { type: "sent"; change: SentChange }
    | { type: "saved"; revision: number }
    /** back are the values of a switch that returns to what is saved */
    | { type: "refused"; back?: Values | undefined }
    /** Puts an item that was refused earlier back into an adding form */
    | { type: "take"; values: Values }

const pick = (values: Values, keys: Iterable<string>): Values =>
    Object.fromEntries([...keys].flatMap((key) => (values[key] === undefined ? [] : [[key, values[key]]])))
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
function draftFromStored(stored: StoredDraft, live: Snapshot, hydrated: boolean, own: SentChange | undefined): Draft {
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
        own,
    }
    const merged = reducer(baseState, { type: "remote", snapshot: live })
    return { ...merged, hydrated }
}
/** Whether anything was typed after the click that sent own */
const typedSince = (state: Draft, own: SentChange) =>
    [...state.dirtyKeys].some((key) => !(key in own.sent) || state.values[key] !== own.sent[key])
/** The page shows what the form saved by now. What was typed after the click stays as a new change */
function landed(state: Draft): Draft {
    const { own, current } = state,
        clean = cleanDraft(current)
    if (!own) return state.dirtyKeys.size ? state : clean
    if (!typedSince(state, own)) return clean
    const kept = [...state.dirtyKeys].filter((key) => {
        const value = state.values[key],
            now = current.values[key]
        // A form that adds starts empty again, and what it shows then is the next item as a whole
        return value !== now && (value !== own.sent[key] || now === own.before[key])
    })
    const conflicts = Object.fromEntries(Object.entries(state.conflicts).filter(([key]) => kept.includes(key))),
        disputed = Object.keys(conflicts)
    return {
        ...clean,
        base: { ...current, values: { ...current.values, ...pick(state.base.values, disputed) } },
        values: { ...current.values, ...pick(state.values, kept) },
        dirtyKeys: new Set(kept),
        baseFieldRevs: {
            ...clean.baseFieldRevs,
            ...Object.fromEntries(disputed.map((key) => [key, state.baseFieldRevs[key] ?? state.base.revision])),
        },
        conflicts,
    }
}
function reducer(state: Draft, event: Event): Draft {
    const next = reduce(state, event)
    return next.own?.revision !== undefined && next.current.revision >= next.own.revision ? landed(next) : next
}
function reduce(state: Draft, event: Event): Draft {
    if (event.type === "sync-stale" || event.type === "hydrate") {
        const hydrated = event.type === "hydrate"
        return event.stored
            ? draftFromStored(event.stored, event.snapshot, hydrated, event.own)
            : cleanDraft(event.snapshot, hydrated)
    }
    if (event.type === "dismiss-merged") return { ...state, autoMergedKeys: [] }
    if (event.type === "edit") {
        const nextValues = { ...state.values, [event.key]: event.value }
        const nextDirty = new Set(state.dirtyKeys),
            // Going back to the earlier value is a change too while another one is being saved
            sent = state.own?.sent[event.key] ?? event.value
        if (event.value === state.base.values[event.key] && event.value === sent && !state.conflicts[event.key])
            nextDirty.delete(event.key)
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
    if (event.type === "reload") return { ...cleanDraft(state.current), own: state.own }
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
    if (event.type === "sent") {
        const changed = Object.keys(event.change.sent).filter((key) => state.values[key] !== event.change.sent[key])
        return { ...state, own: event.change, dirtyKeys: new Set([...state.dirtyKeys, ...changed]) }
    }
    if (event.type === "saved") {
        const { own, current } = state
        if (current.revision >= event.revision) return landed(state)
        // The answer came before the page heard of the change
        if (own ? typedSince(state, own) : state.dirtyKeys.size)
            return { ...state, own: own && { ...own, revision: event.revision } }
        return cleanDraft({
            revision: event.revision,
            values: { ...current.values, ...own?.sent },
            context: current.context,
        })
    }
    if (event.type === "take") {
        const { own, base } = state
        const values = { ...state.current.values, ...event.values },
            dirtyKeys = Object.keys(values).filter((key) => values[key] !== (own?.sent[key] ?? base.values[key]))
        return { ...state, values, dirtyKeys: new Set(dirtyKeys), conflicts: {} }
    }
    if (event.type === "refused") {
        const { back = {} } = event,
            values = { ...state.values },
            returned = Object.keys(back).filter((key) => values[key] === back[key])
        for (const key of returned) values[key] = state.current.values[key] ?? values[key]!
        const dirtyKeys = new Set(
            [...state.dirtyKeys].filter(
                (key) => !returned.includes(key) && (values[key] !== state.base.values[key] || state.conflicts[key]),
            ),
        )
        if (!dirtyKeys.size) return cleanDraft(state.current)
        const conflicts = Object.fromEntries(Object.entries(state.conflicts).filter(([key]) => dirtyKeys.has(key)))
        return { ...state, values, dirtyKeys, conflicts, own: undefined }
    }
    const next = event.snapshot
    if (next.revision < state.current.revision) return state
    if (next.revision === state.current.revision) {
        if (same(next, state.current) && JSON.stringify(next.fieldMeta) === JSON.stringify(state.current.fieldMeta))
            return state
        // A clean form adopts same-revision enrichment, while a dirty form flags context changes so stale confirmations never pass
        if (state.dirtyKeys.size === 0 && Object.keys(state.conflicts).length === 0 && !state.contextConflict)
            return { ...cleanDraft(next), own: state.own }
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
        return { ...cleanDraft(next), own: state.own }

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

        // What this form sent itself arrived, and something else was typed since
        if (state.own && remoteVal === state.own.sent[key]) {
            mergedValues[key] = localVal ?? remoteVal
            mergedBaseValues[key] = remoteVal
            nextBaseFieldRevs[key] = fieldMeta?.rev ?? next.revision
            nextDirty.add(key)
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
    if (nextDirty.size === 0 && !contextChanged && Object.keys(nextConflicts).length === 0)
        return { ...cleanDraft(next), own: state.own }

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
            own: state.own,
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
        own: state.own,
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
    /** The save takes the settings it sends along from meta.now, so it fits whatever saves from here left behind */
    carries?: boolean | undefined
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
    if (!dirtyKeys.length && equal(mergedValues, mergedBaseValues) && !draft.queued && !draft.refused) return
    const baseFieldRevs = stripConfirmRevs(draft.baseFieldRevs)
    return {
        base: { ...draft.base, values: mergedBaseValues },
        values: mergedValues,
        dirtyKeys,
        ...(baseFieldRevs ? { baseFieldRevs } : {}),
        ...(draft.queued ? { queued: draft.queued } : {}),
        ...(draft.refused ? { refused: draft.refused } : {}),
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
const namedFields = (keys: readonly string[] | undefined, labels?: Record<string, string>) =>
    keys?.length ? ` (${keys.map((key) => fieldLabel(key, labels)).join(", ")})` : ""
const waitsForBot = (job: SettingsJob) => job.state === "queued" || job.state === "configured"
/** What became of a change the bot is done with */
function jobEnd(job: SettingsJob, revision: number, labels?: Record<string, string>): SaveEnd {
    if (job.state === "applied") return { saved: true, message: "Change applied", revision }
    if (job.saved)
        return {
            saved: true,
            message: "",
            revision,
            problem: `Saved, but not finished: ${job.error ?? "the bot could not finish the change"}`,
        }
    if (job.state === "conflict")
        return {
            saved: false,
            error: `Not applied: The settings changed elsewhere before the bot applied this change${namedFields(job.conflictKeys, labels)}`,
            advice: "Review the current settings, then save again",
        }
    return {
        saved: false,
        error: `Not applied: ${job.error ?? "The bot could not apply this change"}`,
        advice: "Fix the cause, then save again",
    }
}
/** What is left of a stored draft after a save of its form went through while the form was not open */
function leftOver(
    { queued: _, ...stored }: StoredDraft,
    { sent }: SentChange,
    adds: boolean,
    revision: number | undefined,
): StoredDraft | undefined {
    const { base, values } = stored,
        typed = (stored.dirtyKeys ?? Object.keys(values).filter((key) => values[key] !== base.values[key])).filter(
            (key) => values[key] !== sent[key],
        )
    if (!typed.length) return undefined
    // A form that adds starts empty again, so what it holds is the next item as a whole
    if (adds) return stored
    return {
        base: { ...base, values: { ...base.values, ...stripConfirmKeys(sent) } },
        values,
        dirtyKeys: typed,
        baseFieldRevs: { ...stored.baseFieldRevs, ...stripConfirmRevs(revisionsOf(sent, revision ?? base.revision)) },
    }
}
const revisionsOf = (values: Values, revision: number) =>
    Object.fromEntries(Object.keys(values).map((key) => [key, revision]))
/** Refused items as a stored draft keeps them */
const refusedItems = (ends: readonly MissedEnd[]) =>
    ends.flatMap(({ save: { values, keys }, end }) =>
        end.saved || !keys.length
            ? []
            : [
                  {
                      values: stripConfirmKeys(values),
                      keys: keys.filter((key) => !VOLATILE_CONFIRM_KEYS.has(key)),
                      ...(end.error ? { error: end.error } : {}),
                  },
              ],
    )
const refusedEnd = ({ values, keys, error }: NonNullable<StoredDraft["refused"]>[number]): MissedEnd => ({
    save: { form: "", lane: "", group: "", context: "", seen: 0, values, keys, auto: false, state: "next" },
    end: { saved: false, ...(error ? { error } : {}) },
})
/** Whether a form shows what a save holds */
const shows = (values: Values, save: PendingSave) => save.keys.every((key) => values[key] === save.values[key])
/** The words for a refused save. draftKept says whether the form still holds what was refused */
function refusal({ keys, auto }: PendingSave, { error, advice }: SaveEnd & { saved: false }, draftKept: boolean) {
    if (!error || !advice || auto) return error ?? ""
    const typed = keys.some((key) => !VOLATILE_CONFIRM_KEYS.has(key))
    return `${error}. ${typed && draftKept ? "Your draft has been kept. " : ""}${typed ? advice : advice.replace(/save again$/, "try again")}`
}
/** Submit labels of forms that make something new. They start empty again, and one can send several items in a row */
export const makesNew = (submitLabel: string) => /^(add|create|follow|grant|start|run)\b/i.test(submitLabel)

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
    carries = false,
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
        isCreateAction = makesNew(submitLabel) && !isDestructiveLabel
    const names = useContext(NamesContext),
        named = useNamed(),
        wordsFor = (field: string) => fieldWords?.[field] ?? usualWords[field]
    const bar = useSaveStore(),
        [ownStore] = useState(createSaveStore),
        { line } = bar ?? ownStore,
        connection = useMemberSearch(),
        powerSlot = useContext(PowerSlotContext),
        // Creating, confirming and sending keep a button of their own. A plain change to settings is saved from the page's bar
        inBar = Boolean(bar) && !destructiveAction && !hasConfirmField && !isCreateAction && !submitUnchanged,
        // A single yes or no value needs no second click
        instant = inBar && fieldKeys.length === 1 && typeof snapshot.values[fieldKeys[0]!] === "boolean",
        sectionRef = useRef<HTMLElement>(null),
        formRef = useRef<HTMLFormElement>(null),
        [flipped, setFlipped] = useState(false)
    useDraftRegistration(scope, key)
    const unplaced = useId(),
        formId = scope ? storageKey(scope, key) : unplaced,
        // A form that saves without the bot has a revision of its own, such as the prefix beside the nickname
        lane = scope ? storageKey(scope, jobs ? "" : "direct") : "",
        group = row ?? ""
    // The line changes in the same step as the form's own state, so a save never goes out with what stood here before the last one
    const [, look] = useReducer((times: number) => times + 1, 0)
    useEffect(() => line.listen(look), [line])
    const mine = line.read().filter((save) => save.form === formId),
        running = mine.find((save) => save.state !== "next"),
        queued = running?.state === "queued" ? running : undefined,
        latest = mine.at(-1)
    const [stored] = useState(() => (scope && keepsDraft ? storedDraft(readDraft(scope, key), snapshot) : undefined))
    const [restored, setRestored] = useState(Boolean(stored))
    const [draft, dispatch] = useReducer(reducer, undefined, () =>
        stored
            ? draftFromStored(stored, snapshot, effectiveFresh, running?.change)
            : cleanDraft(snapshot, effectiveFresh),
    )
    const [focused, setFocused] = useState(false),
        [message, setMessage] = useState<ReactNode>(""),
        [error, setError] = useState(""),
        [feedback, setFeedback] = useState<"idle" | "saved" | "error" | "discarded">("idle"),
        [errorTick, setErrorTick] = useState(0)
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
    const missed = line.missed(formId)
    const receive = (save: PendingSave, end: SaveEnd) => {
        if (end.saved) {
            dispatch({ type: "saved", revision: end.revision ?? 0 })
            setMessage(inBar ? "" : end.message)
            if (end.problem) setError(end.problem)
        } else if (isCreateAction && !shows(draft.values, save)) {
            // The form holds the next item by now, so the refused one waits beside it
            dispatch({ type: "refused" })
            line.miss(formId, [...line.missed(formId), { save, end }])
        } else {
            dispatch({ type: "refused", back: save.auto ? pick(save.values, save.keys) : undefined })
            setMessage(end.message ?? "")
            if (end.error) setError(refusal(save, end, shows(draft.values, save)))
        }
        triggerFeedback(end.saved && !end.problem ? "saved" : "error")
    }
    // What a save still needs once its form is gone, which is how the form was when it was last shown
    const context = JSON.stringify(snapshot.context) ?? "",
        self = useRef({ draft, save, receive, context, revision: 0 })
    self.current = { draft, save, receive, context, revision: Math.min(draft.base.revision, snapshot.revision) }
    /** Whether someone else changed what a waiting save applies to, such as the item it removes, and nobody looked at it since */
    const unseen = (save: PendingSave, now: string, revision: number) =>
        save.context !== now && !line.onlyOwn(lane, save.seen, revision)
    const unseenEnd: SaveEnd = {
        saved: false,
        error: "Not done: What this applies to changed in the meantime",
        advice: "Look at it, then save again",
    }
    const reviewTitle = row || title.includes(":") ? "" : title
    const settle = (save: PendingSave, end: SaveEnd) => {
        const change = save.change ?? { sent: {}, before: {} },
            { draft: last } = self.current
        if (!end.saved || end.problem) line.miss(formId, [...line.missed(formId), { save, end }])
        else if (!isCreateAction) {
            const { base, baseFieldRevs } = last
            self.current.draft = {
                ...last,
                base: { ...base, values: { ...base.values, ...change.sent } },
                baseFieldRevs: { ...baseFieldRevs, ...revisionsOf(change.sent, end.revision ?? base.revision) },
            }
        }
        if (!scope || !keepsDraft) return
        const kept = refusedItems(line.missed(formId))
        updateDraft<StoredDraft>(
            scope,
            key,
            ({ queued: _, refused: __, ...left }) => {
                const rest = end.saved ? leftOver(left, change, isCreateAction, end.revision) : left
                return rest && (isCreateAction && kept.length ? { ...rest, refused: kept } : rest)
            },
            kept.length || !end.saved ? "Save failed" : undefined,
        )
        // Nothing else is in the form, so what was refused takes its place there
        if (isCreateAction && kept.length && !hasDraft(scope, key)) {
            const { values, keys } = kept[0]!,
                { base } = last
            writeDraft(
                scope,
                key,
                {
                    base: { ...base, values: stripConfirmKeys(base.values) },
                    values: { ...stripConfirmKeys(base.values), ...pick(values, keys) },
                    dirtyKeys: keys,
                    refused: kept,
                } satisfies StoredDraft,
                { title: reviewTitle, status: "Save failed" },
            )
        }
    }
    /** Sends a save whose turn it is. It names the revision it was built on, which is the one the form was last shown with, so the
     *  backend merges or refuses it when something it does not know changed since */
    const send = async (save: PendingSave, revision = self.current.revision, now?: unknown) => {
        const { base, baseFieldRevs } = self.current.draft,
            keys = save.keys.filter((field) => save.values[field] !== base.values[field]),
            finish = (end: SaveEnd) => line.end(save, end, settle)
        if (!keys.length && !submitUnchanged && !isCreateAction) return finish({ saved: true, message: "" })
        const change = { sent: pick(save.values, keys), before: pick(base.values, keys) },
            values = { ...base.values, ...change.sent }
        dispatch({ type: "sent", change })
        line.update(save, { state: "sending", values, keys, change, base: revision })
        try {
            const result = await self.current.save(values, revision, {
                baseRevision: revision,
                baseValues: base.values,
                dirtyKeys: new Set(keys),
                baseFieldRevs,
                ...(now === undefined ? {} : { now }),
            })
            if ("queued" in result) line.update(save, { state: "queued", jobId: result.jobId })
            else if (result.saved)
                finish({
                    saved: true,
                    message: "Settings saved",
                    revision: result.revision,
                    ...("changes" in result ? { changes: result.changes, base: result.base } : {}),
                })
            else
                finish({
                    saved: false,
                    error: `Settings changed before your save${namedFields(
                        result.conflicts?.map((item) => item.key),
                        fieldLabels,
                    )}`,
                    advice: "Wait for the current settings, then review it",
                    ...(line.forms.has(formId)
                        ? {}
                        : {
                              error: "Not saved: Another change went first after this page was left",
                              advice: "Look at the current settings, then save again",
                          }),
                })
        } catch (saveError) {
            const reason = saveError instanceof FormInputError ? saveError.message : requestError(saveError, "")
            finish(
                reason
                    ? { saved: false, error: reason }
                    : {
                          saved: false,
                          error: "Save failed",
                          advice: "Check your connection and permission, then try again",
                      },
            )
        }
    }
    const unknownEnd: SaveEnd = {
        saved: false,
        message: (
            <>
                It is not known whether this was applied. Look under{" "}
                <a href={dashboardHref({ server: scope?.serverId, section: "audit" })}>{sectionNames.audit}</a> before
                saving again
            </>
        ),
    }
    /** Brings the form's saves to their end when its page is left, or the part of the page that holds it is folded away */
    const carryOn = () => {
        const isMine = (save: PendingSave) => save.form === formId
        if (!line.read().some(isMine)) return
        if (!connection || !scope) return line.drop(isMine)
        for (const save of line.read()) if (isMine(save)) save.held = false
        let live: LiveSettings | undefined,
            unfollow: (() => void) | undefined,
            overdue: ReturnType<typeof setTimeout> | undefined
        const go = () => {
            clearTimeout(overdue)
            if (!line.read().some(isMine)) return stop()
            const save = line.first(lane)
            if (!live || !save || !isMine(save)) return
            const { configRevision, jobs: listed, data } = live,
                known = self.current.revision,
                job = listed.find((value) => value.id === save.jobId)
            if (save.state === "queued") {
                if (!job) overdue = setTimeout(() => line.end(save, unknownEnd, settle), QUEUED_JOB_SAFETY_TIMEOUT_MS)
                else if (!waitsForBot(job)) line.end(save, jobEnd(job, configRevision, fieldLabels), settle)
                return
            }
            if (save.state !== "next") return
            if (listed.some((value) => !value.background && waitsForBot(value)) || line.behind(lane, configRevision))
                return
            if (unseen(save, self.current.context, known)) return line.end(save, unseenEnd, settle)
            // The page showed nothing of what came after it. That matters to no new item, and to no form whose own item or settings
            // stayed as they were. Everyone else's changes always do
            const alone = line.onlyOwn(lane, known, configRevision),
                fits = alone && (carries || isCreateAction || !line.touched(lane, group, known))
            void send(save, fits ? configRevision : known, alone ? data : undefined)
        }
        const unlisten = line.listen(go)
        const stop = () => {
            unlisten()
            unfollow?.()
            clearTimeout(overdue)
            line.carriers.delete(formId)
        }
        line.carriers.set(formId, stop)
        const alone = () => {
            live ??= { configRevision: self.current.revision, jobs: [] }
            go()
        }
        // A save without the bot waits for nothing but the one before it
        if (!jobs) alone()
        else
            unfollow = followSection(
                connection,
                scope.section,
                (settings) => {
                    live = settings
                    go()
                },
                alone,
            )
        // The first look can have ended everything already
        if (!line.read().some(isMine)) stop()
    }
    const carryOnRef = useRef(carryOn)
    carryOnRef.current = carryOn
    useEffect(() => {
        line.carriers.get(formId)?.()
        line.forms.set(formId, (save, end) => self.current.receive(save, end))
        return () => {
            line.forms.delete(formId)
            carryOnRef.current()
        }
    }, [line, formId])
    /** After a reload the bot may still work on a change sent before it */
    const resume = (left: StoredDraft | undefined) => {
        const before = left?.queued
        if (!left || !before || line.read().some((save) => save.form === formId)) return
        if (!jobs?.some((value) => value.id === before.id)) return
        const keys = Object.keys(before.values).filter((field) => before.values[field] !== left.base.values[field]),
            change = { sent: pick(before.values, keys), before: pick(left.base.values, keys) }
        dispatch({ type: "sent", change })
        line.add({
            form: formId,
            lane,
            group,
            context: "",
            seen: snapshot.revision,
            values: before.values,
            keys,
            auto: false,
            state: "queued",
            jobId: before.id,
            change,
        })
    }
    useEffect(() => {
        if (effectiveFresh) resume(stored)
    }, [])
    const snapshotKey = JSON.stringify(snapshot)
    const conflictList = Object.values(draft.conflicts)
    const persistableDirtyKeys = [...draft.dirtyKeys].filter((fieldKey) => !VOLATILE_CONFIRM_KEYS.has(fieldKey))
    const dirty = !equal(draft.values, draft.base.values) || draft.dirtyKeys.size > 0,
        // What was typed after the last click is not on its way yet
        unsent =
            !latest ||
            ((dirty || latest.state === "next") &&
                (latest.keys.some((field) => draft.values[field] !== latest.values[field]) ||
                    [...draft.dirtyKeys].some((field) => !latest.keys.includes(field)))),
        busy = !unsent,
        // A form that makes something new always takes a click, and then says what is missing
        submittable = latest ? unsent : dirty || submitUnchanged || isCreateAction
    useEffect(() => {
        if (!effectiveFresh) {
            if (draft.hydrated || sameSnapshot(draft.current, snapshot)) return
            const restoredDraft = scope && keepsDraft ? storedDraft(readDraft(scope, key), snapshot) : undefined
            setRestored(Boolean(restoredDraft))
            dispatch({ type: "sync-stale", snapshot, stored: restoredDraft, own: running?.change })
            return
        }
        if (!draft.hydrated) {
            const restoredDraft = scope && keepsDraft ? storedDraft(readDraft(scope, key), snapshot) : undefined
            setRestored(Boolean(restoredDraft))
            dispatch({ type: "hydrate", snapshot, stored: restoredDraft, own: running?.change })
            resume(restoredDraft)
            return
        }
        dispatch({ type: "remote", snapshot })
    }, [snapshotKey, effectiveFresh, draft.hydrated])
    // Takes what came while the form was not open, as if it had been
    const [settled, setSettled] = useState(false)
    useEffect(() => {
        if (settled || !effectiveFresh || !draft.hydrated) return
        setSettled(true)
        const left = stored?.refused?.filter(({ keys }) => keys.length) ?? [],
            ends = missed.length ? missed : left.map((item) => refusedEnd(item))
        line.miss(formId, [])
        for (const { save, end } of ends) receive(save, end)
    }, [line, formId, effectiveFresh, draft.hydrated])
    const takeBack = (item: MissedEnd) => {
        // What stands in the form and is not on its way changes places with it
        const aside = dirty && !busy ? [refusedEnd({ values: draft.values, keys: [...draft.dirtyKeys] })] : []
        line.miss(formId, [...missed.filter((other) => other !== item), ...aside])
        dispatch({ type: "take", values: pick(item.save.values, item.save.keys) })
        setMessage("")
        setError(item.end.saved ? "" : refusal(item.save, item.end, true))
    }
    // An empty form takes a refused item back by itself, once the page shows what became of the ones after it
    const free = settled && effectiveFresh && !dirty && !mine.length && draft.current.revision <= snapshot.revision,
        returning = free && isCreateAction ? missed[0] : undefined
    useEffect(() => {
        if (returning) takeBack(returning)
    }, [returning])
    useEffect(() => {
        if (!scope || !effectiveFresh || !draft.hydrated) return
        const persistableValues = stripConfirmKeys(draft.values)
        const persistableBaseValues = stripConfirmKeys(draft.base.values)
        const hasPersistableEdits = persistableDirtyKeys.length > 0 || !equal(persistableValues, persistableBaseValues)
        const refused = refusedItems(missed)
        if ((hasPersistableEdits || refused.length) && keepsDraft) {
            const persistableFieldRevs = stripConfirmRevs(draft.baseFieldRevs)
            writeDraft(
                scope,
                key,
                {
                    base: { ...draft.base, values: persistableBaseValues },
                    values: persistableValues,
                    dirtyKeys: persistableDirtyKeys,
                    ...(persistableFieldRevs ? { baseFieldRevs: persistableFieldRevs } : {}),
                    ...(queued?.jobId ? { queued: { id: queued.jobId, values: queued.values } } : {}),
                    ...(refused.length ? { refused } : {}),
                } satisfies StoredDraft,
                {
                    title: reviewTitle,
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
    }, [scope, key, keepsDraft, draft, dirty, queued, missed, effectiveFresh, error, title])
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
    const job = queued && jobs?.find((value) => value.id === queued.jobId)
    useEffect(() => {
        if (!queued) {
            seenQueuedJobRef.current = undefined
            return
        }
        const { revision } = snapshot,
            current = equal(snapshot.values, queued.values)
        if (job) {
            seenQueuedJobRef.current = queued.jobId
            if (waitsForBot(job)) return
            line.end(
                queued,
                job.state === "applied" && !resetAfterApplied && !current
                    ? { saved: false, message: "Change applied. Review the current settings and your draft" }
                    : jobEnd(job, revision, fieldLabels),
                settle,
            )
        } else if (jobs !== undefined && seenQueuedJobRef.current === queued.jobId)
            // It was listed before and left the list without an end
            line.end(
                queued,
                current
                    ? { saved: true, message: "Change applied", revision }
                    : {
                          saved: false,
                          message:
                              "The queued change is no longer listed. Check the current settings before saving again",
                      },
                settle,
            )
    }, [job, jobs, queued, snapshotKey, resetAfterApplied])
    // A listed request always ends by itself, however long the bot works on it. This is for one that never shows up
    const listed = Boolean(job)
    useEffect(() => {
        if (!queued || listed) return
        const timer = setTimeout(() => line.end(queued, unknownEnd, settle), QUEUED_JOB_SAFETY_TIMEOUT_MS)
        return () => clearTimeout(timer)
    }, [queued?.jobId, listed])
    useEffect(() => {
        const listener = (event: BeforeUnloadEvent) => {
            if (effectiveFresh && dirty && !line.over) {
                event.preventDefault()
                event.returnValue = ""
            }
        }
        window.addEventListener("beforeunload", listener)
        return () => window.removeEventListener("beforeunload", listener)
    }, [effectiveFresh, dirty])
    const changed = effectiveFresh && (conflictList.length > 0 || draft.contextConflict) && !running
    const ready = submittable && !changed && connected && effectiveFresh
    const awaitingBot = Boolean(jobs?.some((value) => !value.background && waitsForBot(value)))
    // The first save of the section goes out once the bot is done with whatever came before it, from here or from someone else
    const next = mine.find((save) => save.state === "next"),
        turn = next !== undefined && line.first(lane) === next
    useEffect(() => {
        if (!next || running) return
        // The form shows what changed elsewhere, and asks before anything is written over
        if (changed) return line.drop((save) => save.form === formId)
        if (Boolean(next.held) === connected) return line.update(next, { held: !connected })
        if (!turn || awaitingBot || !connected || !effectiveFresh || !draft.hydrated) return
        // The end of the change before it can show a moment before the draft took over what that change left
        if (draft.current.revision < snapshot.revision) return
        if (unseen(next, context, snapshot.revision)) return line.end(next, unseenEnd, settle)
        const wait = line.behind(lane, draft.current.revision)
        if (!wait) return void send(next)
        const timer = setTimeout(look, wait)
        return () => clearTimeout(timer)
    })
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
    /** Submits the form as its button would. False when a field is missing or wrong, which the form then shows */
    const submitForm = () => {
        const form = formRef.current
        if (!form) return false
        if (!form.checkValidity()) {
            reveal(sectionRef.current)
            form.reportValidity()
            return false
        }
        form.requestSubmit()
        return true
    }
    const discard = (said: string) => {
        line.drop((save) => save.form === formId && save.state === "next")
        dispatch({ type: "reload" })
        setRestored(false)
        setError("")
        setMessage(said)
        triggerFeedback("discarded")
    }
    // A flipped switch saves by itself
    useEffect(() => {
        if (!flipped || (submittable && !ready)) return
        if (submittable) submitForm()
        setFlipped(false)
    }, [flipped, submittable, ready])
    const auto = (flipped && connected && !changed) || (busy && Boolean(latest?.auto)),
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
    const barEntryKey = JSON.stringify([inBarNow, title, changes, ready, busy, error, errorTick, changed, auto])
    useEffect(() => {
        if (!bar || !inBarNow) return
        bar.set(key, {
            title,
            changes,
            auto,
            ready,
            busy,
            stuck: Boolean(error) || changed,
            problem: error ? named(error) : undefined,
            submit: submitForm,
            discard: () => discard(""),
            reveal: () => {
                // Nobody who types in another form is taken away from it
                const at = document.activeElement
                if (sectionRef.current?.contains(at) || !at?.matches("input, textarea, select, [contenteditable]"))
                    reveal(sectionRef.current)
            },
        })
        return () => bar.set(key, undefined)
    }, [bar, key, barEntryKey])
    const autoMergedLabels = draft.autoMergedKeys.map((fieldKey) => fieldLabel(fieldKey, fieldLabels).toLowerCase())
    const showDraftNote = restored && dirty && !busy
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
    /** What was in the form, for an item that is not in it any more */
    const itemName = ({ values, keys }: PendingSave) => {
        const said = keys
            .map(
                (field) =>
                    `${fieldLabel(field, fieldLabels)} ${formatFieldValue(values[field], names, wordsFor(field))}`,
            )
            .join(", ")
        return said.length > EXCERPT ? said.slice(0, EXCERPT) + "…" : said
    }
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
                disabled={busy || !effectiveFresh || !connected}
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
                            disabled={busy || !effectiveFresh || !connected}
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
                                    disabled={!effectiveFresh}
                                    onClick={() => discard("Draft discarded. Current settings loaded")}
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
                                        onClick={() => discard("Current settings loaded")}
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
                    onSubmit={(event) => {
                        event.preventDefault()
                        if (!ready) return
                        setError("")
                        setMessage("")
                        // An adding form sends every click as an item of its own. Any other sends what it shows now
                        if (!isCreateAction) line.drop((save) => save.form === formId && save.state === "next")
                        line.add({
                            form: formId,
                            lane,
                            group,
                            context,
                            seen: snapshot.revision,
                            values: draft.values,
                            keys: [...draft.dirtyKeys],
                            auto: flipped,
                            state: "next",
                        })
                    }}
                >
                    {!powerKey && fields(draft.values, edit, !effectiveFresh)}
                    <div className={inBar ? "actions in-bar" : "actions"}>
                        <button
                            type="submit"
                            className={destructiveAction ? "danger-button" : undefined}
                            data-saving={busy ? "true" : undefined}
                            disabled={!ready}
                        >
                            {!busy
                                ? submitLabel
                                : latest?.state === "next"
                                  ? "Next in line…"
                                  : latest?.state === "queued"
                                    ? "Waiting for bot…"
                                    : "Saving…"}
                        </button>
                        {/* Says why the button waits. Any other state shows in the form itself */}
                        {!effectiveFresh && <span className="muted">Syncing latest settings…</span>}
                    </div>
                </form>
                {error && !inBarNow && (
                    <p key={errorTick} className="notice error" role="alert" data-error-tick={errorTick || undefined}>
                        {named(error)}
                    </p>
                )}
                {isCreateAction && missed.length > 0 && (
                    <ul className="request-list" aria-label="Not added" aria-live="polite">
                        {missed.map((item, index) => (
                            <li key={index} className="notice list-action-row">
                                <span>
                                    <strong>{itemName(item.save)}</strong>
                                    {!item.end.saved && item.end.error && <>: {named(item.end.error)}</>}
                                </span>
                                <button type="button" className="secondary" onClick={() => takeBack(item)}>
                                    Put back into the form
                                </button>
                                <button
                                    type="button"
                                    className="secondary"
                                    onClick={() =>
                                        line.miss(
                                            formId,
                                            missed.filter((other) => other !== item),
                                        )
                                    }
                                >
                                    Drop
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
                {(queued ?? next ?? message) && (
                    <p className={queued || next ? "muted" : "success"} role="status">
                        {queued
                            ? "Waiting for the bot to apply this change"
                            : next
                              ? "This goes out as soon as the change before it is done"
                              : message}
                    </p>
                )}
                {queued && (
                    <p className="field-help">{jobWording("queued").next}. Your draft stays until it is applied</p>
                )}
            </div>
        </section>
    )
}
