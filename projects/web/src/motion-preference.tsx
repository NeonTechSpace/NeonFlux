import { useEffect, useLayoutEffect, useSyncExternalStore } from "react"

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect

const MOTION_STORAGE_KEY = "nf.motion"

function readStoredMotion(): "on" | "off" | null {
    try {
        if (typeof window === "undefined") return null
        const raw = window.localStorage.getItem(MOTION_STORAGE_KEY)
        return raw === "on" || raw === "off" ? raw : null
    } catch {
        return null
    }
}

function systemPrefersReducedMotion(): boolean {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

function readInitialMotion(): boolean {
    const stored = readStoredMotion()
    if (stored) return stored === "on"
    if (typeof document !== "undefined" && document.documentElement.hasAttribute("data-still")) return false
    return !systemPrefersReducedMotion()
}

function applyDocumentMotion(enabled: boolean): void {
    if (typeof document === "undefined") return
    document.documentElement.toggleAttribute("data-still", !enabled)
    document.documentElement.dataset.motion = enabled ? "on" : "off"
}

let motionEnabled = true
let motionHydrated = false
const motionListeners = new Set<() => void>()
let detachMotionEnvironment: (() => void) | null = null

function notifyMotion(): void {
    for (const listener of [...motionListeners]) listener()
}

function getMotionSnapshot(): boolean {
    return motionHydrated ? motionEnabled : true
}

function getMotionServerSnapshot(): boolean {
    return true
}

function setMotionState(next: boolean): void {
    const previous = getMotionSnapshot()
    motionEnabled = next
    motionHydrated = true
    applyDocumentMotion(next)
    if (getMotionSnapshot() !== previous) notifyMotion()
}

function attachMotionEnvironment(): void {
    if (detachMotionEnvironment || typeof window === "undefined") return
    const onStorage = (event: StorageEvent) => {
        if (event.key !== null && event.key !== MOTION_STORAGE_KEY) return
        const next = event.newValue === "on" ? true : event.newValue === "off" ? false : !systemPrefersReducedMotion()
        setMotionState(next)
    }
    window.addEventListener("storage", onStorage)
    const query = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null
    const onMedia = (event?: MediaQueryListEvent) => {
        if (readStoredMotion() === null) {
            const reduced = typeof event?.matches === "boolean" ? event.matches : Boolean(query?.matches)
            setMotionState(!reduced)
        }
    }
    query?.addEventListener?.("change", onMedia)
    detachMotionEnvironment = () => {
        window.removeEventListener("storage", onStorage)
        query?.removeEventListener?.("change", onMedia)
    }
}

function subscribeMotion(listener: () => void): () => void {
    motionListeners.add(listener)
    attachMotionEnvironment()
    return () => {
        motionListeners.delete(listener)
        if (motionListeners.size === 0) {
            detachMotionEnvironment?.()
            detachMotionEnvironment = null
            motionHydrated = false
            motionEnabled = true
        }
    }
}

function syncMotionOnMount(): void {
    if (motionHydrated || typeof window === "undefined") return
    setMotionState(readInitialMotion())
}

/** Flips the shared motion preference, persists nf.motion, updates data-still synchronously, and notifies subscribers */
export function toggleMotionPreference(): void {
    const current = motionHydrated ? motionEnabled : readInitialMotion()
    const next = !current
    try {
        if (typeof window !== "undefined") {
            window.localStorage.setItem(MOTION_STORAGE_KEY, next ? "on" : "off")
        }
    } catch {}
    setMotionState(next)
}

/** Subscribes directly to the shared motion store. Returns true until client mount so SSR and initial hydration match */
export function useMotionEnabled(): boolean {
    const enabled = useSyncExternalStore(subscribeMotion, getMotionSnapshot, getMotionServerSnapshot)
    useIsomorphicLayoutEffect(() => {
        syncMotionOnMount()
    }, [])
    return enabled
}

/** Shared motion preference matching the public site's nf.motion key and data-still attribute.
 *  Initializes to true so SSR and initial client hydration match, then syncs stored/system preference on mount */
export function useMotionPreference(): { enabled: boolean; toggle: () => void } {
    const enabled = useMotionEnabled()
    return { enabled, toggle: toggleMotionPreference }
}

function MotionToggleView({ enabled, onToggle }: { enabled: boolean; onToggle: () => void }) {
    return (
        <button
            type="button"
            className="motion-toggle"
            role="switch"
            aria-checked={enabled}
            aria-label="Animations"
            onClick={onToggle}
        >
            <svg
                className="motion-icon"
                viewBox="-15 0 54 24"
                width="22"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                aria-hidden="true"
            >
                <g className="motion-wave-strip">
                    <path
                        className="motion-wave-a"
                        d="M-15 9.5 C-11.25 4.5 -7.5 4.5 -3.75 9.5 C0 14.5 3.75 14.5 7.5 9.5 C11.25 4.5 15 4.5 18.75 9.5 C22.5 14.5 26.25 14.5 30 9.5 C33.75 4.5 37.5 4.5 41.25 9.5"
                    />
                    <path
                        className="motion-wave-b"
                        d="M-15 15 C-11.25 10 -7.5 10 -3.75 15 C0 20 3.75 20 7.5 15 C11.25 10 15 10 18.75 15 C22.5 20 26.25 20 30 15 C33.75 10 37.5 10 41.25 15"
                    />
                </g>
            </svg>
            <span className="motion-track" aria-hidden="true">
                <span className="motion-thumb" />
            </span>
            <span className="motion-label">Animations</span>
        </button>
    )
}

function ConnectedMotionToggle({ onToggle }: { onToggle?: (() => void) | undefined }) {
    const motion = useMotionPreference()
    return <MotionToggleView enabled={motion.enabled} onToggle={onToggle ?? motion.toggle} />
}

/** The Animations switch */
export function MotionToggle({
    enabled,
    onToggle,
}: {
    enabled?: boolean | undefined
    onToggle?: (() => void) | undefined
}) {
    if (enabled === undefined) {
        return <ConnectedMotionToggle onToggle={onToggle} />
    }
    return <MotionToggleView enabled={enabled} onToggle={onToggle ?? toggleMotionPreference} />
}
