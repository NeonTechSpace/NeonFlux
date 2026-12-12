import {
    STRUCTURE_ARCHIVED,
    STRUCTURE_CHANGES,
    STRUCTURE_THREADS,
    structureChanges,
    threadParents,
} from "@neonflux/contracts/structure"
import type {
    DashboardStructurePreview,
    StructureChange,
    StructureChannelType,
    StructureDisposition,
    StructureEntry,
    StructureFailure,
    StructureItem,
    StructureOutcome,
    StructureRead,
    StructureThread,
} from "@neonflux/backend/dashboard-contracts"
import type { ConvexReactClient } from "convex/react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { DragEvent, KeyboardEvent } from "react"
import { dashboardApi, sessionIdentity } from "./dashboard-api"
import type { SectionProps } from "./dashboard-sections"
import { useStoredDraft } from "./drafts"
import { FluxerChannelGlyph, FluxerDragGrip, FluxerLockIcon } from "./fluxer-glyphs"
import type { ConnectionStatus } from "./live-client"
import { registerLiveCacheCleaner, useLiveQuery } from "./live-query"
import { mentionText } from "./mentions"
import { canAnimateUi, useAnimatedMount, useFlipOrder } from "./neonflux-art"
import { SectionSkeleton } from "./section-skeleton"
import { changeText, diffRows } from "./structure-diff"
import { localTime } from "./time"

const AUTO_READ_COOLDOWN_MS = 60 * 1000
const REQUEST_SAFETY_TIMEOUT_MS = 15_000
const THREADS_SAFETY_TIMEOUT_MS = 10_000
const COOLDOWN_NOTE_MS = 6_000
const MAX_UNDO_STEPS = 50
const UNDO_COALESCE_MS = 800

const lastAutoReadByClient = new WeakMap<ConvexReactClient, Map<string, number>>()
registerLiveCacheCleaner((client) => {
    lastAutoReadByClient.delete(client)
})

const kinds: Record<StructureChannelType, string> = {
    category: "Category",
    text: "Text",
    voice: "Voice",
    stage: "Stage",
    announcement: "Announcement",
    forum: "Forum",
    media: "Media",
    link: "Link",
}

const kindTitles: Record<StructureChannelType, string> = {
    category: "Category",
    text: "Text channel",
    voice: "Voice channel",
    stage: "Stage channel",
    announcement: "Announcement channel",
    forum: "Forum channel",
    media: "Media channel",
    link: "Link channel",
}

const failures: Record<StructureFailure, string> = {
    unanswered: "NeonFlux did not answer. Check that the bot is online, then check again",
    access: "NeonFlux could not find you in the server, so it cannot show or change the structure for you",
    error: "NeonFlux could not read the server right now. Check again shortly",
    uncertain:
        "NeonFlux could not confirm what this save changed. Check the server before saving again. NeonFlux never repeats a change on its own",
}

const working = {
    read: "Asking NeonFlux to read the server…",
    threads: "Asking NeonFlux for closed threads…",
    save: "Waiting for NeonFlux to save your changes…",
}

const dispositions: Record<StructureDisposition, string> = {
    apply: "Will be saved",
    skip: "Already so",
    conflict: "Conflicts",
    blocked: "Blocked",
    refused: "Refused",
}

const dispositionPriority: Record<StructureDisposition, number> = {
    refused: 5,
    blocked: 4,
    conflict: 3,
    apply: 2,
    skip: 1,
}

const outcomes: Record<StructureOutcome, string> = {
    applied: "Saved",
    skipped: "Already so",
    conflict: "Not saved, changed elsewhere",
    blocked: "Not saved",
    refused: "Not saved",
    failed: "Failed",
    uncertain: "Outcome unknown",
}

type StructureRequestResult = {
    status: "queued" | "already_queued" | "cooldown"
    retryAfterMs?: number
}

type DropPosition = "before" | "into" | "after"
type DropTarget = { id: string; position: DropPosition } | "top-level"

function readRequestResult(result: unknown): StructureRequestResult {
    if (
        result !== null &&
        typeof result === "object" &&
        "status" in result &&
        (result.status === "queued" || result.status === "already_queued" || result.status === "cooldown")
    ) {
        const retryAfterMs =
            "retryAfterMs" in result && typeof result.retryAfterMs === "number" ? result.retryAfterMs : undefined
        return retryAfterMs !== undefined ? { status: result.status, retryAfterMs } : { status: result.status }
    }
    return { status: "queued" }
}

const entriesOf = (read: StructureRead): StructureEntry[] =>
    read.channels.map(({ id, type, name, parentId }) => ({ id, type, name, parentId }))

const siblings = (layout: readonly StructureEntry[], parentId: string | null) =>
    layout.filter((entry) => entry.parentId === parentId)

/** The layout with one entry moved under parentId at index among its new siblings. Categories stay at the top level and keep their channels */
function moveEntry(
    layout: readonly StructureEntry[],
    id: string,
    parentId: string | null,
    index: number,
): StructureEntry[] {
    const target = layout.find((entry) => entry.id === id)
    if (!target) return [...layout]
    const groups = new Map<string | null, StructureEntry[]>()
    for (const entry of layout) {
        if (entry.id !== id) groups.set(entry.parentId, [...(groups.get(entry.parentId) ?? []), entry])
    }
    const moved = { ...target, parentId }
    const list = groups.get(parentId) ?? []
    list.splice(Math.max(0, Math.min(index, list.length)), 0, moved)
    groups.set(parentId, list)
    return (groups.get(null) ?? []).flatMap((top) => [
        top,
        ...(top.type === "category" ? (groups.get(top.id) ?? []) : []),
    ])
}

/** Restores a single entry's name and position relative to its original base siblings while preserving sibling order */
function revertSingleEntry(
    baseEntries: readonly StructureEntry[],
    layout: readonly StructureEntry[],
    id: string,
): StructureEntry[] {
    const baseEntry = baseEntries.find((entry) => entry.id === id)
    if (!baseEntry) return [...layout]
    const renamed = layout.map((entry) => (entry.id === id ? { ...entry, name: baseEntry.name } : entry))
    const targetParent =
        baseEntry.type === "category"
            ? null
            : baseEntry.parentId !== null && renamed.some((entry) => entry.id === baseEntry.parentId)
              ? baseEntry.parentId
              : null
    const baseSiblings = siblings(baseEntries, targetParent)
    const baseIndex = baseSiblings.findIndex((entry) => entry.id === id)
    const restTargetSiblings = siblings(
        renamed.filter((entry) => entry.id !== id),
        targetParent,
    )
    let insertIndex = 0
    if (baseIndex > 0) {
        for (let i = baseIndex - 1; i >= 0; i--) {
            const pred = baseSiblings[i]
            if (!pred) continue
            const found = restTargetSiblings.findIndex((entry) => entry.id === pred.id)
            if (found >= 0) {
                insertIndex = found + 1
                break
            }
        }
    }
    return moveEntry(renamed, id, targetParent, insertIndex)
}

function resolveDropPosition(
    moving: StructureEntry,
    onto: StructureEntry,
    clientY: number,
    rect: DOMRect,
): DropPosition {
    // JSDOM or zero-height fallback uses deterministic Fluxer placement
    if (rect.height <= 0 || !Number.isFinite(clientY) || clientY === 0) {
        return moving.type !== "category" && onto.type === "category" ? "into" : "before"
    }
    const ratio = (clientY - rect.top) / rect.height
    if (moving.type !== "category" && onto.type === "category") {
        return ratio < 0.35 ? "before" : "into"
    }
    return ratio < 0.5 ? "before" : "after"
}

function computeDropDestination(
    layout: readonly StructureEntry[],
    moving: StructureEntry,
    onto: StructureEntry,
    position: DropPosition,
): { parentId: string | null; index: number } | null {
    if (moving.id === onto.id) return null
    if (moving.type === "category" && onto.parentId === moving.id) return null
    const rest = layout.filter((entry) => entry.id !== moving.id)
    if (moving.type === "category") {
        const anchorId = onto.parentId ?? onto.id
        const anchorIndex = siblings(rest, null).findIndex((entry) => entry.id === anchorId)
        if (anchorIndex < 0) return null
        return { parentId: null, index: position === "after" ? anchorIndex + 1 : anchorIndex }
    }
    if (onto.type === "category") {
        if (position === "into") return { parentId: onto.id, index: 0 }
        const catIndex = siblings(rest, null).findIndex((entry) => entry.id === onto.id)
        if (catIndex < 0) return null
        return { parentId: null, index: position === "after" ? catIndex + 1 : catIndex }
    }
    const targetParent = onto.parentId
    const targetIndex = siblings(rest, targetParent).findIndex((entry) => entry.id === onto.id)
    if (targetIndex < 0) return null
    return { parentId: targetParent, index: position === "after" ? targetIndex + 1 : targetIndex }
}

function RefreshIcon() {
    return (
        <svg className="inline-refresh-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
            <path
                d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5V6H10"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </svg>
    )
}

function SpinnerIcon() {
    return (
        <svg className="btn-spinner" viewBox="0 0 16 16" width="12" height="12" fill="none" aria-hidden="true">
            <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeOpacity="0.26" strokeWidth="1.9" />
            <path d="M13.5 8A5.5 5.5 0 0 0 8 2.5" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
        </svg>
    )
}

function formatCompactChange(change: StructureChange): string {
    if (change.type === "rename") return `${change.from} → ${change.to}`
    const fromParent = change.from.parentName ?? "Top level"
    const toParent = change.to.parentName ?? "Top level"
    if (fromParent !== toParent) return `${fromParent} → ${toParent}`
    return change.to.afterName ? `Moved after ${change.to.afterName}` : "Moved to first"
}

