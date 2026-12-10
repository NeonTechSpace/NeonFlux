import { useCallback, useEffect, useRef, useState } from "react"
import type { FormValues } from "./settings-form"

export interface FeaturePreset<Values extends Record<string, unknown> = Record<string, unknown>> {
    id: string
    label: string
    summary: string
    values: Partial<Values>
}

export interface FeaturePresetsBarProps<Values extends Record<string, unknown>> {
    presets: readonly FeaturePreset<Values>[]
    values: Values
    apply: (values: Partial<Values>) => void
    disabled?: boolean | undefined
    label?: string | undefined
    hint?: string | undefined
}

export interface FeaturePresetSignal<Values extends Record<string, unknown>> {
    tick: number
    values: Partial<Values>
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false
    const proto = Object.getPrototypeOf(value)
    return proto === Object.prototype || proto === null
}

/** Deep equality for primitives, arrays and plain objects used by preset values */
export function deepEqual(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true
    if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length) return false
        for (let i = 0; i < a.length; i++) {
            if (!deepEqual(a[i], b[i])) return false
        }
        return true
    }
    if (isPlainRecord(a) && isPlainRecord(b)) {
        const aKeys = Object.keys(a)
        const bKeys = Object.keys(b)
        if (aKeys.length !== bKeys.length) return false
        for (const key of aKeys) {
            if (!Object.hasOwn(b, key) || !deepEqual(a[key], b[key])) return false
        }
        return true
    }
    return false
}

/** Whether every defined key in preset.values currently matches the live form values */
export function matchesPreset<Values extends Record<string, unknown>>(
    preset: FeaturePreset<Values>,
    values: Values,
): boolean {
    const entries = Object.entries(preset.values).filter(([, expected]) => expected !== undefined)
    if (entries.length === 0) return false
    return entries.every(([key, expected]) => deepEqual(values[key], expected))
}

/** Wraps a SettingsForm edit callback so a preset fills only its listed keys into the form draft */
export function applyPresetToEdit(
    edit: (key: string, value: string | boolean) => void,
): (patch: Partial<FormValues>) => void {
    return (patch) => {
        for (const [key, value] of Object.entries(patch)) {
            if (value !== undefined) edit(key, value)
        }
    }
}

export function FeaturePresetsBar<Values extends Record<string, unknown>>({
    presets,
    values,
    apply,
    disabled = false,
    label = "Quick start",
    hint = "Fill starter values into this form, then save when ready",
}: FeaturePresetsBarProps<Values>) {
    if (presets.length === 0) return null
    return (
        <div className="feature-presets" role="group" aria-label={label}>
            <div className="feature-presets-head">
                <span className="feature-presets-eyebrow">{label}</span>
                <span className="feature-presets-hint">{hint}</span>
            </div>
            <div className="feature-presets-grid">
                {presets.map((preset) => {
                    const active = matchesPreset(preset, values)
                    return (
                        <button
                            key={preset.id}
                            type="button"
                            className={`feature-preset-btn${active ? " is-active" : ""}`}
                            aria-pressed={active}
                            disabled={disabled}
                            onClick={() => apply(preset.values)}
                        >
                            <span className="feature-preset-label">{preset.label}</span>
                            <span className="feature-preset-summary">{preset.summary}</span>
                        </button>
                    )
                })}
            </div>
        </div>
    )
}

/** Coordinates a section-level quick-start bar across separate ConfigForm instances without auto-saving */
export function useFeaturePresetGroup<Values extends Record<string, unknown>>(remoteValues: Values) {
    const [signal, setSignal] = useState<FeaturePresetSignal<Values> | null>(null)
    const [drafts, setDrafts] = useState<Partial<Values>>({})

    const values: Values = { ...remoteValues, ...drafts }

    const apply = useCallback((patch: Partial<Values>) => {
        setSignal((prev) => ({ tick: (prev?.tick ?? 0) + 1, values: patch }))
    }, [])

    const sync = useCallback((patch: Partial<Values>) => {
        setDrafts((prev) => {
            let changed = false
            for (const [key, value] of Object.entries(patch)) {
                if (!deepEqual(prev[key as keyof Values], value)) {
                    changed = true
                    break
                }
            }
            return changed ? { ...prev, ...patch } : prev
        })
    }, [])

    return { values, signal, apply, sync }
}

/** Bridges a section-level quick-start signal into one ConfigForm's edit/draft pipeline */
export function FeaturePresetSync<Values extends Record<string, unknown>>({
    signal,
    values,
    edit,
    disabled = false,
    fields,
    sync,
}: {
    signal: FeaturePresetSignal<Values> | null
    values: FormValues
    edit: (key: string, value: string | boolean) => void
    disabled?: boolean | undefined
    fields: Record<string, keyof Values & string>
    sync: (patch: Partial<Values>) => void
}) {
    const lastTick = useRef(signal?.tick ?? 0)
    const editRef = useRef(edit)
    editRef.current = edit
    const fieldsRef = useRef(fields)
    fieldsRef.current = fields
    const disabledRef = useRef(disabled)
    disabledRef.current = disabled

    useEffect(() => {
        if (!signal || signal.tick === lastTick.current) return
        lastTick.current = signal.tick
        if (disabledRef.current) return
        for (const [formKey, sectionKey] of Object.entries(fieldsRef.current)) {
            const next = signal.values[sectionKey]
            if (typeof next === "string" || typeof next === "boolean") {
                editRef.current(formKey, next)
            }
        }
    }, [signal])

    const snapshotRef = useRef<Partial<Values>>({})
    const nextSnapshot: Partial<Values> = {}
    for (const [formKey, sectionKey] of Object.entries(fields)) {
        const value = values[formKey]
        if (value !== undefined) nextSnapshot[sectionKey] = value as Values[keyof Values & string]
    }
    snapshotRef.current = nextSnapshot
    const liveKey = JSON.stringify(nextSnapshot)

    useEffect(() => {
        sync(snapshotRef.current)
    }, [liveKey, sync])

    return null
}