/** Fluxer-native channel sidebar workbench for reading, renaming, and reordering server categories and channels */
export function StructureSection({
    client,
    sessionToken,
    serverId,
    connected,
    connectionStatus,
    catalog,
}: SectionProps) {
    const { data, error, fresh } = useLiveQuery(client, dashboardApi.structure, { sessionToken, serverId })
    const status: ConnectionStatus = connectionStatus ?? (connected ? "live" : "offline")
    const isConnecting = status === "connecting" || status === "reconnecting"
    const base = useStoredDraft<{ readAt: number; entries: StructureEntry[] } | null>("base", null)
    const draft = useStoredDraft<StructureEntry[] | null>("draft", null)

    const [preview, setPreview] = useState<DashboardStructurePreview | "loading">()
    const [problem, setProblem] = useState("")
    const [announcement, setAnnouncement] = useState("")
    const [sent, setSent] = useState<number>()
    const [kept, setKept] = useState<ReadonlySet<string>>()

    // Optimistic 0ms refresh & closed-threads states
    const [requesting, setRequesting] = useState(false)
    const [saving, setSaving] = useState(false)
    const [cooldownNote, setCooldownNote] = useState(false)
    const [loadingThreadsFor, setLoadingThreadsFor] = useState<string | null>(null)
    const mountedRef = useRef(true)
    const requestInFlightRef = useRef(false)
    const requestSeqRef = useRef(0)
    const autoRequestSeqRef = useRef(0)
    const cooldownSeqRef = useRef(0)
    const threadsInFlightRef = useRef(false)
    const threadsSeqRef = useRef(0)
    const reviewInFlightRef = useRef(false)
    const reviews = useRef(0)
    const saveInFlightRef = useRef(false)
    const saveSeqRef = useRef(0)
    const requestBaselineReadAtRef = useRef<number | null>(null)
    const requestBaselineStateRef = useRef<string | null>(null)
    const requestBaselineRequestedAtRef = useRef<number | null>(null)
    const threadsBaselineRequestedAtRef = useRef<number | null>(null)
    const requestTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const cooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const threadsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

    // Workbench UI states
    const [selectedId, setSelectedId] = useState<string | null>(null)
    const [editingId, setEditingId] = useState<string | null>(null)
    const [editingValue, setEditingValue] = useState("")
    const [editingInitial, setEditingInitial] = useState("")
    const [searchQuery, setSearchQuery] = useState("")
    const [collapsedCategories, setCollapsedCategories] = useState<ReadonlySet<string>>(() => new Set())
    const [collapsedThreads, setCollapsedThreads] = useState<ReadonlySet<string>>(() => new Set())
    const [dragged, setDragged] = useState<string>()
    const [dropTarget, setDropTarget] = useState<DropTarget>()
    const [undoStack, setUndoStack] = useState<Array<StructureEntry[] | null>>([])
    const lastCoalesceRef = useRef<{ key: string; at: number } | null>(null)

    const [inspect, setInspect] = useState(false)
    const backToChannels = useRef<HTMLButtonElement>(null)
    const treeRef = useRef<HTMLOListElement | null>(null)
    const inlineInputRef = useRef<HTMLInputElement | null>(null)
    const pendingFocusRowIdRef = useRef<string | null>(null)
    const inlineClosedRef = useRef(true)
    const sessionTokenRef = useRef(sessionToken)
    sessionTokenRef.current = sessionToken
    const sessionKey = sessionIdentity(sessionToken)
    const scopeIdentity = `${sessionKey}:${serverId}`

    const clearRequestTimer = useCallback(() => {
        if (requestTimerRef.current !== null) {
            clearTimeout(requestTimerRef.current)
            requestTimerRef.current = null
        }
    }, [])

    const clearCooldownTimer = useCallback(() => {
        if (cooldownTimerRef.current !== null) {
            clearTimeout(cooldownTimerRef.current)
            cooldownTimerRef.current = null
        }
    }, [])

    const clearThreadsTimer = useCallback(() => {
        if (threadsTimerRef.current !== null) {
            clearTimeout(threadsTimerRef.current)
            threadsTimerRef.current = null
        }
    }, [])

    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
            requestInFlightRef.current = false
            threadsInFlightRef.current = false
            reviewInFlightRef.current = false
            saveInFlightRef.current = false
            requestSeqRef.current++
            autoRequestSeqRef.current++
            cooldownSeqRef.current++
            threadsSeqRef.current++
            reviews.current++
            saveSeqRef.current++
            clearRequestTimer()
            clearCooldownTimer()
            clearThreadsTimer()
        }
    }, [clearRequestTimer, clearCooldownTimer, clearThreadsTimer])

    // Reset transient UI state when switching servers or sessions
    const prevScopeRef = useRef(scopeIdentity)
    useEffect(() => {
        if (prevScopeRef.current === scopeIdentity) return
        prevScopeRef.current = scopeIdentity
        requestInFlightRef.current = false
        threadsInFlightRef.current = false
        reviewInFlightRef.current = false
        saveInFlightRef.current = false
        requestSeqRef.current++
        autoRequestSeqRef.current++
        cooldownSeqRef.current++
        threadsSeqRef.current++
        reviews.current++
        saveSeqRef.current++
        pendingFocusRowIdRef.current = null
        inlineClosedRef.current = true
        clearRequestTimer()
        clearCooldownTimer()
        clearThreadsTimer()
        setSelectedId(null)
        setInspect(false)
        setEditingId(null)
        setSearchQuery("")
        setCollapsedCategories(new Set())
        setCollapsedThreads(new Set())
        setDragged(undefined)
        setDropTarget(undefined)
        setUndoStack([])
        setPreview(undefined)
        setProblem("")
        setRequesting(false)
        setSaving(false)
        setCooldownNote(false)
        setLoadingThreadsFor(null)
        setKept(undefined)
        setSent(undefined)
    }, [scopeIdentity, clearRequestTimer, clearCooldownTimer, clearThreadsTimer])

    const read = data?.read ?? null
    const busy = data?.state === "queued" || data?.state === "applying"
    const isChecking = requesting || (busy && data?.work === "read")

    const sendRequest = useCallback(
        (manual: boolean): Promise<boolean> => {
            if (manual) {
                if (requestInFlightRef.current || requesting || busy || saving || !connected)
                    return Promise.resolve(false)
                requestInFlightRef.current = true
                setProblem("")
                clearCooldownTimer()
                setCooldownNote(false)
                setRequesting(true)
                requestBaselineReadAtRef.current = read?.readAt ?? null
                requestBaselineStateRef.current = data?.state ?? null
                requestBaselineRequestedAtRef.current = data?.requestedAt ?? null
                clearRequestTimer()
                const seq = ++requestSeqRef.current
                requestTimerRef.current = setTimeout(() => {
                    requestTimerRef.current = null
                    if (!mountedRef.current || requestSeqRef.current !== seq) return
                    requestInFlightRef.current = false
                    setRequesting(false)
                }, REQUEST_SAFETY_TIMEOUT_MS)
                return client
                    .mutation(dashboardApi.requestStructure, { sessionToken: sessionTokenRef.current, serverId })
                    .then(
                        (rawResult: unknown) => {
                            if (!mountedRef.current || requestSeqRef.current !== seq) return false
                            const result = readRequestResult(rawResult)
                            if (result.status === "cooldown") {
                                requestInFlightRef.current = false
                                clearRequestTimer()
                                setRequesting(false)
                                setCooldownNote(true)
                                clearCooldownTimer()
                                const cooldownSeq = ++cooldownSeqRef.current
                                cooldownTimerRef.current = setTimeout(() => {
                                    cooldownTimerRef.current = null
                                    if (!mountedRef.current || cooldownSeqRef.current !== cooldownSeq) return
                                    setCooldownNote(false)
                                }, COOLDOWN_NOTE_MS)
                            }
                            return true
                        },
                        () => {
                            if (!mountedRef.current || requestSeqRef.current !== seq) return false
                            requestInFlightRef.current = false
                            clearRequestTimer()
                            setRequesting(false)
                            setProblem(
                                "NeonFlux could not be asked to read the server. Refresh your sign-in or try again",
                            )
                            return false
                        },
                    )
            }

            if (requestInFlightRef.current || requesting || busy || saving || !connected) return Promise.resolve(false)
            requestInFlightRef.current = true
            setProblem("")
            const seq = ++autoRequestSeqRef.current
            return client
                .mutation(dashboardApi.requestStructure, { sessionToken: sessionTokenRef.current, serverId })
                .then(
                    () => {
                        if (!mountedRef.current || autoRequestSeqRef.current !== seq) return false
                        requestInFlightRef.current = false
                        return true
                    },
                    () => {
                        if (!mountedRef.current || autoRequestSeqRef.current !== seq) return false
                        requestInFlightRef.current = false
                        setProblem("NeonFlux could not be asked to read the server. Refresh your sign-in or try again")
                        return false
                    },
                )
        },
        [
            client,
            serverId,
            requesting,
            busy,
            saving,
            connected,
            read?.readAt,
            data?.state,
            data?.requestedAt,
            clearRequestTimer,
            clearCooldownTimer,
        ],
    )

    // Clear optimistic requesting once the live subscription catches up or advances
    useEffect(() => {
        if (!requesting) return
        const readAdvanced =
            read !== null &&
            requestBaselineReadAtRef.current !== null &&
            read.readAt !== requestBaselineReadAtRef.current
        const firstReadArrived = read !== null && requestBaselineReadAtRef.current === null
        const newFailure =
            data?.state === "failed" &&
            (requestBaselineStateRef.current !== "failed" || data.requestedAt !== requestBaselineRequestedAtRef.current)
        if (data?.state === "queued" || data?.state === "applying" || readAdvanced || firstReadArrived || newFailure) {
            requestInFlightRef.current = false
            clearRequestTimer()
            setRequesting(false)
        }
    }, [requesting, data?.state, data?.requestedAt, read, clearRequestTimer])

    // Clear optimistic closed-threads loading once the page arrives or request settles
    useEffect(() => {
        if (!loadingThreadsFor) return
        const loaded = data?.archived.some((page) => page.channelId === loadingThreadsFor)
        const settled =
            data !== undefined &&
            data !== null &&
            data.requestedAt !== threadsBaselineRequestedAtRef.current &&
            (data.state === "failed" || (data.state === "done" && data.work === "threads"))
        if (loaded || settled) {
            threadsInFlightRef.current = false
            clearThreadsTimer()
            setLoadingThreadsFor(null)
        }
    }, [loadingThreadsFor, data?.archived, data?.state, data?.work, data?.requestedAt, clearThreadsTimer])

    // 60s auto-read cooldown on mount (bypassed on failed state, never burned on rejected request)
    const autoRequestedRef = useRef<string | undefined>(undefined)
    useEffect(() => {
        if (!connected || !fresh) return
        const scopeKey = `${sessionKey}:${serverId}`
        if (autoRequestedRef.current === scopeKey) return
        autoRequestedRef.current = scopeKey
        if (requestInFlightRef.current || requesting || saving) return
        if (data?.state === "queued" || data?.state === "applying") return
        const now = Date.now()
        if (data?.state !== "failed") {
            if (data?.read && now - data.read.readAt < AUTO_READ_COOLDOWN_MS) return
            const seen = lastAutoReadByClient.get(client)?.get(scopeKey)
            if (seen !== undefined && now - seen < AUTO_READ_COOLDOWN_MS) return
        }
        void sendRequest(false).then((ok) => {
            if (!ok) return
            let clientMap = lastAutoReadByClient.get(client)
            if (!clientMap) {
                clientMap = new Map()
                lastAutoReadByClient.set(client, clientMap)
            }
            clientMap.set(scopeKey, Date.now())
        })
    }, [
        connected,
        fresh,
        requesting,
        saving,
        data?.state,
        data?.read?.readAt,
        client,
        sessionKey,
        serverId,
        sendRequest,
    ])

    // A sent draft ends once its results arrive, and stays to send again when the save failed before it was claimed
    const { clear: clearBase, set: storeBase, value: started } = base
    const { clear: clearDraft, set: storeDraft, value: drafted } = draft
    useEffect(() => {
        if (sent === undefined) return
        if (data?.save && data.save.requestedAt >= sent) {
            clearBase()
            clearDraft()
            setSent(undefined)
            setUndoStack([])
            setKept(undefined)
        } else if (data && data.requestedAt >= sent && data.state === "failed") {
            if (started && drafted) {
                storeBase(started)
                storeDraft(drafted)
            }
            setSent(undefined)
        } else if (!busy && data && data.requestedAt > sent) {
            setSent(undefined)
        }
    }, [
        sent,
        busy,
        data,
        data?.save?.requestedAt,
        data?.requestedAt,
        data?.state,
        clearBase,
        clearDraft,
        storeBase,
        storeDraft,
        started,
        drafted,
    ])

    const layout = useMemo(() => draft.value ?? (read ? entriesOf(read) : []), [draft.value, read])
    const byId = useMemo(() => new Map(layout.map((entry) => [entry.id, entry])), [layout])
    const current = useMemo(() => new Map(read?.channels.map((channel) => [channel.id, channel])), [read])
    const categories = useMemo(() => siblings(layout, null).filter((entry) => entry.type === "category"), [layout])

    const nameOf = useCallback((id: string) => current.get(id)?.name ?? byId.get(id)?.name ?? id, [current, byId])
    const editable = useCallback(
        (id: string) => connected && !busy && !saving && sent === undefined && Boolean(current.get(id)?.manage),
        [connected, busy, saving, sent, current],
    )

    // Keep an active selection whenever channels are loaded
    const effectiveSelectedId = selectedId && byId.has(selectedId) ? selectedId : (layout[0]?.id ?? null)
    const selectedEntry = effectiveSelectedId ? (byId.get(effectiveSelectedId) ?? null) : null

    // Focus and select inline rename input on open, and restore focus to the row on commit or cancel
    useEffect(() => {
        if (editingId) {
            const input = inlineInputRef.current
            if (!input) return
            input.focus()
            input.select()
            return
        }
        const targetId = pendingFocusRowIdRef.current
        if (!targetId) return
        pendingFocusRowIdRef.current = null
        treeRef.current?.querySelector<HTMLElement>(`[data-channel-id="${targetId}"]`)?.focus()
    }, [editingId])

    // An edit or a discard ends the review, and the answer to a review asked before it is ignored
    const endReview = useCallback(() => {
        reviews.current++
        reviewInFlightRef.current = false
        setPreview(undefined)
    }, [])

    const edit = useCallback(
        (next: StructureEntry[], options?: { coalesceKey?: string }) => {
            const now = Date.now()
            const shouldCoalesce =
                Boolean(options?.coalesceKey) &&
                lastCoalesceRef.current !== null &&
                lastCoalesceRef.current.key === options?.coalesceKey &&
                now - lastCoalesceRef.current.at < UNDO_COALESCE_MS
            if (!shouldCoalesce) {
                const snapshot = draft.value ? draft.value.map((entry) => ({ ...entry })) : null
                setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_STEPS - 1)), snapshot])
            }
            lastCoalesceRef.current = options?.coalesceKey ? { key: options.coalesceKey, at: now } : null
            if (!base.value && read) base.set({ readAt: read.readAt, entries: entriesOf(read) })
            draft.set(next)
            endReview()
        },
        [base, draft, read, endReview],
    )

    const undo = useCallback(() => {
        if (undoStack.length === 0 || !connected || busy || saving || sent !== undefined) return
        const previous = undoStack[undoStack.length - 1] ?? null
        setUndoStack((prev) => prev.slice(0, -1))
        lastCoalesceRef.current = null
        inlineClosedRef.current = true
        pendingFocusRowIdRef.current = null
        setEditingId(null)
        if (previous === null) {
            base.clear()
            draft.clear()
            setKept(undefined)
        } else {
            draft.set(previous)
        }
        endReview()
        setAnnouncement("Undid last change")
    }, [undoStack, connected, busy, saving, sent, base, draft, endReview])

    const move = useCallback(
        (id: string, parentId: string | null, index: number) => {
            const next = moveEntry(layout, id, parentId, index)
            const list = siblings(next, parentId)
            edit(next)
            if (parentId !== null) {
                setCollapsedCategories((prev) => {
                    if (!prev.has(parentId)) return prev
                    const updated = new Set(prev)
                    updated.delete(parentId)
                    return updated
                })
            }
            setAnnouncement(
                `${nameOf(id)} moved to ${parentId ? nameOf(parentId) : "the top level"}, position ${list.findIndex((entry) => entry.id === id) + 1} of ${list.length}`,
            )
        },
        [layout, edit, nameOf],
    )

    const discard = useCallback(() => {
        if (saving || sent !== undefined) return
        base.clear()
        draft.clear()
        endReview()
        setSent(undefined)
        setKept(undefined)
        setUndoStack([])
        inlineClosedRef.current = true
        pendingFocusRowIdRef.current = null
        setEditingId(null)
        lastCoalesceRef.current = null
    }, [saving, sent, base, draft, endReview])

    const startInlineRename = useCallback(
        (entry: StructureEntry) => {
            if (!editable(entry.id)) return
            inlineClosedRef.current = false
            pendingFocusRowIdRef.current = null
            setSelectedId(entry.id)
            setEditingId(entry.id)
            setEditingValue(entry.name)
            setEditingInitial(entry.name)
        },
        [editable],
    )

    const commitInlineRename = useCallback(
        (restoreFocus = true) => {
            if (!editingId || inlineClosedRef.current) return
            inlineClosedRef.current = true
            const targetId = editingId
            const nextName = editingValue
            const initialName = editingInitial
            pendingFocusRowIdRef.current = restoreFocus ? targetId : null
            setEditingId(null)
            if (nextName !== initialName && editable(targetId)) {
                edit(layout.map((item) => (item.id === targetId ? { ...item, name: nextName } : item)))
            }
        },
        [editingId, editingValue, editingInitial, editable, edit, layout],
    )

    const cancelInlineRename = useCallback(
        (restoreFocus = true) => {
            if (!editingId || inlineClosedRef.current) return
            inlineClosedRef.current = true
            pendingFocusRowIdRef.current = restoreFocus ? editingId : null
            setEditingId(null)
        },
        [editingId],
    )

    const named = useMemo(() => draft.value?.map((entry) => ({ ...entry, name: entry.name.trim() })), [draft.value])
    const invalid = Boolean(named?.some((entry) => !entry.name || entry.name.length > 100))

    // Live diff marks & structured changes computed identically to backend preview/save
    const fixedPredicate = useCallback((id: string) => !current.get(id)?.manage, [current])
    const diffList = useMemo(
        () => (base.value && named ? diffRows(base.value.entries, named, fixedPredicate) : []),
        [base.value, named, fixedPredicate],
    )
    const marks = useMemo(() => new Map(diffList.map((row) => [row.id, row.marks] as const)), [diffList])
    const pendingChanges = useMemo(
        () => (base.value && named ? structureChanges(base.value.entries, named, fixedPredicate) : []),
        [base.value, named, fixedPredicate],
    )
    const changesByChannel = useMemo(() => {
        const grouped = new Map<string, StructureChange[]>()
        for (const change of pendingChanges) {
            grouped.set(change.channelId, [...(grouped.get(change.channelId) ?? []), change])
        }
        return grouped
    }, [pendingChanges])

    // Changes only keeps a row on screen after its mark goes, so the row being edited does not vanish under the cursor
    const only = kept !== undefined && Boolean(draft.value)
    const markKey = useMemo(() => [...marks.keys()].join(","), [marks])
    useEffect(() => {
        if (!kept) return
        if (!drafted) setKept(undefined)
        else if ([...marks.keys()].some((id) => !kept.has(id))) setKept(new Set([...kept, ...marks.keys()]))
    }, [kept, drafted, markKey, marks])

    const normalizedSearch = searchQuery.trim().toLowerCase()
    const matchesSearchDirect = useCallback(
        (entry: StructureEntry): boolean => {
            if (!normalizedSearch) return true
            if (entry.name.toLowerCase().includes(normalizedSearch)) return true
            const entryThreads = read?.threads.filter((thread) => thread.parentId === entry.id) ?? []
            return entryThreads.some((thread) => thread.name.toLowerCase().includes(normalizedSearch))
        },
        [normalizedSearch, read?.threads],
    )

    const matchesChangesOnly = useCallback(
        (entry: StructureEntry): boolean => {
            if (!only) return true
            const listed = (id: string) => marks.has(id) || Boolean(kept?.has(id))
            return listed(entry.id) || siblings(layout, entry.id).some((child) => listed(child.id))
        },
        [only, marks, kept, layout],
    )

    const shown = useCallback(
        (entry: StructureEntry): boolean => {
            if (!matchesChangesOnly(entry)) return false
            if (!normalizedSearch) return true
            if (matchesSearchDirect(entry)) return true
            if (entry.type === "category") {
                return siblings(layout, entry.id).some(
                    (child) => matchesChangesOnly(child) && matchesSearchDirect(child),
                )
            }
            // If parent category matched directly, keep its children visible under search
            if (entry.parentId !== null) {
                const parent = byId.get(entry.parentId)
                if (parent && parent.name.toLowerCase().includes(normalizedSearch)) return true
            }
            return false
        },
        [matchesChangesOnly, normalizedSearch, matchesSearchDirect, layout, byId],
    )

    const isCategoryCollapsed = useCallback(
        (categoryId: string): boolean => {
            if (normalizedSearch) return false
            return collapsedCategories.has(categoryId)
        },
        [normalizedSearch, collapsedCategories],
    )

    const toggleCategoryCollapse = useCallback((categoryId: string) => {
        setCollapsedCategories((prev) => {
            const next = new Set(prev)
            if (next.has(categoryId)) next.delete(categoryId)
            else next.add(categoryId)
            return next
        })
    }, [])

    const allCategoriesCollapsed =
        categories.length > 0 && categories.every((category) => collapsedCategories.has(category.id))

    const toggleAllCategories = useCallback(() => {
        if (allCategoriesCollapsed) setCollapsedCategories(new Set())
        else setCollapsedCategories(new Set(categories.map((category) => category.id)))
    }, [allCategoriesCollapsed, categories])

    const toggleThreadCollapse = useCallback((channelId: string) => {
        setCollapsedThreads((prev) => {
            const next = new Set(prev)
            if (next.has(channelId)) next.delete(channelId)
            else next.add(channelId)
            return next
        })
    }, [])

    // Flat ordered list of visible rows (for keyboard navigation & empty-state detection)
    const visibleTopLevel = useMemo(() => siblings(layout, null).filter(shown), [layout, shown])
    const visibleRows = useMemo(() => {
        const list: StructureEntry[] = []
        for (const top of visibleTopLevel) {
            list.push(top)
            if (top.type === "category" && !isCategoryCollapsed(top.id)) {
                for (const child of siblings(layout, top.id).filter(shown)) list.push(child)
            }
        }
        return list
    }, [visibleTopLevel, layout, shown, isCategoryCollapsed])

    // Keep at least one visible tree row reachable via Tab even when the selected item is filtered or collapsed away
    const focusableRowId = useMemo(() => {
        if (effectiveSelectedId && visibleRows.some((entry) => entry.id === effectiveSelectedId)) {
            return effectiveSelectedId
        }
        return visibleRows[0]?.id ?? null
    }, [effectiveSelectedId, visibleRows])

    const orderKey = visibleRows.map((entry) => `${entry.id}:${entry.parentId ?? ""}`).join("|")
    useFlipOrder(treeRef, orderKey)

    const review = useCallback(() => {
        if (!base.value || !named || !connected || busy || saving || sent !== undefined || reviewInFlightRef.current)
            return
        reviewInFlightRef.current = true
        const ticket = ++reviews.current
        setPreview("loading")
        setProblem("")
        client
            .query(dashboardApi.structurePreview, {
                sessionToken: sessionTokenRef.current,
                serverId,
                base: base.value.entries,
                draft: named,
            })
            .then(
                (result) => {
                    if (!mountedRef.current || ticket !== reviews.current) return
                    reviewInFlightRef.current = false
                    if (result) setPreview(result)
                    else {
                        setPreview(undefined)
                        setProblem("NeonFlux has not read the server yet. Check again first")
                    }
                },
                () => {
                    if (!mountedRef.current || ticket !== reviews.current) return
                    reviewInFlightRef.current = false
                    setPreview(undefined)
                    setProblem("The review could not be loaded. Refresh your sign-in or try again")
                },
            )
    }, [base.value, named, connected, busy, saving, sent, client, serverId])

    const save = useCallback(() => {
        if (!base.value || !named || !connected || busy || saving || sent !== undefined || saveInFlightRef.current)
            return
        saveInFlightRef.current = true
        setSaving(true)
        setProblem("")
        const seq = ++saveSeqRef.current
        client
            .mutation(dashboardApi.saveStructure, {
                sessionToken: sessionTokenRef.current,
                serverId,
                base: base.value.entries,
                draft: named,
            })
            .then(
                (result) => {
                    if (!mountedRef.current || saveSeqRef.current !== seq) return
                    saveInFlightRef.current = false
                    setSaving(false)
                    if (!result.queued) {
                        setProblem("NeonFlux is still working on your last request. Save again when it finishes")
                        return
                    }
                    // The draft leaves this tab's storage, and stays on screen until its results arrive
                    base.forget()
                    draft.forget()
                    setPreview(undefined)
                    setSent(result.requestedAt)
                },
                () => {
                    if (!mountedRef.current || saveSeqRef.current !== seq) return
                    saveInFlightRef.current = false
                    setSaving(false)
                    setProblem("The changes could not be saved. Refresh your sign-in or try again")
                },
            )
    }, [base, draft, named, connected, busy, saving, sent, client, serverId])

    const requestClosedThreads = useCallback(
        (channelId: string) => {
            if (busy || saving || !connected || loadingThreadsFor !== null || threadsInFlightRef.current) return
            threadsInFlightRef.current = true
            setProblem("")
            clearCooldownTimer()
            setCooldownNote(false)
            threadsBaselineRequestedAtRef.current = data?.requestedAt ?? null
            setLoadingThreadsFor(channelId)
            clearThreadsTimer()
            const seq = ++threadsSeqRef.current
            threadsTimerRef.current = setTimeout(() => {
                threadsTimerRef.current = null
                if (!mountedRef.current || threadsSeqRef.current !== seq) return
                threadsInFlightRef.current = false
                setLoadingThreadsFor((currentId) => (currentId === channelId ? null : currentId))
            }, THREADS_SAFETY_TIMEOUT_MS)
            client
                .mutation(dashboardApi.structureThreads, {
                    sessionToken: sessionTokenRef.current,
                    serverId,
                    channelId,
                })
                .then(
                    (rawResult: unknown) => {
                        if (!mountedRef.current || threadsSeqRef.current !== seq) return
                        const result = readRequestResult(rawResult)
                        if (result.status === "cooldown") {
                            threadsInFlightRef.current = false
                            clearThreadsTimer()
                            setLoadingThreadsFor((currentId) => (currentId === channelId ? null : currentId))
                            setCooldownNote(true)
                            clearCooldownTimer()
                            const cooldownSeq = ++cooldownSeqRef.current
                            cooldownTimerRef.current = setTimeout(() => {
                                cooldownTimerRef.current = null
                                if (!mountedRef.current || cooldownSeqRef.current !== cooldownSeq) return
                                setCooldownNote(false)
                            }, COOLDOWN_NOTE_MS)
                        }
                    },
                    () => {
                        if (!mountedRef.current || threadsSeqRef.current !== seq) return
                        threadsInFlightRef.current = false
                        clearThreadsTimer()
                        setLoadingThreadsFor((currentId) => (currentId === channelId ? null : currentId))
                        setProblem("Closed threads could not be requested. Try again")
                    },
                )
        },
        [
            busy,
            saving,
            connected,
            loadingThreadsFor,
            data?.requestedAt,
            client,
            serverId,
            clearThreadsTimer,
            clearCooldownTimer,
        ],
    )

    // Reasons name channels and roles as mentions
    const reason = useCallback(
        (text: string) =>
            mentionText(text, {
                channels: [...(read?.channels ?? []), ...layout, ...(catalog?.channels ?? [])],
                roles: catalog?.roles,
            }),
        [read?.channels, layout, catalog?.channels, catalog?.roles],
    )

    const activePreview = preview && preview !== "loading" ? preview : undefined
    const lastPreviewRef = useRef<DashboardStructurePreview | undefined>(activePreview)
    if (activePreview) lastPreviewRef.current = activePreview
    const previewPresence = useAnimatedMount(Boolean(read && activePreview), 220)
    const shownPreview = activePreview ?? lastPreviewRef.current

    const lastDraftReadAtRef = useRef<number | undefined>(undefined)
    if (read && draft.value) lastDraftReadAtRef.current = base.value?.readAt ?? read.readAt
    const draftNotePresence = useAnimatedMount(Boolean(read && draft.value), 220)
    const displayedDraftReadAt =
        (read && draft.value ? (base.value?.readAt ?? read.readAt) : lastDraftReadAtRef.current) ?? read?.readAt

    const reviewedItemsByChannel = useMemo(() => {
        const map = new Map<string, StructureItem[]>()
        if (activePreview) {
            for (const item of activePreview.items) {
                map.set(item.change.channelId, [...(map.get(item.change.channelId) ?? []), item])
            }
        }
        return map
    }, [activePreview])

    const reviewedTextByChannel = useMemo(() => {
        const map = new Map<string, string[]>()
        for (const [channelId, items] of reviewedItemsByChannel) {
            map.set(
                channelId,
                items.map(
                    ({ change, disposition, reason: why }) =>
                        `${change.type === "rename" ? "Rename" : "Move"}: ${dispositions[disposition]}${why ? ` (${reason(why)})` : ""}`,
                ),
            )
        }
        return map
    }, [reviewedItemsByChannel, reason])

    const summaryItems = useMemo(() => {
        if (!shownPreview) return []
        return (Object.keys(dispositions) as StructureDisposition[]).flatMap((kind) => {
            const count = shownPreview.items.filter((item) => item.disposition === kind).length
            return count ? [{ kind, label: `${dispositions[kind]}: ${count}` }] : []
        })
    }, [shownPreview])

    const selectAndReveal = useCallback(
        (id: string) => {
            setSelectedId(id)
            const entry = byId.get(id)
            if (entry?.parentId) {
                setCollapsedCategories((prev) => {
                    if (!prev.has(entry.parentId!)) return prev
                    const next = new Set(prev)
                    next.delete(entry.parentId!)
                    return next
                })
            }
            const rowEl = treeRef.current?.querySelector<HTMLElement>(`[data-channel-id="${id}"]`)
            if (rowEl && typeof rowEl.scrollIntoView === "function") {
                rowEl.scrollIntoView({ block: "nearest", behavior: canAnimateUi() ? "smooth" : "auto" })
            }
        },
        [byId],
    )

    const revertRow = useCallback(
        (id: string) => {
            if (!base.value || !connected || busy || saving || sent !== undefined) return
            const next = revertSingleEntry(base.value.entries, layout, id)
            edit(next)
            setAnnouncement(`Reverted changes to ${nameOf(id)}`)
        },
        [base.value, connected, busy, saving, sent, layout, edit, nameOf],
    )

    const returning = useRef(false)
    useEffect(() => {
        if (inspect) backToChannels.current?.focus()
        else if (returning.current) {
            returning.current = false
            treeRef.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus()
        }
    }, [inspect])
    const returnToTree = () => {
        returning.current = true
        setInspect(false)
    }

    const handleWorkbenchKeyDown = useCallback(
        (event: KeyboardEvent<HTMLElement>) => {
            const target = event.target as HTMLElement | null
            const inTextControl =
                target !== null &&
                (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")
            if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "z") {
                if (inTextControl) return
                if (undoStack.length > 0) {
                    event.preventDefault()
                    undo()
                }
            }
        },
        [undoStack.length, undo],
    )

    const handleTreeKeyDown = useCallback(
        (event: KeyboardEvent<HTMLElement>) => {
            const target = event.target as HTMLElement | null
            if (
                target &&
                (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")
            ) {
                return
            }
            if (visibleRows.length === 0) return
            const activeId = target?.getAttribute("data-channel-id") ?? focusableRowId ?? effectiveSelectedId
            const currentIndex = activeId ? visibleRows.findIndex((entry) => entry.id === activeId) : -1
            const currentEntry = currentIndex >= 0 ? visibleRows[currentIndex] : visibleRows[0]

            if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
                if (!currentEntry || !editable(currentEntry.id)) return
                const sibs = siblings(layout, currentEntry.parentId)
                const sibIndex = sibs.findIndex((item) => item.id === currentEntry.id)
                const delta = event.key === "ArrowUp" ? -1 : 1
                const nextIndex = sibIndex + delta
                if (sibIndex < 0 || nextIndex < 0 || nextIndex >= sibs.length) return
                event.preventDefault()
                move(currentEntry.id, currentEntry.parentId, nextIndex)
                return
            }

            if (event.key === "ArrowDown") {
                event.preventDefault()
                const nextRow = visibleRows[Math.min(visibleRows.length - 1, currentIndex + 1)]
                if (nextRow) {
                    setSelectedId(nextRow.id)
                    treeRef.current?.querySelector<HTMLElement>(`[data-channel-id="${nextRow.id}"]`)?.focus()
                }
                return
            }

            if (event.key === "ArrowUp") {
                event.preventDefault()
                const prevRow = visibleRows[Math.max(0, currentIndex <= 0 ? 0 : currentIndex - 1)]
                if (prevRow) {
                    setSelectedId(prevRow.id)
                    treeRef.current?.querySelector<HTMLElement>(`[data-channel-id="${prevRow.id}"]`)?.focus()
                }
                return
            }

            if (event.key === "ArrowLeft" && currentEntry) {
                if (currentEntry.type === "category" && !isCategoryCollapsed(currentEntry.id)) {
                    event.preventDefault()
                    toggleCategoryCollapse(currentEntry.id)
                } else if (currentEntry.parentId) {
                    event.preventDefault()
                    setSelectedId(currentEntry.parentId)
                    treeRef.current?.querySelector<HTMLElement>(`[data-channel-id="${currentEntry.parentId}"]`)?.focus()
                }
                return
            }

            if (event.key === "ArrowRight" && currentEntry) {
                if (currentEntry.type === "category" && isCategoryCollapsed(currentEntry.id)) {
                    event.preventDefault()
                    toggleCategoryCollapse(currentEntry.id)
                }
                return
            }

            if (event.key === "F2" && currentEntry && editable(currentEntry.id)) {
                event.preventDefault()
                startInlineRename(currentEntry)
                return
            }

            if (
                event.key === "Enter" &&
                currentEntry &&
                editable(currentEntry.id) &&
                target?.hasAttribute("data-channel-id")
            ) {
                event.preventDefault()
                startInlineRename(currentEntry)
            }
        },
        [
            visibleRows,
            focusableRowId,
            effectiveSelectedId,
            editable,
            layout,
            move,
            isCategoryCollapsed,
            toggleCategoryCollapse,
            startInlineRename,
        ],
    )

    const draggedEntry = dragged ? byId.get(dragged) : undefined
    const showTopDropZone = Boolean(draggedEntry && draggedEntry.type !== "category" && draggedEntry.parentId !== null)

    const renderRowBadge = (entryId: string) => {
        const reviewedItems = reviewedItemsByChannel.get(entryId)
        if (reviewedItems && reviewedItems.length > 0) {
            const top = reviewedItems.reduce((best, item) =>
                dispositionPriority[item.disposition] > dispositionPriority[best.disposition] ? item : best,
            )
            return (
                <span className="fx-status-pill" data-disposition={top.disposition}>
                    {dispositions[top.disposition]}
                </span>
            )
        }
        const rowChanges = changesByChannel.get(entryId)
        if (!rowChanges || rowChanges.length === 0) return null
        const hasRename = rowChanges.some((change) => change.type === "rename")
        const hasMove = rowChanges.some((change) => change.type === "move")
        const pillText = hasRename && hasMove ? "Edited" : hasRename ? "Renamed" : "Moved"
        return (
            <span className="fx-status-pill is-draft" data-change-badge={pillText.toLowerCase()}>
                {pillText}
            </span>
        )
    }

    const renderNestedThreads = (entry: StructureEntry) => {
        if (!threadParents.has(entry.type) || !current.has(entry.id)) return null
        const activeThreads = read?.threads.filter((thread) => thread.parentId === entry.id) ?? []
        if (activeThreads.length === 0) return null
        if (collapsedThreads.has(entry.id) && !normalizedSearch) return null
        return (
            <ul className="fx-thread-list" aria-label={`Nested threads in ${nameOf(entry.id)}`}>
                {activeThreads.map((thread) => (
                    <li key={thread.id} className="fx-thread-item">
                        <FluxerChannelGlyph kind="thread" size={13} className="fx-thread-glyph" />
                        <span className="fx-thread-name">{thread.name}</span>
                        {thread.private && <span className="fx-tag">Private</span>}
                        {thread.archived && <span className="fx-tag">Closed</span>}
                    </li>
                ))}
            </ul>
        )
    }

    const renderRow = (entry: StructureEntry) => {
        const isCategory = entry.type === "category"
        const allowed = editable(entry.id)
        const list = siblings(layout, entry.parentId)
        const index = list.findIndex((item) => item.id === entry.id)
        const label = `${kinds[entry.type].toLowerCase()} ${nameOf(entry.id)}`
        const isSelected = effectiveSelectedId === entry.id
        const isInlineEditing = editingId === entry.id
        const isCollapsed = isCategory && isCategoryCollapsed(entry.id)
        const childCount = isCategory ? siblings(layout, entry.id).length : 0
        const activeThreads =
            !isCategory && threadParents.has(entry.type) && current.has(entry.id)
                ? (read?.threads.filter((thread) => thread.parentId === entry.id) ?? [])
                : []
        const threadsOpen = !collapsedThreads.has(entry.id) || Boolean(normalizedSearch)
        const missingFromRead = !current.has(entry.id)
        const locked = !missingFromRead && !current.get(entry.id)!.manage
        const rowDropPosition =
            dropTarget && dropTarget !== "top-level" && dropTarget.id === entry.id ? dropTarget.position : undefined

        const onDragStart = (event: DragEvent<HTMLDivElement>) => {
            if (!allowed || isInlineEditing) {
                event.preventDefault()
                return
            }
            event.dataTransfer?.setData("text/plain", entry.id)
            if (event.dataTransfer) event.dataTransfer.effectAllowed = "move"
            setDragged(entry.id)
        }
        const onDragEnd = () => {
            setDragged(undefined)
            setDropTarget(undefined)
        }
        const onDragOver = (event: DragEvent<HTMLDivElement>) => {
            if (!dragged || dragged === entry.id) return
            const moving = byId.get(dragged)
            if (!moving || !editable(moving.id)) return
            if (moving.type === "category" && entry.parentId === moving.id) return
            event.preventDefault()
            if (event.dataTransfer) event.dataTransfer.dropEffect = "move"
            const pos = resolveDropPosition(moving, entry, event.clientY, event.currentTarget.getBoundingClientRect())
            setDropTarget((prev) =>
                prev && prev !== "top-level" && prev.id === entry.id && prev.position === pos
                    ? prev
                    : { id: entry.id, position: pos },
            )
        }
        const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                setDropTarget((prev) => (prev && prev !== "top-level" && prev.id === entry.id ? undefined : prev))
            }
        }
        const onDrop = (event: DragEvent<HTMLDivElement>) => {
            event.preventDefault()
            if (dragged && dragged !== entry.id) {
                const moving = byId.get(dragged)
                if (moving && editable(moving.id)) {
                    const rect = event.currentTarget.getBoundingClientRect()
                    const pos =
                        rect.height > 0 && Number.isFinite(event.clientY) && event.clientY > 0
                            ? resolveDropPosition(moving, entry, event.clientY, rect)
                            : dropTarget && dropTarget !== "top-level" && dropTarget.id === entry.id
                              ? dropTarget.position
                              : resolveDropPosition(moving, entry, event.clientY, rect)
                    const dest = computeDropDestination(layout, moving, entry, pos)
                    if (dest) move(moving.id, dest.parentId, dest.index)
                }
            }
            setDragged(undefined)
            setDropTarget(undefined)
        }

        return (
            <div
                className={`fx-row${isCategory ? " is-category" : " is-channel"}${isSelected ? " is-selected" : ""}${locked ? " is-locked" : ""}${marks.has(entry.id) ? " is-changed" : ""}`}
                role="treeitem"
                tabIndex={focusableRowId === entry.id ? 0 : -1}
                aria-selected={isSelected}
                aria-expanded={isCategory ? !isCollapsed : undefined}
                data-kind={entry.type}
                data-channel-id={entry.id}
                data-flip-id={entry.id}
                data-dragging={dragged === entry.id ? "true" : undefined}
                data-drop-position={rowDropPosition}
                draggable={allowed && !isInlineEditing}
                onClick={() => {
                    setSelectedId(entry.id)
                    if (
                        !isInlineEditing &&
                        backToChannels.current &&
                        window
                            .getComputedStyle(backToChannels.current)
                            .getPropertyValue("--stacked-inspector")
                            .trim() === "1"
                    )
                        setInspect(true)
                }}
                onDoubleClick={() => {
                    if (allowed && !isInlineEditing) startInlineRename(entry)
                }}
                onDragStart={onDragStart}
                onDragEnd={onDragEnd}
                onDragOver={onDragOver}
                onDragLeave={onDragLeave}
                onDrop={onDrop}
            >
                <span className={`fx-grip-slot${allowed ? " is-editable" : ""}`} aria-hidden="true">
                    {allowed && <FluxerDragGrip size={13} />}
                </span>

                {isCategory ? (
                    <button
                        type="button"
                        className="fx-cat-toggle"
                        aria-label={`${isCollapsed ? "Expand" : "Collapse"} category ${nameOf(entry.id)}`}
                        aria-expanded={!isCollapsed}
                        onClick={(event) => {
                            event.stopPropagation()
                            toggleCategoryCollapse(entry.id)
                        }}
                        onDoubleClick={(event) => event.stopPropagation()}
                    >
                        <FluxerChannelGlyph kind="category" collapsed={isCollapsed} size={13} />
                    </button>
                ) : (
                    <FluxerChannelGlyph kind={entry.type} size={16} className="fx-channel-glyph" />
                )}

                {isInlineEditing ? (
                    <input
                        ref={inlineInputRef}
                        type="text"
                        className="fx-inline-input"
                        aria-label={`Inline rename ${label}`}
                        value={editingValue}
                        maxLength={100}
                        onClick={(event) => event.stopPropagation()}
                        onDoubleClick={(event) => event.stopPropagation()}
                        onChange={(event) => setEditingValue(event.target.value)}
                        onBlur={(event) => commitInlineRename(event.relatedTarget === null)}
                        onKeyDown={(event) => {
                            event.stopPropagation()
                            if (event.key === "Enter") {
                                event.preventDefault()
                                commitInlineRename(true)
                            } else if (event.key === "Escape") {
                                event.preventDefault()
                                cancelInlineRename(true)
                            }
                        }}
                    />
                ) : (
                    <span className="fx-row-name">{entry.name || "Untitled"}</span>
                )}

                {isCategory && isCollapsed && childCount > 0 && (
                    <span className="fx-count-pill" aria-label={`${childCount} channels`}>
                        {childCount}
                    </span>
                )}

                {rowDropPosition === "into" && isCategory && (
                    <span className="fx-drop-hint">Drop into {entry.name}</span>
                )}

                <span className="fx-row-meta">
                    {missingFromRead && (
                        <span className="fx-tag is-warn" title="Not in the latest read">
                            Removed
                        </span>
                    )}
                    {locked && (
                        <span
                            className="fx-lock-badge"
                            title="You need Manage channels to change this"
                            aria-label="You need Manage channels to change this"
                        >
                            <FluxerLockIcon size={13} />
                        </span>
                    )}
                    {renderRowBadge(entry.id)}
                    {activeThreads.length > 0 && (
                        <button
                            type="button"
                            className="fx-thread-pill"
                            aria-expanded={threadsOpen}
                            aria-label={`Toggle threads in ${nameOf(entry.id)}`}
                            title={`${activeThreads.length} active ${activeThreads.length === 1 ? "thread" : "threads"}`}
                            onClick={(event) => {
                                event.stopPropagation()
                                toggleThreadCollapse(entry.id)
                            }}
                            onDoubleClick={(event) => event.stopPropagation()}
                        >
                            <FluxerChannelGlyph kind="thread" size={11} />
                            <span>{activeThreads.length}</span>
                        </button>
                    )}
                    {allowed && !isInlineEditing && (
                        <span className="fx-row-actions" onDoubleClick={(event) => event.stopPropagation()}>
                            <button
                                type="button"
                                className="fx-icon-btn"
                                aria-label={`Rename ${label}`}
                                title="Rename (F2)"
                                onClick={(event) => {
                                    event.stopPropagation()
                                    startInlineRename(entry)
                                }}
                                onDoubleClick={(event) => event.stopPropagation()}
                            >
                                <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
                                    <path
                                        d="M11.3 2.7a1.5 1.5 0 0 1 2.1 2.1L5.8 12.4 2.5 13.5l1.1-3.3 7.7-7.5Z"
                                        stroke="currentColor"
                                        strokeWidth="1.5"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                    />
                                </svg>
                            </button>
                            <button
                                type="button"
                                className="fx-icon-btn"
                                aria-label={`Move ${label} up`}
                                title="Move up (Alt + Up)"
                                disabled={index === 0}
                                onClick={(event) => {
                                    event.stopPropagation()
                                    move(entry.id, entry.parentId, index - 1)
                                }}
                                onDoubleClick={(event) => event.stopPropagation()}
                            >
                                <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
                                    <path
                                        d="M4 10l4-4 4 4"
                                        stroke="currentColor"
                                        strokeWidth="1.7"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                    />
                                </svg>
                            </button>
                            <button
                                type="button"
                                className="fx-icon-btn"
                                aria-label={`Move ${label} down`}
                                title="Move down (Alt + Down)"
                                disabled={index === list.length - 1}
                                onClick={(event) => {
                                    event.stopPropagation()
                                    move(entry.id, entry.parentId, index + 1)
                                }}
                                onDoubleClick={(event) => event.stopPropagation()}
                            >
                                <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
                                    <path
                                        d="M4 6l4 4 4-4"
                                        stroke="currentColor"
                                        strokeWidth="1.7"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                    />
                                </svg>
                            </button>
                        </span>
                    )}
                </span>
            </div>
        )
    }

    const renderInspectorThreadItem = (thread: StructureThread) => (
        <li key={thread.id} className="fx-inspector-thread">
            <FluxerChannelGlyph kind="thread" size={14} className="fx-thread-glyph" />
            <span className="fx-inspector-thread-name">{thread.name}</span>
            {thread.private && <span className="fx-tag">Private</span>}
            {thread.archived && <span className="fx-tag">Closed</span>}
        </li>
    )

    const selectedLabel = selectedEntry ? `${kinds[selectedEntry.type].toLowerCase()} ${nameOf(selectedEntry.id)}` : ""
    const selectedEditable = selectedEntry ? editable(selectedEntry.id) : false
    const selectedMissing = selectedEntry ? !current.has(selectedEntry.id) : false
    const selectedLocked = selectedEntry ? !selectedMissing && !current.get(selectedEntry.id)!.manage : false
    const selectedSiblings = selectedEntry ? siblings(layout, selectedEntry.parentId) : []
    const selectedIndex = selectedEntry ? selectedSiblings.findIndex((item) => item.id === selectedEntry.id) : -1
    const selectedBaseEntry =
        selectedEntry && base.value ? base.value.entries.find((item) => item.id === selectedEntry.id) : undefined
    const selectedRenamed = Boolean(selectedEntry && selectedBaseEntry && selectedEntry.name !== selectedBaseEntry.name)
    const selectedNameInvalid = Boolean(
        selectedEntry && (!selectedEntry.name.trim() || selectedEntry.name.trim().length > 100),
    )
    const selectedMarks = selectedEntry ? (marks.get(selectedEntry.id) ?? []) : []
    const selectedReviewed = selectedEntry ? (reviewedItemsByChannel.get(selectedEntry.id) ?? []) : []
    const selectedCanHaveThreads = Boolean(
        selectedEntry && threadParents.has(selectedEntry.type) && current.has(selectedEntry.id),
    )
    const selectedActiveThreads = selectedEntry
        ? (read?.threads.filter((thread) => thread.parentId === selectedEntry.id) ?? [])
        : []
    const selectedClosedPage = selectedEntry
        ? data?.archived.find((page) => page.channelId === selectedEntry.id)
        : undefined
    const isLoadingSelectedThreads = Boolean(selectedEntry && loadingThreadsFor === selectedEntry.id)

    const results = data?.save

    return (
        <div
            className="role-section fx-structure-section"
            data-connecting={!connected && isConnecting ? "true" : undefined}
            onKeyDown={handleWorkbenchKeyDown}
        >
            <section className="panel fx-header-panel" aria-labelledby="structure-title">
                <div className="fx-header-bar">
                    <div className="fx-header-copy">
                        <h2 id="structure-title">Server structure</h2>
                        <p className="muted">
                            Select a channel to inspect it. Drag to reorder, or double-click to rename. Create, delete,
                            and edit permissions in Fluxer
                        </p>
                    </div>
                    {data !== undefined && (
                        <div className="fx-header-meta">
                            {read && (
                                <span className="fx-freshness-pill">
                                    <span className="fx-freshness-dot" aria-hidden="true" />
                                    <span>Read {localTime(read.readAt)}</span>
                                </span>
                            )}
                            {cooldownNote && (
                                <span className="fx-cooldown-note" role="status">
                                    Checked just now
                                </span>
                            )}
                            <button
                                type="button"
                                className="ghost-action fx-refresh-btn"
                                data-refreshing={isChecking ? "true" : undefined}
                                disabled={isChecking || busy || saving || !connected}
                                onClick={() => void sendRequest(true)}
                            >
                                <RefreshIcon />
                                <span>{isChecking ? "Checking…" : "Check again"}</span>
                            </button>
                        </div>
                    )}
                </div>

                {read?.threadsTruncated && (
                    <p className="muted fx-truncated-note">
                        The server has more active threads than the {STRUCTURE_THREADS.toLocaleString("en")} shown
                    </p>
                )}

                {error && (
                    <p className="notice error" role="alert">
                        The structure is unavailable. Refresh your sign-in or check your server permission
                    </p>
                )}

                {problem && (
                    <p className="notice error" role="alert">
                        {problem}
                    </p>
                )}

                {data !== undefined && busy && (
                    <p className="fx-working-strip" role="status">
                        <SpinnerIcon />
                        <span>
                            {data?.state === "applying" ? "NeonFlux is saving your changes…" : working[data!.work]}
                        </span>
                    </p>
                )}

                {data?.state === "failed" && data.failure && (
                    <p className="notice error" role="alert">
                        {failures[data.failure]}
                    </p>
                )}

                {data?.changedAt !== undefined && !busy && (
                    <div className="notice fx-stale-banner" role="status">
                        <span>
                            The server changed after this read
                            {draft.value
                                ? ". Your draft keeps the structure it started from, and the review shows which of your changes still apply"
                                : ""}
                        </span>
                        <button
                            type="button"
                            className="secondary fx-stale-btn"
                            data-refreshing={isChecking ? "true" : undefined}
                            disabled={isChecking || busy || saving || !connected}
                            onClick={() => void sendRequest(true)}
                        >
                            <RefreshIcon />
                            <span>{isChecking ? "Checking…" : "Load the current structure"}</span>
                        </button>
                    </div>
                )}
            </section>

            {data === undefined ? (
                !error && <SectionSkeleton inline variant="structure" label="Loading server structure…" />
            ) : read ? (
                <div className="fx-workbench" data-inspecting={inspect || undefined}>
                    <section className="fx-sidebar" aria-labelledby="structure-tree-title">
                        <div className="fx-sidebar-head">
                            <h3 id="structure-tree-title" className="visually-hidden">
                                Categories and channels
                            </h3>
                            <div className="fx-search-wrap">
                                <svg
                                    className="fx-search-icon"
                                    viewBox="0 0 16 16"
                                    width="14"
                                    height="14"
                                    fill="none"
                                    aria-hidden="true"
                                >
                                    <circle cx="7" cy="7" r="4.8" stroke="currentColor" strokeWidth="1.6" />
                                    <path
                                        d="M10.7 10.7 13.8 13.8"
                                        stroke="currentColor"
                                        strokeWidth="1.6"
                                        strokeLinecap="round"
                                    />
                                </svg>
                                <input
                                    type="search"
                                    className="fx-search-input"
                                    aria-label="Filter channels"
                                    placeholder="Filter channels…"
                                    value={searchQuery}
                                    onChange={(event) => setSearchQuery(event.target.value)}
                                />
                                {searchQuery && (
                                    <button
                                        type="button"
                                        className="fx-search-clear"
                                        aria-label="Clear filter"
                                        onClick={() => setSearchQuery("")}
                                    >
                                        ×
                                    </button>
                                )}
                            </div>
                            <div className="fx-sidebar-controls">
                                <span className="fx-sidebar-count">
                                    {normalizedSearch
                                        ? `${visibleRows.length} matching`
                                        : `${layout.length} ${layout.length === 1 ? "item" : "items"}`}
                                </span>
                                <div className="fx-sidebar-toggles">
                                    {draft.value && (
                                        <label className={`fx-changes-pill${only ? " is-active" : ""}`}>
                                            <input
                                                type="checkbox"
                                                className="confirm-check fx-changes-check"
                                                checked={kept !== undefined}
                                                onChange={(event) =>
                                                    setKept(event.target.checked ? new Set(marks.keys()) : undefined)
                                                }
                                            />
                                            <span>Changes only</span>
                                            <span className="fx-pill-count">{marks.size}</span>
                                        </label>
                                    )}
                                    {categories.length > 0 && (
                                        <button
                                            type="button"
                                            className="fx-collapse-all-btn"
                                            onClick={toggleAllCategories}
                                        >
                                            {allCategoriesCollapsed ? "Expand all" : "Collapse all"}
                                        </button>
                                    )}
                                </div>
                            </div>
                            {showTopDropZone && (
                                <div
                                    className="fx-top-dropzone"
                                    data-drop-active={dropTarget === "top-level" ? "true" : undefined}
                                    onDragOver={(event) => {
                                        event.preventDefault()
                                        if (event.dataTransfer) event.dataTransfer.dropEffect = "move"
                                        setDropTarget("top-level")
                                    }}
                                    onDragLeave={(event) => {
                                        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                                            setDropTarget((prev) => (prev === "top-level" ? undefined : prev))
                                        }
                                    }}
                                    onDrop={(event) => {
                                        event.preventDefault()
                                        if (dragged) {
                                            const moving = byId.get(dragged)
                                            if (moving && editable(moving.id)) move(moving.id, null, 0)
                                        }
                                        setDragged(undefined)
                                        setDropTarget(undefined)
                                    }}
                                >
                                    Drop here for top level (no category)
                                </div>
                            )}
                        </div>

                        <p className="visually-hidden" role="status">
                            {announcement}
                        </p>

                        <div className="fx-sidebar-body">
                            {visibleRows.length === 0 ? (
                                normalizedSearch ? (
                                    <div className="fx-empty-state">
                                        <p>No channels match &ldquo;{searchQuery.trim()}&rdquo;</p>
                                        <button
                                            type="button"
                                            className="ghost-action fx-mini-btn"
                                            onClick={() => setSearchQuery("")}
                                        >
                                            Clear filter
                                        </button>
                                    </div>
                                ) : only && marks.size === 0 ? (
                                    <p className="fx-empty-state">No changes yet</p>
                                ) : !only ? (
                                    <p className="fx-empty-state">No categories or channels were returned for you</p>
                                ) : null
                            ) : (
                                <ol
                                    ref={treeRef}
                                    className="fx-tree"
                                    role="tree"
                                    aria-label="Server channels"
                                    onKeyDown={handleTreeKeyDown}
                                >
                                    {visibleTopLevel.map((top) => {
                                        const collapsed = top.type === "category" && isCategoryCollapsed(top.id)
                                        const children =
                                            top.type === "category" ? siblings(layout, top.id).filter(shown) : []
                                        return (
                                            <li
                                                key={top.id}
                                                className={`fx-tree-node${top.type === "category" ? " is-category-node" : ""}`}
                                                role="none"
                                            >
                                                {renderRow(top)}
                                                {renderNestedThreads(top)}
                                                {top.type === "category" && !collapsed && children.length > 0 && (
                                                    <ol className="fx-category-children" role="group">
                                                        {children.map((child) => (
                                                            <li key={child.id} className="fx-tree-node" role="none">
                                                                {renderRow(child)}
                                                                {renderNestedThreads(child)}
                                                            </li>
                                                        ))}
                                                    </ol>
                                                )}
                                            </li>
                                        )
                                    })}
                                </ol>
                            )}
                        </div>
                    </section>

                    <aside className="fx-inspector-rail" aria-label="Channel inspector and staged changes">
                        <button
                            className="secondary fx-back-channels"
                            type="button"
                            ref={backToChannels}
                            onClick={returnToTree}
                        >
                            Back to channels
                        </button>
                        <section className="panel fx-card fx-inspector-card" aria-labelledby="fx-inspector-title">
                            {selectedEntry ? (
                                <>
                                    <div className="fx-inspector-head">
                                        <span className="fx-inspector-icon" data-kind={selectedEntry.type}>
                                            <FluxerChannelGlyph kind={selectedEntry.type} size={18} />
                                        </span>
                                        <div className="fx-inspector-title-group">
                                            <h3 id="fx-inspector-title">{selectedEntry.name || "Untitled"}</h3>
                                            <div className="fx-inspector-badges">
                                                <span className="fx-type-badge" data-kind={selectedEntry.type}>
                                                    {kindTitles[selectedEntry.type]}
                                                </span>
                                                {selectedMissing && (
                                                    <span className="fx-tag is-warn">Not in the latest read</span>
                                                )}
                                                {selectedLocked && (
                                                    <span className="fx-tag is-locked">
                                                        <FluxerLockIcon size={11} />
                                                        <span>Locked</span>
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    </div>

                                    {selectedMissing && (
                                        <p className="fx-inspector-notice">
                                            This item is not in the latest read from Fluxer
                                        </p>
                                    )}

                                    {selectedLocked && (
                                        <p className="fx-inspector-notice">
                                            <FluxerLockIcon size={13} />
                                            <span>
                                                You need Manage channels in Fluxer to rename or move this{" "}
                                                {selectedEntry.type === "category" ? "category" : "channel"}
                                            </span>
                                        </p>
                                    )}

                                    <div className="fx-field">
                                        <div className="fx-field-label-row">
                                            <label htmlFor="fx-inspector-name">Name</label>
                                            {selectedRenamed && selectedBaseEntry && selectedEditable && (
                                                <button
                                                    type="button"
                                                    className="ghost-action fx-mini-btn"
                                                    onClick={() =>
                                                        edit(
                                                            layout.map((item) =>
                                                                item.id === selectedEntry.id
                                                                    ? { ...item, name: selectedBaseEntry.name }
                                                                    : item,
                                                            ),
                                                        )
                                                    }
                                                >
                                                    Revert name
                                                </button>
                                            )}
                                        </div>
                                        <input
                                            id="fx-inspector-name"
                                            type="text"
                                            aria-label={`Name of ${selectedLabel}`}
                                            value={selectedEntry.name}
                                            maxLength={100}
                                            disabled={!selectedEditable}
                                            onChange={(event) =>
                                                edit(
                                                    layout.map((item) =>
                                                        item.id === selectedEntry.id
                                                            ? { ...item, name: event.target.value }
                                                            : item,
                                                    ),
                                                    { coalesceKey: `rename:${selectedEntry.id}` },
                                                )
                                            }
                                        />
                                        {selectedNameInvalid && (
                                            <p className="error-text fx-field-error" role="alert">
                                                Every name needs 1 to 100 characters
                                            </p>
                                        )}
                                    </div>

                                    {selectedEntry.type !== "category" && (
                                        <div className="fx-field">
                                            <label htmlFor="fx-inspector-category">Category</label>
                                            <select
                                                id="fx-inspector-category"
                                                aria-label={`Category of ${selectedLabel}`}
                                                value={selectedEntry.parentId ?? ""}
                                                disabled={!selectedEditable}
                                                onChange={(event) => {
                                                    const parentId = event.target.value || null
                                                    move(selectedEntry.id, parentId, siblings(layout, parentId).length)
                                                }}
                                            >
                                                <option value="">No category (top level)</option>
                                                {categories.map((category) => (
                                                    <option key={category.id} value={category.id}>
                                                        {category.name}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    )}

                                    <div className="fx-field">
                                        <div className="fx-field-label-row">
                                            <span className="fx-field-caption">Position</span>
                                            <span className="fx-position-meta">
                                                <span>
                                                    {selectedIndex + 1} of {selectedSiblings.length}
                                                </span>
                                                <kbd className="fx-kbd">Alt + ↑ / ↓</kbd>
                                            </span>
                                        </div>
                                        <div className="fx-position-controls">
                                            <button
                                                type="button"
                                                className="secondary fx-pos-btn"
                                                disabled={!selectedEditable || selectedIndex <= 0}
                                                onClick={() =>
                                                    move(selectedEntry.id, selectedEntry.parentId, selectedIndex - 1)
                                                }
                                            >
                                                Move up
                                            </button>
                                            <button
                                                type="button"
                                                className="secondary fx-pos-btn"
                                                disabled={
                                                    !selectedEditable ||
                                                    selectedIndex < 0 ||
                                                    selectedIndex >= selectedSiblings.length - 1
                                                }
                                                onClick={() =>
                                                    move(selectedEntry.id, selectedEntry.parentId, selectedIndex + 1)
                                                }
                                            >
                                                Move down
                                            </button>
                                        </div>
                                    </div>

                                    {(selectedMarks.length > 0 || selectedReviewed.length > 0) && (
                                        <div className="fx-inspector-diff">
                                            <span className="fx-field-caption">Staged edits</span>
                                            <ul
                                                className="fx-diff-list"
                                                aria-label={`Changes for ${nameOf(selectedEntry.id)}`}
                                            >
                                                {selectedMarks.map((mark) => (
                                                    <li key={mark} className="fx-diff-chip is-mark">
                                                        {mark}
                                                    </li>
                                                ))}
                                                {selectedReviewed.map((item) => (
                                                    <li
                                                        key={`${item.itemNo}-${item.change.type}`}
                                                        className="fx-diff-chip is-review"
                                                        data-disposition={item.disposition}
                                                    >
                                                        {item.change.type === "rename" ? "Rename" : "Move"}:{" "}
                                                        {dispositions[item.disposition]}
                                                        {item.reason ? ` (${reason(item.reason)})` : ""}
                                                    </li>
                                                ))}
                                            </ul>
                                        </div>
                                    )}

                                    {selectedCanHaveThreads && (
                                        <div className="fx-inspector-threads">
                                            <div className="fx-field-label-row">
                                                <span className="fx-field-caption">Threads</span>
                                                <span className="fx-thread-count-label">
                                                    {selectedActiveThreads.length} active
                                                </span>
                                            </div>
                                            {selectedActiveThreads.length > 0 ? (
                                                <ul
                                                    className="fx-inspector-thread-list"
                                                    aria-label={`Threads in ${nameOf(selectedEntry.id)}`}
                                                >
                                                    {selectedActiveThreads.map(renderInspectorThreadItem)}
                                                </ul>
                                            ) : (
                                                <p className="muted fx-thread-empty">No active threads</p>
                                            )}

                                            {selectedClosedPage ? (
                                                <div className="fx-closed-threads-block">
                                                    {selectedClosedPage.threads.length > 0 ? (
                                                        <ul
                                                            className="fx-inspector-thread-list"
                                                            aria-label={`Closed threads in ${nameOf(selectedEntry.id)}`}
                                                        >
                                                            {selectedClosedPage.threads.map(renderInspectorThreadItem)}
                                                        </ul>
                                                    ) : (
                                                        <p className="muted fx-thread-empty">No closed threads</p>
                                                    )}
                                                    {selectedClosedPage.more && (
                                                        <p className="muted fx-thread-note">
                                                            Only the {STRUCTURE_ARCHIVED} most recently closed threads
                                                            are shown
                                                        </p>
                                                    )}
                                                </div>
                                            ) : (
                                                <button
                                                    type="button"
                                                    className="secondary fx-load-threads-btn"
                                                    aria-label={`Show closed threads of ${nameOf(selectedEntry.id)}`}
                                                    data-refreshing={isLoadingSelectedThreads ? "true" : undefined}
                                                    disabled={
                                                        busy || saving || !connected || loadingThreadsFor !== null
                                                    }
                                                    onClick={() => requestClosedThreads(selectedEntry.id)}
                                                >
                                                    {isLoadingSelectedThreads && <RefreshIcon />}
                                                    <span>
                                                        {isLoadingSelectedThreads ? "Loading…" : "Load closed threads"}
                                                    </span>
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </>
                            ) : (
                                <p className="muted">Select a category or channel to inspect its details</p>
                            )}
                        </section>

                        <section
                            className="panel fx-card fx-changes-card"
                            data-dirty={pendingChanges.length > 0 ? "true" : undefined}
                            aria-labelledby="fx-changes-title"
                        >
                            <div className="fx-changes-head">
                                <div className="fx-changes-title-wrap">
                                    <h3 id="fx-changes-title">Pending changes</h3>
                                    {pendingChanges.length > 0 && (
                                        <span className="fx-changes-count">{pendingChanges.length}</span>
                                    )}
                                </div>
                                <div className="fx-changes-head-actions">
                                    {undoStack.length > 0 && (
                                        <button
                                            type="button"
                                            className="ghost-action fx-mini-btn"
                                            disabled={!connected || busy || saving || sent !== undefined}
                                            onClick={undo}
                                        >
                                            Undo
                                        </button>
                                    )}
                                    {draft.value && (
                                        <button
                                            type="button"
                                            className="ghost-action fx-mini-btn"
                                            disabled={saving || sent !== undefined}
                                            onClick={discard}
                                        >
                                            Discard draft
                                        </button>
                                    )}
                                </div>
                            </div>

                            {draftNotePresence.mounted && displayedDraftReadAt !== undefined && (
                                <div
                                    className="notice-collapse"
                                    data-state={draftNotePresence.state}
                                    aria-hidden={draftNotePresence.isClosing || undefined}
                                    inert={draftNotePresence.isClosing ? true : undefined}
                                    onTransitionEnd={draftNotePresence.onTransitionEnd}
                                >
                                    <div className="notice-collapse-inner">
                                        <p className="fx-draft-meta" role="status">
                                            Unsaved draft, started from the read of {localTime(displayedDraftReadAt)}
                                        </p>
                                    </div>
                                </div>
                            )}

                            {!draft.value ? (
                                <p className="fx-empty-hint">
                                    Drag channels to reorder, double-click or select any item to rename. Changes stay as
                                    a draft until you review and save
                                </p>
                            ) : (
                                <>
                                    {diffList.length > 0 ? (
                                        <ul className="fx-staged-list" aria-label="Staged changes">
                                            {diffList.map((rowDiff) => {
                                                const entry = byId.get(rowDiff.id)
                                                if (!entry) return null
                                                const rowChanges = changesByChannel.get(rowDiff.id) ?? []
                                                const rowReviewed = reviewedTextByChannel.get(rowDiff.id) ?? []
                                                const rowReviewedItems = reviewedItemsByChannel.get(rowDiff.id) ?? []
                                                return (
                                                    <li
                                                        key={rowDiff.id}
                                                        className={`fx-staged-item${effectiveSelectedId === rowDiff.id ? " is-selected" : ""}`}
                                                        data-staged-id={rowDiff.id}
                                                    >
                                                        <button
                                                            type="button"
                                                            className="fx-staged-select"
                                                            onClick={() => selectAndReveal(rowDiff.id)}
                                                        >
                                                            <span className="fx-staged-top">
                                                                <FluxerChannelGlyph
                                                                    kind={entry.type}
                                                                    size={14}
                                                                    className="fx-staged-glyph"
                                                                />
                                                                <span className="fx-staged-name">
                                                                    {entry.name || "Untitled"}
                                                                </span>
                                                                {rowReviewedItems.map((item) => (
                                                                    <span
                                                                        key={`${item.itemNo}-${item.change.type}`}
                                                                        className="fx-status-pill"
                                                                        data-disposition={item.disposition}
                                                                    >
                                                                        {dispositions[item.disposition]}
                                                                    </span>
                                                                ))}
                                                            </span>
                                                            <span className="fx-staged-summary">
                                                                {rowChanges.map(formatCompactChange).join(" · ")}
                                                            </span>
                                                            <span className="fx-staged-details">
                                                                {[...rowDiff.marks, ...rowReviewed].map((line) => (
                                                                    <span key={line} className="fx-staged-line">
                                                                        {line}
                                                                    </span>
                                                                ))}
                                                            </span>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className="fx-staged-revert"
                                                            aria-label={`Revert changes to ${nameOf(rowDiff.id)}`}
                                                            title={`Revert ${nameOf(rowDiff.id)}`}
                                                            disabled={
                                                                !connected || busy || saving || sent !== undefined
                                                            }
                                                            onClick={() => revertRow(rowDiff.id)}
                                                        >
                                                            ×
                                                        </button>
                                                    </li>
                                                )
                                            })}
                                        </ul>
                                    ) : (
                                        <p className="fx-empty-hint">Your draft matches the starting structure</p>
                                    )}

                                    {invalid && (
                                        <p className="error-text" role="alert">
                                            Every name needs 1 to 100 characters
                                        </p>
                                    )}

                                    <div className="fx-changes-actions">
                                        <button
                                            type="button"
                                            disabled={
                                                invalid ||
                                                preview === "loading" ||
                                                !connected ||
                                                busy ||
                                                saving ||
                                                sent !== undefined
                                            }
                                            onClick={review}
                                        >
                                            {preview === "loading" && <SpinnerIcon />}
                                            <span>{preview === "loading" ? "Reviewing…" : "Review changes"}</span>
                                        </button>
                                    </div>

                                    {previewPresence.mounted && shownPreview && (
                                        <div
                                            className="notice-collapse fx-review-box"
                                            data-state={previewPresence.state}
                                            aria-hidden={previewPresence.isClosing || undefined}
                                            inert={previewPresence.isClosing ? true : undefined}
                                            onTransitionEnd={previewPresence.onTransitionEnd}
                                        >
                                            <div className="notice-collapse-inner fx-review-inner">
                                                <h4>What saving changes</h4>
                                                <p className="muted fx-review-note">
                                                    Checked against the read of {localTime(shownPreview.readAt)}. Saving
                                                    reads the server again and checks every change once more
                                                </p>
                                                {shownPreview.items.length === 0 && (
                                                    <p className="muted">Your draft changes nothing</p>
                                                )}
                                                {shownPreview.items.length > STRUCTURE_CHANGES && (
                                                    <p className="error-text" role="alert">
                                                        Save at most {STRUCTURE_CHANGES} changes at once
                                                    </p>
                                                )}
                                                {summaryItems.length > 0 && (
                                                    <ul className="fx-summary-pills" aria-label="Review summary">
                                                        {summaryItems.map((item) => (
                                                            <li
                                                                key={item.kind}
                                                                className="fx-status-pill"
                                                                data-disposition={item.kind}
                                                            >
                                                                {item.label}
                                                            </li>
                                                        ))}
                                                    </ul>
                                                )}
                                                <div className="fx-save-actions">
                                                    <button
                                                        type="button"
                                                        data-saving={
                                                            saving || sent !== undefined || data?.state === "applying"
                                                                ? "true"
                                                                : undefined
                                                        }
                                                        disabled={
                                                            !connected ||
                                                            busy ||
                                                            saving ||
                                                            sent !== undefined ||
                                                            shownPreview.items.length > STRUCTURE_CHANGES ||
                                                            !shownPreview.items.some(
                                                                (item) => item.disposition === "apply",
                                                            )
                                                        }
                                                        onClick={save}
                                                    >
                                                        Save changes
                                                    </button>
                                                </div>
                                            </div>
                                        </div>
                                    )}
                                </>
                            )}
                        </section>
                    </aside>
                </div>
            ) : null}

            {results && (
                <section className="panel fx-results-card" aria-labelledby="structure-results-title">
                    <div className="fx-results-head">
                        <h3 id="structure-results-title">Last save</h3>
                        <p className="muted">
                            Requested {localTime(results.requestedAt)}. Saved changes are in the audit log
                        </p>
                    </div>
                    <table className="audit-table fx-results-table">
                        <thead>
                            <tr>
                                <th>Change</th>
                                <th>Outcome</th>
                            </tr>
                        </thead>
                        <tbody>
                            {results.results.map((result) => (
                                <tr key={result.itemNo}>
                                    <td data-label="Change">{changeText(result.change)}</td>
                                    <td data-label="Outcome">
                                        <span className="fx-outcome-cell">
                                            <span className="fx-outcome-pill" data-outcome={result.outcome}>
                                                {outcomes[result.outcome]}
                                            </span>
                                            {result.reason && (
                                                <span className="fx-outcome-reason">{reason(result.reason)}</span>
                                            )}
                                        </span>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </section>
            )}
        </div>
    )
}
